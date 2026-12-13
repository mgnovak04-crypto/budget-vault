-- Budget Vault - database setup.
-- Run this once in your Supabase project: Dashboard -> SQL Editor -> New query ->
-- paste everything -> Run. It is safe to run again.
--
-- The app stores ONE row per user, and that row contains only:
--   kdf                  - public key-derivation settings (algorithm, rounds, random salt)
--   wrapped_key          - your data key, encrypted with your master password
--   recovery_wrapped_key - the same key, encrypted with your recovery key
--   ciphertext           - your budget, encrypted (AES-256-GCM) in your browser
-- The server never receives your master password, recovery key or readable data.

create table if not exists public.vaults (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  kdf jsonb not null,
  wrapped_key text not null,
  recovery_wrapped_key text not null,
  ciphertext text not null,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  constraint vaults_kdf_is_object check (jsonb_typeof(kdf) = 'object'),
  constraint vaults_wrapped_key_size check (length(wrapped_key) between 40 and 200),
  constraint vaults_recovery_key_size check (length(recovery_wrapped_key) between 40 and 200),
  constraint vaults_ciphertext_size check (length(ciphertext) <= 20000000),
  constraint vaults_version_positive check (version >= 1)
);

-- Row Level Security: each signed-in user can reach only their own row.
alter table public.vaults enable row level security;

revoke all on table public.vaults from anon, authenticated;
grant select, insert, update, delete on table public.vaults to authenticated;

drop policy if exists "Users can read their own vault" on public.vaults;
create policy "Users can read their own vault" on public.vaults
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own vault" on public.vaults;
create policy "Users can create their own vault" on public.vaults
  for insert to authenticated with check ((select auth.uid()) = user_id and version = 1);

drop policy if exists "Users can update their own vault" on public.vaults;
create policy "Users can update their own vault" on public.vaults
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own vault" on public.vaults;
create policy "Users can delete their own vault" on public.vaults
  for delete to authenticated using ((select auth.uid()) = user_id);

-- Every save must bump the version by exactly one (so two devices can't silently
-- overwrite each other), the owner can't change, and updated_at stays accurate.
create or replace function public.vaults_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id <> old.user_id then
    raise exception 'user_id cannot change';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'version must increase by exactly 1';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists vaults_before_update on public.vaults;
create trigger vaults_before_update
  before update on public.vaults
  for each row execute function public.vaults_before_update();

-- Lets a signed-in user permanently delete their own account. Deleting the auth
-- user also deletes their vault row (on delete cascade).
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
