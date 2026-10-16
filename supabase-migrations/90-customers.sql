-- ==========================================================================
-- 90-customers.sql — Customers tab: private notes, tags and "do not contact"
-- ==========================================================================
-- Run in Supabase: Dashboard -> SQL Editor -> New query -> paste this whole
-- file -> Run. Run it AFTER supabase-setup.sql (it uses public.is_admin()), and
-- preferably after 30-safety.sql too (public.is_staff_or_admin(), so staff
-- can keep notes; without it only the owner can). Safe to re-run: if not
-- exists / create or replace / drop ... if exists only. It never drops a
-- table or a column and never edits a row of your shop data.
--
-- There is no customers table on purpose: a customer is worked out in the
-- browser from the orders (same phone number or same email = same person).
-- This file only adds the one small table that remembers what YOU typed
-- about a customer:
--
--   public.customer_notes
--     customer_key    text primary key. Looks like 'phone:6475550123' (last
--                     10 digits), 'email:ann@example.com' or 'order:123'
--                     (an order with no phone and no email). Chosen by
--                     js/admin-customers.js; see docs/admin-customers.md.
--     notes           private free text.
--     tags            text[]  ('VIP', 'allergic to latex', ...).
--     do_not_contact  boolean, shows a warning and disables the WhatsApp and
--                     email buttons in the customer panel.
--     updated_at      set by a trigger.
--     updated_by      set by a trigger from the login email.
--
-- Access: the owner and staff can read, add and edit (staff may keep notes
-- on customers, like they can on orders). Only the owner can delete.
-- Nobody who is not logged in as owner/staff can see it (the public site
-- never reads this table).
--
-- Until this file has been run the Customers tab still lists and searches
-- customers (read only); the notes box says "run supabase-migrations/
-- 90-customers.sql first".

-- --------------------------------------------------------------------------
-- 1. Table
-- --------------------------------------------------------------------------

create table if not exists public.customer_notes (
  customer_key text primary key,
  notes text not null default '',
  tags text[] not null default '{}',
  do_not_contact boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

alter table public.customer_notes add column if not exists notes text not null default '';
alter table public.customer_notes add column if not exists tags text[] not null default '{}';
alter table public.customer_notes add column if not exists do_not_contact boolean not null default false;
alter table public.customer_notes add column if not exists updated_at timestamptz not null default now();
alter table public.customer_notes add column if not exists updated_by text not null default '';

-- Sanity limits so a bad client can't store something huge.
alter table public.customer_notes drop constraint if exists customer_notes_limits;
alter table public.customer_notes add constraint customer_notes_limits check (
  char_length(customer_key) between 1 and 200
  and char_length(notes) <= 20000
  and coalesce(array_length(tags, 1), 0) <= 50
) not valid;

alter table public.customer_notes enable row level security;

-- --------------------------------------------------------------------------
-- 2. Policies (owner + staff read/write, owner-only delete)
-- --------------------------------------------------------------------------

-- Staff access needs public.is_staff_or_admin() from 30-safety.sql. If that
-- file has not been run yet, only the owner gets access for now; re-run this
-- file after running 30-safety.sql to add staff.
do $$
declare
  v_check text := case
    when pg_catalog.to_regprocedure('public.is_staff_or_admin()') is not null then 'public.is_staff_or_admin()'
    else 'public.is_admin()'
  end;
begin
  if v_check = 'public.is_admin()' then
    raise notice '90-customers: 30-safety.sql not installed yet, only the owner can use customer notes (re-run this file after 30-safety.sql to add staff)';
  end if;

  drop policy if exists "Staff and owner can read customer notes" on public.customer_notes;
  execute pg_catalog.format('create policy "Staff and owner can read customer notes" on public.customer_notes for select to authenticated using (%s)', v_check);

  drop policy if exists "Staff and owner can add customer notes" on public.customer_notes;
  execute pg_catalog.format('create policy "Staff and owner can add customer notes" on public.customer_notes for insert to authenticated with check (%s)', v_check);

  drop policy if exists "Staff and owner can edit customer notes" on public.customer_notes;
  execute pg_catalog.format('create policy "Staff and owner can edit customer notes" on public.customer_notes for update to authenticated using (%s) with check (%s)', v_check, v_check);
end
$$;

drop policy if exists "Admin can delete customer notes" on public.customer_notes;
create policy "Admin can delete customer notes"
  on public.customer_notes for delete
  to authenticated
  using (public.is_admin());

revoke all on public.customer_notes from anon;
grant select, insert, update, delete on public.customer_notes to authenticated;

-- --------------------------------------------------------------------------
-- 3. Trigger: keep updated_at / updated_by honest
-- --------------------------------------------------------------------------
-- The browser never sets these two columns; whatever it sends is replaced.

create or replace function public.customer_notes_stamp()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  new.updated_by := coalesce(pg_catalog.lower(auth.email()), '');
  new.customer_key := pg_catalog.btrim(new.customer_key);
  new.notes := coalesce(new.notes, '');
  new.tags := coalesce(new.tags, '{}');
  return new;
end;
$$;

revoke all on function public.customer_notes_stamp() from public, anon, authenticated;

drop trigger if exists customer_notes_stamp on public.customer_notes;
create trigger customer_notes_stamp
  before insert or update on public.customer_notes
  for each row execute function public.customer_notes_stamp();

-- --------------------------------------------------------------------------
-- 4. Activity log (only if 30-safety.sql has been run)
-- --------------------------------------------------------------------------
-- Records who changed a customer's notes, same as products and orders. Skipped
-- quietly when the activity log is not installed; re-run this file after
-- running 30-safety.sql to add it.

do $$
begin
  if pg_catalog.to_regprocedure('public.audit_log_capture()') is not null
     and pg_catalog.to_regclass('public.audit_log') is not null then
    drop trigger if exists audit_log_capture on public.customer_notes;
    create trigger audit_log_capture
      after insert or update or delete on public.customer_notes
      for each row execute function public.audit_log_capture('customer_key');
  else
    raise notice '90-customers: the activity log (30-safety.sql) is not installed, customer note changes will not be logged';
  end if;
end
$$;
