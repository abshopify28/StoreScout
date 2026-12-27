-- StoreScout: counts of stores by platform and by category (shown as clickable chips under the niche box).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Only totals are returned, never the stores themselves.

create or replace function public.store_filter_counts()
returns table (kind text, name text, n bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(my_plan(), 'none') = 'none' then
    raise exception 'Upgrade to see leads' using errcode = '42501';
  end if;
  return query
    select 'platform'::text, s.platform, count(*)::bigint from stores s where s.platform is not null group by s.platform
    union all
    select 'category'::text, s.category, count(*)::bigint from stores s where s.category is not null group by s.category;
end $$;

revoke all on function public.store_filter_counts() from public, anon;
grant execute on function public.store_filter_counts() to authenticated;
