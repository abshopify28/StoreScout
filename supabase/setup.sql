-- =====================================================================
-- StoreScout – Supabase setup
-- Paste this whole file into Supabase → SQL Editor → New query → Run.
-- BEFORE running: change YOUR-EMAIL@example.com (line 14) to the email
-- you will sign up with. That account becomes the owner (free, full access).
-- Safe to run again later (e.g. to change the owner email or trial days).
-- =====================================================================

-- 1. App settings (only readable by the database itself, never by visitors)
create table if not exists public.app_settings (key text primary key, value text);
alter table public.app_settings enable row level security;

insert into public.app_settings (key, value) values
  ('owner_email', 'YOUR-EMAIL@example.com'),   -- << your email here
  ('trial_days',  '3')                          -- free trial length for new accounts
on conflict (key) do update set value = excluded.value;

-- 2. One profile per account: trial end, paid-until date, owner flag
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  email       text,
  created_at  timestamptz not null default now(),
  trial_ends  timestamptz,
  paid_until  timestamptz,
  is_owner    boolean not null default false,
  note        text
);
alter table public.profiles enable row level security;

-- New sign-up → create profile with a free trial; owner email gets owner access
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  owner_email text;
  days int;
begin
  select value into owner_email from app_settings where key = 'owner_email';
  select coalesce(nullif(value, '')::int, 3) into days from app_settings where key = 'trial_days';
  insert into profiles (id, email, trial_ends, is_owner)
  values (new.id, new.email, now() + make_interval(days => coalesce(days, 3)),
          lower(new.email) = lower(coalesce(owner_email, '')))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

-- Helpers used by the security rules
create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_owner from profiles where id = auth.uid()), false)
$$;

create or replace function public.has_access()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select is_owner
        or coalesce(paid_until > now(), false)
        or coalesce(trial_ends > now(), false)
    from profiles where id = auth.uid()
  ), false)
$$;

-- People can read their own profile; the owner can read everyone's.
-- Nobody can change their own trial or paid dates from the website.
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select using (id = auth.uid() or public.is_owner());

-- 3. Stores collected by the robot
create table if not exists public.stores (
  domain      text primary key,
  data        jsonb not null,
  platform    text,
  category    text,
  country     text,
  launched    timestamptz,
  first_seen  timestamptz not null default now()
);
create index if not exists stores_launched_idx   on public.stores (launched desc);
create index if not exists stores_first_seen_idx on public.stores (first_seen desc);
alter table public.stores enable row level security;

-- Only members with an active trial, a paid plan, or the owner can read stores.
-- Only the robot (service key) can add stores.
drop policy if exists "members read stores" on public.stores;
create policy "members read stores" on public.stores
  for select using (public.has_access());

-- 4. Owner tools (used by the Admin panel)
--    add_days > 0 → extend paid access by that many days
--    add_days = 0 → remove access (ends trial and paid plan now)
create or replace function public.admin_set_access(target uuid, add_days int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if add_days > 0 then
    update profiles
       set paid_until = greatest(coalesce(paid_until, now()), now()) + make_interval(days => add_days)
     where id = target;
  else
    update profiles set paid_until = null, trial_ends = now() where id = target;
  end if;
end $$;

create or replace function public.admin_set_note(target uuid, new_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  update profiles set note = new_note where id = target;
end $$;

-- Store count for members (fast, without downloading every store)
create or replace function public.store_stats()
returns json language sql stable security definer set search_path = public as $$
  select case when public.has_access() then
    json_build_object('total', (select count(*) from stores),
                      'updated', (select max(first_seen) from stores))
  else null end
$$;

-- 5. If you already signed up before running this, fix up profiles and owner flag
insert into public.profiles (id, email, trial_ends)
select u.id, u.email, now() + interval '3 days'
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

update public.profiles
   set is_owner = (lower(email) = lower((select value from public.app_settings where key = 'owner_email')));

-- 6. Card payments (Paystack). Only the server function (service key) can record a
--    payment; each Paystack reference can be used once.
create table if not exists public.payments (
  reference   text primary key,
  user_id     uuid references auth.users on delete set null,
  email       text,
  amount      bigint,
  currency    text,
  days        int,
  paid_at     timestamptz not null default now()
);
alter table public.payments enable row level security;
drop policy if exists "owner reads payments" on public.payments;
create policy "owner reads payments" on public.payments for select using (public.is_owner());

create or replace function public.grant_paid_access(target uuid, add_days int, ref text, paid_amount bigint, paid_currency text, payer_email text)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare new_until timestamptz;
begin
  insert into payments (reference, user_id, email, amount, currency, days)
  values (ref, target, payer_email, paid_amount, paid_currency, add_days);      -- fails if reference was already used
  update profiles
     set paid_until = greatest(coalesce(paid_until, now()), now()) + make_interval(days => add_days)
   where id = target
  returning paid_until into new_until;
  return new_until;
end $$;
-- only the server (service_role) may call it, never the website
revoke all on function public.grant_paid_access(uuid, int, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.grant_paid_access(uuid, int, text, bigint, text, text) to service_role;

-- 7. Let the website read the tables (newer Supabase projects don't do this automatically).
--    The security rules above still decide what each person can see.
grant usage on schema public to anon, authenticated;
grant select on public.profiles to authenticated;
grant select on public.stores to authenticated;
grant select on public.payments to authenticated;
grant execute on function public.is_owner(), public.has_access() to anon, authenticated;
grant execute on function public.store_stats() to authenticated;
grant execute on function public.admin_set_access(uuid, int) to authenticated;
grant execute on function public.admin_set_note(uuid, text) to authenticated;
