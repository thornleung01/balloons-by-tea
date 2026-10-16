-- ==========================================================================
-- 80-payments.sql — E-transfer payment references, payment tracking fields
-- and quote follow-up timing.
-- ==========================================================================
-- Run this in Supabase: Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run it AFTER supabase-setup.sql and
-- supabase-migrations/10-orders-v2.sql. Safe to re-run (if not exists /
-- create or replace / drop ... if exists everywhere). Purely additive: no
-- column, row or policy that already exists is removed.
--
-- Until this has been run nothing breaks:
--   - the public checkout does not know about any of this;
--   - the admin Orders tab keeps the old AUR-XXXXXX reference, hides the
--     "Match e-transfers" tool's reference matching and shows a calm notice
--     that names this file; "Record payment" still works (it only needs
--     the Orders v2 columns);
--   - the Overview "Quotes waiting for a reply" card falls back to the
--     order's created_at instead of quote_sent_at.
--
-- What this adds (owner guide: docs/admin-payments.md):
--   1. public.orders.payment_reference  short human-typable reference such as
--      BT-7K3Q9 that the customer puts in their e-transfer message. Made by
--      the database on every insert (BEFORE INSERT trigger), unique, never
--      taken from what the customer sends. Existing orders are backfilled.
--   2. public.orders.payment_method / payment_received_at: written by the
--      admin page when a payment is recorded. Reset on public inserts.
--   3. public.orders.quote_sent_at: set by a BEFORE UPDATE trigger whenever an
--      order's status changes to 'quoted'. Quoted orders already in the
--      table are backfilled (from the timeline when it has the change, else
--      from the moment this script runs, so old quotes don't show up as
--      months overdue).
--
-- Payments themselves are stored as order_events rows (kind 'payment', see
-- js/admin-payments.js) with amount_paid kept as the running sum, so no new
-- table is needed. Every function here is security definer with an empty
-- search_path and schema-qualified names, same hardening as the other
-- order triggers.

-- 1. Columns --------------------------------------------------------------

alter table public.orders add column if not exists payment_reference text;
alter table public.orders add column if not exists payment_method text;
alter table public.orders add column if not exists payment_received_at timestamptz;
alter table public.orders add column if not exists quote_sent_at timestamptz;

-- Unique among orders that have one. A partial unique index (rather than a
-- table constraint) so re-running this file is a no-op.
create unique index if not exists orders_payment_reference_key
  on public.orders (payment_reference)
  where payment_reference is not null;

alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders add constraint orders_payment_method_check
  check (payment_method is null or payment_method in ('etransfer', 'cash', 'other')) not valid;

create index if not exists orders_quote_sent_at_idx
  on public.orders (quote_sent_at)
  where status = 'quoted';

-- 2. Reference generator --------------------------------------------------

-- 'BT-' + 5 characters from an alphabet without 0, O, 1, I and L (31
-- symbols, about 28 million combinations). If five characters keep
-- colliding (they won't for a long time) it moves to six. Not a secret:
-- the reference identifies a payment, it doesn't authorise anything.
create or replace function public.generate_payment_reference()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_len integer := 5;
  v_try integer := 0;
  v_ref text;
  i integer;
begin
  loop
    v_ref := 'BT-';
    for i in 1 .. v_len loop
      v_ref := v_ref || pg_catalog.substr(alphabet, 1 + pg_catalog.floor(pg_catalog.random() * 31)::integer, 1);
    end loop;
    exit when not exists (select 1 from public.orders o where o.payment_reference = v_ref);
    v_try := v_try + 1;
    if v_try >= 20 then
      v_len := 6;
    end if;
    if v_try >= 200 then
      raise exception 'could not generate a unique payment reference';
    end if;
  end loop;
  return v_ref;
end;
$$;

revoke all on function public.generate_payment_reference() from public, anon, authenticated;

-- 3. Insert trigger: reference + admin-only payment fields -------------------

-- Anyone can insert an order, and the insert policy can't restrict columns,
-- so for every insert that isn't made by the admin this throws away whatever
-- was sent for the reference and the payment fields and uses the database's
-- own values. The admin (e.g. "Restore from backup") may keep a reference
-- that already exists in the backup, as long as it has the right shape and
-- isn't taken. Also stamps quote_sent_at when an admin inserts an order that
-- is already 'quoted'.
-- Separate from orders_reset_admin_fields / orders_v2_insert_guard so that
-- re-running supabase-setup.sql or 10-orders-v2.sql can never drop it.
create or replace function public.orders_set_payment_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin boolean := coalesce(public.is_admin(), false);
begin
  if not v_admin then
    new.payment_reference := null;
    new.payment_method := null;
    new.payment_received_at := null;
    new.quote_sent_at := null;
  end if;

  if new.payment_reference is not null
     and (new.payment_reference !~ '^[A-Z0-9-]{3,24}$'
          -- "other row": a merge-restore (INSERT .. ON CONFLICT (id) DO UPDATE)
          -- of an order that still exists arrives with its own reference.
          or exists (select 1 from public.orders o
                      where o.payment_reference = new.payment_reference
                        and o.id is distinct from new.id)) then
    new.payment_reference := null;
  end if;
  if new.payment_reference is null then
    new.payment_reference := public.generate_payment_reference();
  end if;

  if new.status = 'quoted' and new.quote_sent_at is null then
    new.quote_sent_at := pg_catalog.now();
  end if;
  return new;
end;
$$;

revoke all on function public.orders_set_payment_reference() from public;

drop trigger if exists orders_set_payment_reference on public.orders;
create trigger orders_set_payment_reference
  before insert on public.orders
  for each row
  execute function public.orders_set_payment_reference();

-- 4. Update trigger: quote_sent_at -------------------------------------------

-- Starts the follow-up clock each time an order becomes 'quoted'. Moving it
-- on (contacted, fulfilled, cancelled) leaves the old time in place; the
-- Overview card only looks at orders that are currently 'quoted'.
create or replace function public.orders_track_quote_sent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'quoted' and old.status is distinct from 'quoted' then
    new.quote_sent_at := pg_catalog.now();
  elsif new.status = 'quoted' and new.quote_sent_at is null then
    new.quote_sent_at := pg_catalog.now();
  end if;
  return new;
end;
$$;

revoke all on function public.orders_track_quote_sent() from public;

drop trigger if exists orders_track_quote_sent on public.orders;
create trigger orders_track_quote_sent
  before update on public.orders
  for each row
  execute function public.orders_track_quote_sent();

-- 5. Backfill -------------------------------------------------------------

-- Quotes first, then references: giving an order its reference is an UPDATE,
-- and orders_track_quote_sent would stamp quote_sent_at = now() on a quoted order
-- that has none yet, hiding the (earlier) time the timeline knows.
-- Quotes that already exist: the last time the timeline says the order became
-- 'quoted', else now (conservative: the follow-up clock starts today).
do $$
begin
  if to_regclass('public.order_events') is not null then
    update public.orders o
       set quote_sent_at = coalesce(
             (select max(e.created_at) from public.order_events e
               where e.order_id = o.id and e.kind = 'status' and e.to_value = 'quoted'),
             pg_catalog.now())
     where o.status = 'quoted' and o.quote_sent_at is null;
  else
    update public.orders set quote_sent_at = pg_catalog.now()
     where status = 'quoted' and quote_sent_at is null;
  end if;
end;
$$;

-- One row at a time so each reference sees the ones made before it.
do $$
declare
  r record;
begin
  for r in select o.id from public.orders o where o.payment_reference is null order by o.id loop
    update public.orders
       set payment_reference = public.generate_payment_reference()
     where id = r.id and payment_reference is null;
  end loop;
end;
$$;
