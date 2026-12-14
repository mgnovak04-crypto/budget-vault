-- Budget Vault - bill reminders on your phone (optional).
-- Run this after setup.sql: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- It is safe to run again. Then deploy the Edge Function and schedule it
-- (see docs/SETUP.md, "Bill reminders").
--
-- What the server keeps:
--   vault_push_subscriptions - where each of your devices receives notifications
--                              (an address at Apple's, Google's or Mozilla's push service)
--   vault_push_reminders     - when to send each reminder, and the reminder itself,
--                              encrypted on your device with a key the server never sees
--   vault_push_config        - this server's own key pair for sending (no client access)

create table if not exists public.vault_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  constraint vault_push_subscriptions_one_per_device unique (user_id, endpoint),
  constraint vault_push_subscriptions_endpoint check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  constraint vault_push_subscriptions_keys check (length(p256dh) between 80 and 100 and length(auth) between 16 and 32)
);

create table if not exists public.vault_push_reminders (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  subscription_id uuid not null references public.vault_push_subscriptions (id) on delete cascade,
  send_at timestamptz not null,
  payload text not null,
  -- PostgreSQL regexes allow at most 255 repeats, so the length is checked separately.
  constraint vault_push_reminders_payload check (length(payload) between 20 and 2000 and payload ~ '^[A-Za-z0-9_-]+$')
);
-- Fix for databases set up with the first version of this file, whose check could
-- never pass (its regex was invalid), so no reminder could be saved.
alter table public.vault_push_reminders drop constraint if exists vault_push_reminders_payload;
alter table public.vault_push_reminders add constraint vault_push_reminders_payload
  check (length(payload) between 20 and 2000 and payload ~ '^[A-Za-z0-9_-]+$');
create index if not exists vault_push_reminders_send_at on public.vault_push_reminders (send_at);
create index if not exists vault_push_reminders_user on public.vault_push_reminders (user_id);
create index if not exists vault_push_reminders_subscription on public.vault_push_reminders (subscription_id);

create table if not exists public.vault_push_config (
  id integer primary key default 1,
  public_key text not null,
  private_jwk jsonb not null,
  created_at timestamptz not null default now(),
  constraint vault_push_config_single_row check (id = 1)
);

alter table public.vault_push_subscriptions enable row level security;
alter table public.vault_push_reminders enable row level security;
alter table public.vault_push_config enable row level security;

revoke all on table public.vault_push_subscriptions, public.vault_push_reminders, public.vault_push_config from anon, authenticated;
grant select, insert, delete on table public.vault_push_subscriptions to authenticated;
grant select, insert, delete on table public.vault_push_reminders to authenticated;
-- vault_push_config: no client grants and no policies; only the Edge Function (secret key) reads it.
grant select, insert, delete on table public.vault_push_subscriptions to service_role;
grant select, insert, delete on table public.vault_push_reminders to service_role;
grant select, insert on table public.vault_push_config to service_role;

drop policy if exists "Users read their own devices" on public.vault_push_subscriptions;
create policy "Users read their own devices" on public.vault_push_subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Users add their own devices" on public.vault_push_subscriptions;
create policy "Users add their own devices" on public.vault_push_subscriptions
  for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "Users remove their own devices" on public.vault_push_subscriptions;
create policy "Users remove their own devices" on public.vault_push_subscriptions
  for delete to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users read their own reminders" on public.vault_push_reminders;
create policy "Users read their own reminders" on public.vault_push_reminders
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Users add reminders for their own devices" on public.vault_push_reminders;
create policy "Users add reminders for their own devices" on public.vault_push_reminders
  for insert to authenticated with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.vault_push_subscriptions s where s.id = subscription_id and s.user_id = (select auth.uid()))
  );
drop policy if exists "Users remove their own reminders" on public.vault_push_reminders;
create policy "Users remove their own reminders" on public.vault_push_reminders
  for delete to authenticated using ((select auth.uid()) = user_id);

-- At most 10 devices and 1,000 waiting reminders per account.
create or replace function public.vault_push_limits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'vault_push_subscriptions'
     and (select count(*) from public.vault_push_subscriptions where user_id = new.user_id) >= 10 then
    raise exception 'too many devices for reminders';
  end if;
  if tg_table_name = 'vault_push_reminders'
     and (select count(*) from public.vault_push_reminders where user_id = new.user_id) >= 1000 then
    raise exception 'too many reminders';
  end if;
  return new;
end;
$$;
revoke all on function public.vault_push_limits() from public, anon, authenticated;

drop trigger if exists vault_push_subscriptions_limit on public.vault_push_subscriptions;
create trigger vault_push_subscriptions_limit before insert on public.vault_push_subscriptions
  for each row execute function public.vault_push_limits();
drop trigger if exists vault_push_reminders_limit on public.vault_push_reminders;
create trigger vault_push_reminders_limit before insert on public.vault_push_reminders
  for each row execute function public.vault_push_limits();

-- Takes the reminders that are due, so each is sent once even if two runs overlap.
-- Only the Edge Function (secret key) may call it.
create or replace function public.vault_push_claim_due(max_rows integer default 200)
returns table (user_id uuid, subscription_id uuid, endpoint text, p256dh text, auth text, payload text, send_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  with due as (
    delete from public.vault_push_reminders r
    where r.id in (
      select id from public.vault_push_reminders
      where send_at <= now()
      order by send_at
      limit greatest(1, least(max_rows, 500))
      for update skip locked
    )
    returning r.user_id, r.subscription_id, r.payload, r.send_at
  )
  select due.user_id, due.subscription_id, s.endpoint, s.p256dh, s.auth, due.payload, due.send_at
  from due join public.vault_push_subscriptions s on s.id = due.subscription_id;
$$;
revoke all on function public.vault_push_claim_due(integer) from public, anon, authenticated;
grant execute on function public.vault_push_claim_due(integer) to service_role;
