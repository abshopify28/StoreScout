-- StoreScout usage tracking. Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to run again.

create table if not exists public.usage_events (
  id      bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  ev      text not null,
  meta    jsonb,
  at      timestamptz not null default now()
);
create index if not exists usage_events_user_at on public.usage_events (user_id, at desc);
create index if not exists usage_events_at on public.usage_events (at desc);
alter table public.usage_events enable row level security;   -- no policies: only the functions below can read or write

-- The app sends small batches of events for the logged-in user.
create or replace function public.log_usage(p_events jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or p_events is null or jsonb_typeof(p_events) <> 'array' then return; end if;
  insert into usage_events (user_id, ev, meta)
  select auth.uid(), left(e->>'ev', 40),
         case when jsonb_typeof(e->'meta') = 'object' then e->'meta' else null end
  from (select e from jsonb_array_elements(p_events) e limit 50) t
  where coalesce(e->>'ev', '') <> '';
  if random() < 0.002 then delete from usage_events where at < now() - interval '180 days'; end if;
end $$;
revoke all on function public.log_usage(jsonb) from public, anon;
grant execute on function public.log_usage(jsonb) to authenticated;

-- Owner-only summary for the Admin > Activity tab.
create or replace function public.admin_usage(p_days int default 30, p_tz text default 'UTC')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := case when exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
  days int := greatest(1, least(coalesce(p_days, 30), 180));
  today date := (now() at time zone tz)::date;
  res jsonb;
begin
  if not public.is_owner() then raise exception 'Owner only'; end if;

  with members as (
    select id, email, created_at, trial_ends, paid_until from profiles where not coalesce(is_owner, false)
  ),
  ev as (
    select u.user_id, u.ev, u.meta, u.at, (u.at at time zone tz)::date as d
    from usage_events u join members m on m.id = u.user_id
    where u.at >= now() - make_interval(days => days + 1)
  ),
  win as (select * from ev where d > today - days),
  per_day as (
    select d, count(distinct user_id) as users,
           coalesce(sum((meta->>'s')::numeric) filter (where ev = 'active'), 0) / 60 as minutes,
           count(*) filter (where ev not in ('session', 'active')) as actions
    from win group by d
  ),
  feat as (
    select ev, count(*) as n, count(distinct user_id) as users
    from win where ev not in ('session', 'active') group by ev
  ),
  per_user as (
    select user_id,
           count(*) filter (where ev = 'session') as sessions,
           coalesce(sum((meta->>'s')::numeric) filter (where ev = 'active'), 0) / 60 as minutes,
           count(*) filter (where ev not in ('session', 'active')) as actions
    from win group by user_id
  ),
  top3 as (
    select user_id, jsonb_agg(jsonb_build_object('ev', ev, 'n', n) order by n desc) as top
    from (
      select user_id, ev, n, row_number() over (partition by user_id order by n desc) rn
      from (select user_id, ev, count(*) n from win where ev not in ('session', 'active') group by user_id, ev) x
    ) y where rn <= 3 group by user_id
  ),
  seen as (select user_id, max(at) as last_seen, count(*) filter (where ev = 'session') as all_sessions from usage_events group by user_id)
  select jsonb_build_object(
    'totals', jsonb_build_object(
      'members',       (select count(*) from members),
      'active_today',  (select count(distinct user_id) from ev where d = today),
      'active_7d',     (select count(distinct user_id) from ev where d > today - 7),
      'active_period', (select count(distinct user_id) from win),
      'sessions',      (select count(*) from win where ev = 'session'),
      'minutes',       (select coalesce(sum((meta->>'s')::numeric), 0) / 60 from win where ev = 'active'),
      'actions',       (select count(*) from win where ev not in ('session', 'active')),
      'never_used',    (select count(*) from members m where not exists (select 1 from seen s where s.user_id = m.id))
    ),
    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object('day', g::date, 'users', coalesce(p.users, 0),
               'minutes', round(coalesce(p.minutes, 0)::numeric, 1), 'actions', coalesce(p.actions, 0)) order by g), '[]'::jsonb)
      from generate_series(today - days + 1, today, interval '1 day') g
      left join per_day p on p.d = g::date
    ),
    'features', (select coalesce(jsonb_agg(jsonb_build_object('ev', ev, 'n', n, 'users', users) order by n desc), '[]'::jsonb) from feat),
    'users', (
      select coalesce(jsonb_agg(r order by (r->>'last_seen') desc nulls last), '[]'::jsonb) from (
        select jsonb_build_object(
          'id', m.id, 'email', m.email, 'joined', m.created_at, 'last_seen', s.last_seen,
          'sessions', coalesce(pu.sessions, 0), 'minutes', round(coalesce(pu.minutes, 0)::numeric, 1),
          'actions', coalesce(pu.actions, 0), 'top', coalesce(t.top, '[]'::jsonb),
          'plan', case when m.paid_until > now() then 'paid' when m.trial_ends > now() then 'trial' else 'ended' end
        ) as r
        from members m
        left join seen s on s.user_id = m.id
        left join per_user pu on pu.user_id = m.id
        left join top3 t on t.user_id = m.id
        order by s.last_seen desc nulls last
        limit 300
      ) q
    )
  ) into res;
  return res;
end $$;
revoke all on function public.admin_usage(int, text) from public, anon;
grant execute on function public.admin_usage(int, text) to authenticated;

-- One member's history (Admin > Activity > View). Works for the time before tracking too:
-- sign-in, leads they opened, stores they checked and payments come from data you already have.
create or replace function public.admin_user_history(p_user uuid, p_tz text default 'UTC')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := case when exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
  unl jsonb := '[]'::jsonb;
  chk jsonb := '[]'::jsonb;
  pay jsonb;
  evs jsonb;
  daily jsonb;
  prof jsonb;
begin
  if not public.is_owner() then raise exception 'Owner only'; end if;

  select jsonb_build_object('email', p.email, 'joined', p.created_at, 'trial_ends', p.trial_ends, 'paid_until', p.paid_until,
                            'last_sign_in', u.last_sign_in_at)
    into prof from profiles p left join auth.users u on u.id = p.id where p.id = p_user;

  if to_regclass('public.trial_unlocks') is not null then
    execute 'select coalesce(jsonb_agg(jsonb_build_object(''day'', d, ''n'', n) order by d desc), ''[]''::jsonb)
             from (select unlocked_on as d, count(*) n from trial_unlocks where user_id = $1 group by 1 order by 1 desc limit 60) x'
      into unl using p_user;
  end if;
  if to_regclass('public.check_domains') is not null then
    execute 'select coalesce(jsonb_agg(jsonb_build_object(''day'', d, ''n'', n) order by d desc), ''[]''::jsonb)
             from (select day as d, count(*) n from check_domains where user_id = $1 group by 1 order by 1 desc limit 60) x'
      into chk using p_user;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('at', paid_at, 'amount', amount, 'currency', currency, 'days', days) order by paid_at desc), '[]'::jsonb)
    into pay from payments where user_id = p_user;

  select coalesce(jsonb_agg(jsonb_build_object('at', at, 'ev', ev, 'meta', meta) order by at desc), '[]'::jsonb)
    into evs from (select at, ev, meta from usage_events where user_id = p_user and ev <> 'active' order by at desc limit 150) x;

  select coalesce(jsonb_agg(jsonb_build_object('day', d, 'visits', v, 'minutes', round(m::numeric, 1), 'actions', a) order by d desc), '[]'::jsonb)
    into daily from (
      select (at at time zone tz)::date d,
             count(*) filter (where ev = 'session') v,
             coalesce(sum((meta->>'s')::numeric) filter (where ev = 'active'), 0) / 60 m,
             count(*) filter (where ev not in ('session', 'active')) a
      from usage_events where user_id = p_user group by 1 order by 1 desc limit 30) y;

  return jsonb_build_object('profile', prof, 'unlocks', unl, 'checks', chk, 'payments', pay, 'events', evs, 'daily', daily);
end $$;
revoke all on function public.admin_user_history(uuid, text) from public, anon;
grant execute on function public.admin_user_history(uuid, text) to authenticated;
