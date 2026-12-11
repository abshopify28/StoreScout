-- StoreScout fix: owner email + profiles + table permissions. Safe to run more than once.

-- 1. The owner email (the one you log in with)
insert into public.app_settings (key, value) values ('owner_email', 'sheftechofficial@outlook.com')
on conflict (key) do update set value = excluded.value;

-- 2. Create a profile for any account that doesn't have one
insert into public.profiles (id, email, trial_ends)
select u.id, u.email, now() + interval '3 days'
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

-- 3. Mark the owner
update public.profiles
   set is_owner = (lower(email) = lower((select value from public.app_settings where key = 'owner_email')));

-- 4. Let the website read the tables (security rules still decide what each person sees)
grant usage on schema public to anon, authenticated;
grant select on public.profiles to authenticated;
grant select on public.stores to authenticated;
grant select on public.payments to authenticated;
grant execute on function public.is_owner(), public.has_access() to anon, authenticated;
grant execute on function public.store_stats() to authenticated;
grant execute on function public.admin_set_access(uuid, int) to authenticated;
grant execute on function public.admin_set_note(uuid, text) to authenticated;

-- 5. Check: you should see your email with is_owner = true
select email, is_owner, trial_ends from public.profiles;
