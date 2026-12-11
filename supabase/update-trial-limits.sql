-- =====================================================================
-- StoreScout update: per-day leads + free trial limit
-- Run this once in Supabase → SQL Editor → New query → Run.
-- Safe to run again.
--
--  • Owner: reads every store directly (the "All dates" view).
--  • Paid members: every store, one launch date at a time.
--  • Free trial: 15 new leads per day, 45 in total over the 3-day trial.
--    Leads a trial user has already opened stay visible during the trial.
--  • Trial ended / not paid: nothing.
-- =====================================================================

-- 1. Settings
insert into public.app_settings (key, value) values ('trial_daily_limit', '15')
on conflict (key) do update set value = excluded.value;

-- 2. Leads each trial user has opened
create table if not exists public.trial_unlocks (
  user_id     uuid not null references auth.users on delete cascade,
  domain      text not null,
  unlocked_on date not null default ((now() at time zone 'utc')::date),
  primary key (user_id, domain)
);
alter table public.trial_unlocks enable row level security;   -- no policies: only the functions below use it
create index if not exists trial_unlocks_day on public.trial_unlocks (user_id, unlocked_on);

-- 3. Only the owner reads the stores table directly. Everyone else goes through the functions below.
drop policy if exists "members read stores" on public.stores;
drop policy if exists "owner reads stores" on public.stores;
create policy "owner reads stores" on public.stores for select using (public.is_owner());

create index if not exists stores_launch_day on public.stores ((coalesce(launched, first_seen)));

-- 4. Helpers
create or replace function public.my_plan()
returns text language sql stable security definer set search_path = public as $$
  select case
    when p.is_owner then 'owner'
    when p.paid_until > now() then 'pro'
    when p.trial_ends > now() then 'trial'
    else 'none' end
  from profiles p where p.id = auth.uid()
$$;

create or replace function public.safe_tz(tz text)
returns text language plpgsql stable as $$
begin
  perform now() at time zone tz;
  return tz;
exception when others then
  return 'UTC';
end $$;

-- 5. How many stores launched on each day (for the date buttons)
create or replace function public.store_day_counts(tz text default 'UTC')
returns table (day date, n bigint)
language plpgsql stable security definer set search_path = public as $$
declare t text := safe_tz(tz);
begin
  if coalesce(my_plan(), 'none') = 'none' then
    raise exception 'Upgrade to see leads' using errcode = '42501';
  end if;
  return query
    select (coalesce(s.launched, s.first_seen) at time zone t)::date as day, count(*)::bigint
    from stores s
    group by 1 order by 1 desc;
end $$;

-- 6. The stores launched on one day (trial users: limited)
create or replace function public.stores_for_day(p_day date, tz text default 'UTC')
returns table (data jsonb)
language plpgsql security definer set search_path = public as $$
declare
  t      text := safe_tz(tz);
  plan   text := coalesce(my_plan(), 'none');
  uid    uuid := auth.uid();
  lim    int;
  days   int;
  today  date := (now() at time zone 'utc')::date;
  used_today int;
  used_total int;
  allowed    int;
begin
  if plan in ('owner', 'pro') then
    return query
      select s.data from stores s
      where (coalesce(s.launched, s.first_seen) at time zone t)::date = p_day
      order by coalesce(s.launched, s.first_seen) desc;
    return;
  end if;

  if plan <> 'trial' then
    raise exception 'Your free trial has ended. Upgrade to see leads.' using errcode = '42501';
  end if;

  select coalesce(nullif(value, '')::int, 15) into lim  from app_settings where key = 'trial_daily_limit';
  select coalesce(nullif(value, '')::int, 3)  into days from app_settings where key = 'trial_days';
  lim := coalesce(lim, 15); days := coalesce(days, 3);

  select count(*) into used_today from trial_unlocks where user_id = uid and unlocked_on = today;
  select count(*) into used_total from trial_unlocks where user_id = uid;
  allowed := least(lim - used_today, lim * days - used_total);

  if allowed > 0 then
    insert into trial_unlocks (user_id, domain, unlocked_on)
    select uid, s.domain, today
    from stores s
    where (coalesce(s.launched, s.first_seen) at time zone t)::date = p_day
      and not exists (select 1 from trial_unlocks u where u.user_id = uid and u.domain = s.domain)
    order by coalesce(s.launched, s.first_seen) desc
    limit allowed
    on conflict do nothing;
  end if;

  return query
    select s.data from stores s
    join trial_unlocks u on u.domain = s.domain and u.user_id = uid
    where (coalesce(s.launched, s.first_seen) at time zone t)::date = p_day
    order by coalesce(s.launched, s.first_seen) desc;
end $$;

-- 7. Trial usage (for the "x of 15 used today" message)
create or replace function public.trial_status()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'plan',       coalesce(my_plan(), 'none'),
    'daily',      coalesce((select nullif(value, '')::int from app_settings where key = 'trial_daily_limit'), 15),
    'days',       coalesce((select nullif(value, '')::int from app_settings where key = 'trial_days'), 3),
    'used_today', (select count(*) from trial_unlocks where user_id = auth.uid() and unlocked_on = (now() at time zone 'utc')::date),
    'used_total', (select count(*) from trial_unlocks where user_id = auth.uid())
  )
$$;

-- 8. Who may call what
revoke all on function public.store_day_counts(text), public.stores_for_day(date, text), public.trial_status(), public.my_plan() from public, anon;
grant execute on function public.store_day_counts(text), public.stores_for_day(date, text), public.trial_status(), public.my_plan() to authenticated;
grant all on public.trial_unlocks to service_role;
