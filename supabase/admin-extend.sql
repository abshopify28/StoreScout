-- StoreScout: lets the owner (admin) add trial days and extra leads, and add paid days, from the Admin panel.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. (Run it before uploading the new site files.)

alter table public.profiles add column if not exists bonus_leads int not null default 0;

-- Extend a trial: adds days to the trial and 15 extra leads for each day added (the daily limit still applies).
create or replace function public.admin_extend_trial(target uuid, add_days int)
returns void language plpgsql security definer set search_path = public as $$
declare lim int;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if add_days is null or add_days < 1 or add_days > 3650 then raise exception 'Days must be between 1 and 3650'; end if;
  select coalesce(nullif(value, '')::int, 15) into lim from app_settings where key = 'trial_daily_limit';
  update profiles
     set trial_ends  = greatest(coalesce(trial_ends, now()), now()) + make_interval(days => add_days),
         bonus_leads = bonus_leads + add_days * coalesce(lim, 15)
   where id = target;
end $$;

revoke all on function public.admin_extend_trial(uuid, int) from public, anon;
grant execute on function public.admin_extend_trial(uuid, int) to authenticated;

-- Trial users: the stores of one day, now counting any extra leads the owner gave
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
  bonus      int := 0;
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
  select coalesce(bonus_leads, 0) into bonus from profiles where id = uid;   -- extra leads given by the owner
  allowed := least(lim - used_today, lim * days + bonus - used_total);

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

  -- opened leads (full details), then the rest of the day as locked placeholders:
  -- only platform / category / country are sent, never the name, domain or contacts.
  return query
    (select s.data from stores s
      join trial_unlocks u on u.domain = s.domain and u.user_id = uid
      where (coalesce(s.launched, s.first_seen) at time zone t)::date = p_day
      order by coalesce(s.launched, s.first_seen) desc)
    union all
    (select jsonb_build_object('locked', true,
              'domain', 'locked-' || md5(s.domain || uid::text),
              'platform', s.platform, 'category', s.category, 'country', s.country)
      from stores s
      where (coalesce(s.launched, s.first_seen) at time zone t)::date = p_day
        and not exists (select 1 from trial_unlocks u where u.user_id = uid and u.domain = s.domain)
      order by coalesce(s.launched, s.first_seen) desc
      limit 300);
end $$;

-- Trial usage message: includes the extra leads
create or replace function public.trial_status()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'plan',       coalesce(my_plan(), 'none'),
    'daily',      coalesce((select nullif(value, '')::int from app_settings where key = 'trial_daily_limit'), 15),
    'days',       coalesce((select nullif(value, '')::int from app_settings where key = 'trial_days'), 3),
    'bonus',      coalesce((select bonus_leads from profiles where id = auth.uid()), 0),
    'used_today', (select count(*) from trial_unlocks where user_id = auth.uid() and unlocked_on = (now() at time zone 'utc')::date),
    'used_total', (select count(*) from trial_unlocks where user_id = auth.uid())
  )
$$;

revoke all on function public.stores_for_day(date, text), public.trial_status() from public, anon;
grant execute on function public.stores_for_day(date, text), public.trial_status() to authenticated;
