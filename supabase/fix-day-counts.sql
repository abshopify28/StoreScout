-- StoreScout: makes the date buttons follow the chosen platform / category / country, and makes it fast.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
-- (Do not run update-trial-limits.sql again after this.)

-- 1. Remove every older version of the function so there is only one
do $$
declare r record;
begin
  for r in select oid::regprocedure as sig from pg_proc where proname = 'store_day_counts' and pronamespace = 'public'::regnamespace
  loop execute 'drop function ' || r.sig; end loop;
end $$;

-- 2. The new version
create or replace function public.store_day_counts(tz text default 'UTC', p_platform text default null, p_category text default null, p_country text default null)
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
    where (coalesce(p_platform, '') = '' or s.platform = p_platform)
      and (coalesce(p_category, '') = '' or coalesce(s.category, 'General') = p_category)
      and (coalesce(p_country, '') = '' or s.country = p_country)
    group by 1 order by 1 desc;
end $$;
revoke all on function public.store_day_counts(text, text, text, text) from public, anon;
grant execute on function public.store_day_counts(text, text, text, text) to authenticated;

-- 3. Speed: indexes for the lists and the counts
create index if not exists stores_first_seen_domain_idx on public.stores (first_seen desc, domain);
create index if not exists stores_filter_idx on public.stores (platform, category, country);
create index if not exists stores_day_idx on public.stores ((coalesce(launched, first_seen)));
analyze public.stores;

-- 4. Tell the API to pick up the new function straight away
notify pgrst, 'reload schema';
