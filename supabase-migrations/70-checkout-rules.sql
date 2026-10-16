-- ==========================================================================
-- 70-checkout-rules.sql — Minimum notice, delivery fee by area, tax fields
-- ==========================================================================
-- Used by js/pricing.js, js/checkout-rules.js, the public cart / checkout /
-- custom-order forms, and the admin Products, Delivery, Settings and Orders
-- tabs. Run it in the Supabase SQL editor AFTER supabase-setup.sql and
-- 10-orders-v2.sql (it needs public.products, public.delivery_areas,
-- public.orders, public.site_settings and public.is_admin()).
--
-- Safe to re-run: every column is `add column if not exists`, every
-- constraint is drop-then-add (`not valid`, same reasoning as
-- supabase-setup.sql: enforced on every new write without failing on an odd
-- legacy row), and the function is `create or replace`. Purely additive:
-- nothing is renamed, dropped or rewritten.
--
-- Until this has been run, nothing breaks:
--   - the public checkout notices the new orders columns are missing and
--     resends the order without them (the totals are still in `total`,
--     `total_amount` and the summary text);
--   - the admin shows a notice in the places that need the new columns.
-- Nothing changes for customers until the owner sets the rules in the admin
-- Settings tab ("Orders") and the Delivery tab.
--
-- What this adds:
--   1. products.min_notice_days   (null = use the site default)
--   2. delivery_areas.fee / free_over  (fee 0 = free; free_over null = never
--      free by cart size)
--   3. orders.subtotal / delivery_fee / tax_amount / delivery_area. The
--      existing total_amount stays the FINAL total (items + delivery + tax).
--   4. A BEFORE INSERT trigger, orders_checkout_rules_guard, that rejects a
--      customer's order whose event date is sooner than today + the minimum
--      notice, and tidies the new money fields on customer inserts.
--
-- Site settings (site_settings rows; no row = the rule is off):
--   min_notice_days_default   whole days, 0 or missing = off
--   tax_mode                  'none' | 'included' | 'added'  (default none)
--   tax_rate                  percent, e.g. 13
--   tax_label                 e.g. HST
--   tax_number                optional business number for receipts
-- The settings are plain site_settings rows, so they need no schema change.

-- 0. Prerequisite check ---------------------------------------------------

-- The insert guard below reads orders.event_on and orders.items from
-- 10-orders-v2.sql. Stop with a clear message rather than install a trigger
-- that would then break every checkout.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'orders' and column_name = 'event_on'
  ) then
    raise exception 'Run supabase-migrations/10-orders-v2.sql before 70-checkout-rules.sql.';
  end if;
end
$$;

-- 1. Products -------------------------------------------------------------

alter table public.products add column if not exists min_notice_days int;

alter table public.products drop constraint if exists products_min_notice_check;
alter table public.products add constraint products_min_notice_check
  check (min_notice_days is null or (min_notice_days >= 0 and min_notice_days <= 365)) not valid;

-- 2. Delivery areas -------------------------------------------------------

alter table public.delivery_areas add column if not exists fee numeric(10,2) not null default 0;
alter table public.delivery_areas add column if not exists free_over numeric(10,2);

alter table public.delivery_areas drop constraint if exists delivery_areas_fee_check;
alter table public.delivery_areas add constraint delivery_areas_fee_check
  check (fee >= 0 and fee <= 100000 and (free_over is null or (free_over >= 0 and free_over <= 1000000))) not valid;

-- 3. Orders ---------------------------------------------------------------

-- Items total before delivery and tax. null on orders placed before this
-- existed (the admin falls back to total_amount for those).
alter table public.orders add column if not exists subtotal numeric(10,2);
alter table public.orders add column if not exists delivery_fee numeric(10,2) not null default 0;
-- Tax charged on top ('added') or contained in the total ('included').
alter table public.orders add column if not exists tax_amount numeric(10,2) not null default 0;
-- The FSA (first three characters of the postal code) the fee was based on.
alter table public.orders add column if not exists delivery_area text;

alter table public.orders drop constraint if exists orders_checkout_amounts_check;
alter table public.orders add constraint orders_checkout_amounts_check
  check ((subtotal is null or subtotal >= 0) and delivery_fee >= 0 and tax_amount >= 0) not valid;

-- 4. Insert guard ---------------------------------------------------------

-- Anyone can insert an order and the insert policy can't restrict columns,
-- so the server repeats the one rule that matters here: the minimum notice.
-- For every insert that isn't the admin:
--   - the new money fields are kept sane (negative or absurd values reset);
--   - when event_on (or, failing that, the old free-text event_date) is a
--     real date, it must be at least min notice days away. The notice is the
--     site default (site_settings.min_notice_days_default) and, for a
--     'checkout' order, the largest min_notice_days of the products in
--     items[] (product_id like 'sb-12' or 12). Custom orders use only the
--     site default.
-- It never rejects an order with no event date, never rejects when the
-- settings are missing or unreadable, and gives every browser a day of
-- slack: "today" here is the UTC date minus one, so a customer in any time
-- zone who picked a date their own browser allowed is not turned away.
-- Raises 'order_notice_required' (P0001), which js/app.js turns into a
-- friendly message. security definer + empty search_path, same hardening as
-- the other order triggers.
create or replace function public.orders_checkout_rules_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice int := 0;
  v_raw text;
  v_line jsonb;
  v_pid text;
  v_prod int;
  v_day date;
  v_today date;
  v_earliest date;
begin
  if coalesce(public.is_admin(), false) then
    return new;
  end if;

  if new.subtotal is not null and (new.subtotal < 0 or new.subtotal > 1000000) then
    new.subtotal := null;
  end if;
  if new.delivery_fee is null or new.delivery_fee < 0 or new.delivery_fee > 100000 then
    new.delivery_fee := 0;
  end if;
  if new.tax_amount is null or new.tax_amount < 0 or new.tax_amount > 1000000 then
    new.tax_amount := 0;
  end if;
  new.delivery_area := pg_catalog.left(new.delivery_area, 20);

  -- The date to check. orders_v2_insert_guard fills event_on from the old
  -- text date, but it runs after this trigger, so do the same lookup here.
  v_day := new.event_on;
  if v_day is null then
    begin
      v_day := public.orders_parse_event_date(new.event_date);
    exception when others then
      v_day := null;
    end;
  end if;
  if v_day is null then
    return new;
  end if;

  begin
    select s.value into v_raw
      from public.site_settings s
     where s.key = 'min_notice_days_default';
    if v_raw is not null and pg_catalog.btrim(v_raw) ~ '^[0-9]{1,3}$' then
      v_notice := pg_catalog.btrim(v_raw)::int;
    end if;

    if new.kind = 'checkout'
       and new.items is not null
       and pg_catalog.jsonb_typeof(new.items) = 'array'
       and pg_catalog.jsonb_array_length(new.items) <= 100 then
      for v_line in select * from pg_catalog.jsonb_array_elements(new.items) loop
        if pg_catalog.jsonb_typeof(v_line) <> 'object' then
          continue;
        end if;
        v_pid := pg_catalog.regexp_replace(
          coalesce(v_line->>'product_id', v_line->>'id', ''), '^sb-', '');
        if v_pid ~ '^[0-9]{1,15}$' then
          select p.min_notice_days into v_prod
            from public.products p
           where p.id = v_pid::bigint;
          if v_prod is not null and v_prod > v_notice then
            v_notice := v_prod;
          end if;
        end if;
      end loop;
    end if;
  exception when others then
    -- A missing table or column, a bad value: skip the rule, never block.
    return new;
  end;

  if v_notice > 0 then
    v_today := (pg_catalog.timezone('utc', pg_catalog.now()))::date - 1;
    v_earliest := v_today + v_notice;
    if v_day < v_earliest then
      raise exception 'order_notice_required'
        using errcode = 'P0001',
              hint = 'This order needs ' || v_notice || ' days notice.';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.orders_checkout_rules_guard() from public;

drop trigger if exists orders_checkout_rules_guard on public.orders;
create trigger orders_checkout_rules_guard
  before insert on public.orders
  for each row
  execute function public.orders_checkout_rules_guard();
