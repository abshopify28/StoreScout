-- StoreScout: server-side limit for "Check a store" (free trial = 15 different stores per day).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.

create table if not exists public.check_domains (
  user_id uuid not null,
  day     date not null,
  domain  text not null,
  primary key (user_id, day, domain)
);
alter table public.check_domains enable row level security;   -- no policies: only the server can touch it

insert into public.app_settings (key, value) values ('trial_check_limit', '15') on conflict (key) do nothing;

-- Called by the website's fetch helper (server only). Registers a store check and says whether it is allowed.
create or replace function public.consume_check(p_user uuid, p_domain text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pl text; lim int; used int; d date := (now() at time zone 'UTC')::date; dom text := lower(coalesce(p_domain, ''));
begin
  select case when p.is_owner then 'owner' when p.paid_until > now() then 'pro' when p.trial_ends > now() then 'trial' else 'none' end
    into pl from profiles p where p.id = p_user;
  pl := coalesce(pl, 'none');
  if pl in ('owner', 'pro') then return jsonb_build_object('ok', true, 'plan', pl); end if;
  if pl = 'none' then return jsonb_build_object('ok', false, 'plan', pl); end if;
  -- trial
  select coalesce(nullif(value, '')::int, 15) into lim from app_settings where key = 'trial_check_limit';
  lim := coalesce(lim, 15);
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  if dom <> '' and exists (select 1 from check_domains where user_id = p_user and day = d and domain = dom) then
    select count(*) into used from check_domains where user_id = p_user and day = d;
    return jsonb_build_object('ok', true, 'plan', pl, 'used', used, 'limit', lim);
  end if;
  select count(*) into used from check_domains where user_id = p_user and day = d;
  if dom = '' or used >= lim then return jsonb_build_object('ok', false, 'plan', pl, 'used', used, 'limit', lim); end if;
  insert into check_domains (user_id, day, domain) values (p_user, d, dom);
  return jsonb_build_object('ok', true, 'plan', pl, 'used', used + 1, 'limit', lim);
end $$;
revoke all on function public.consume_check(uuid, text) from public, anon, authenticated;
grant execute on function public.consume_check(uuid, text) to service_role;

-- What the user sees under the box: how many checks used today
create or replace function public.my_check_usage()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare lim int; used int;
begin
  select coalesce(nullif(value, '')::int, 15) into lim from app_settings where key = 'trial_check_limit';
  select count(*) into used from check_domains where user_id = auth.uid() and day = (now() at time zone 'UTC')::date;
  return jsonb_build_object('plan', coalesce(my_plan(), 'none'), 'used', used, 'limit', coalesce(lim, 15));
end $$;
revoke all on function public.my_check_usage() from public, anon;
grant execute on function public.my_check_usage() to authenticated;
