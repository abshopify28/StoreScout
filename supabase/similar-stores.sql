-- StoreScout: "similar stores" suggestions for the Spy on Stores page.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
-- Only paid users and the owner can call it. It returns a few store names, never the whole list.

create or replace function public.similar_stores(p_category text, p_exclude text default '', p_limit int default 8)
returns table (domain text, name text, platform text, category text, country text, launched timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(my_plan(), 'none') not in ('owner', 'pro') then
    raise exception 'Upgrade to use this' using errcode = '42501';
  end if;
  return query
    select t.domain, coalesce(t.data->>'name', t.domain), t.platform, coalesce(t.category, 'General'), t.country, t.launched
    from (
      select s.* from stores s
      where s.platform = 'Shopify'
        and coalesce(s.category, 'General') = p_category
        and s.domain <> lower(coalesce(p_exclude, ''))
      order by s.first_seen desc
      limit 200
    ) t
    order by random()
    limit least(greatest(p_limit, 1), 12);
end $$;
revoke all on function public.similar_stores(text, text, int) from public, anon;
grant execute on function public.similar_stores(text, text, int) to authenticated;
notify pgrst, 'reload schema';
