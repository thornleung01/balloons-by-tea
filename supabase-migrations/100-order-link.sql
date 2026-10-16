-- ==========================================================================
-- Customer order status link (order.html?t=<token>)
-- ==========================================================================
-- Used by the public page order.html (js/order-status.js), the checkout /
-- custom-order success view (js/app.js), the admin order panel
-- (js/admin-orders.js "Customer link") and the notification email
-- (supabase/functions/notify-new-order). Run it AFTER supabase-setup.sql.
--
-- How to run: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Safe to re-run. Purely additive: nothing that exists is
-- removed or changed for existing orders.
--
-- Until this has been run, nothing breaks: the checkout notices the new
-- column is missing and sends the order without a link, and the success view
-- simply shows no "Track your order" link.
--
-- How it keeps orders private
--   * The public still cannot read the orders table (row level security is
--     untouched: anyone may INSERT an order, nobody but the team may SELECT).
--   * Each order gets a random, unguessable token (a uuid, 122 random bits)
--     that the customer's browser generates at checkout and sends with the
--     order. Only someone who holds the link can look the order up.
--   * The only door is the function public_order_status(token). It returns
--     ONE order as a small, fixed set of safe fields (first name, items,
--     dates, prices, balance, a status timeline). Never phone, email,
--     address, private notes, photos, ids, the activity log or other orders.
--   * An unknown, wrong or revoked token returns null (same answer for all
--     three), and each connection may look up at most 60 times an hour.
--
-- What this adds
--   1. orders.public_token (uuid, unique) and orders.public_token_revoked.
--   2. A guard trigger: customers may send a token with a new order but can
--      never mark it revoked; staff may create a missing link; only the
--      owner may replace or revoke one.
--   3. public.public_order_status(uuid): the lookup function.
--
-- It tolerates other upgrades being absent or present: payment reference,
-- subtotal / delivery fee / tax, colours and the payment instructions are
-- returned when their columns / settings exist and quietly left out when not.

-- 1. Columns --------------------------------------------------------------

alter table public.orders add column if not exists public_token uuid;
alter table public.orders add column if not exists public_token_revoked boolean not null default false;

create unique index if not exists orders_public_token_idx on public.orders (public_token);

-- 2. Guard ----------------------------------------------------------------

-- INSERT, anyone but the owner (so: the public checkout):
--   - public_token_revoked is forced to false (a customer can't pre-revoke);
--   - the all-zero uuid is not a token. Anything that isn't a well-formed
--     uuid is already refused by the column type.
-- UPDATE that changes public_token or public_token_revoked:
--   - the owner may do anything;
--   - staff may only add a link to an order that has none;
--   - changes with no logged-in user at all (the SQL editor, a service key)
--     are allowed, as with every other order column.
-- security definer + empty search_path + schema-qualified names, like the
-- other orders triggers. Separate from orders_reset_admin_fields() so that
-- re-running supabase-setup.sql can never drop these protections.
create or replace function public.orders_link_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not coalesce(public.is_admin(), false) then
      new.public_token_revoked := false;
    end if;
    if new.public_token = '00000000-0000-0000-0000-000000000000'::uuid then
      new.public_token := null;
    end if;
    return new;
  end if;

  if (new.public_token is distinct from old.public_token
      or new.public_token_revoked is distinct from old.public_token_revoked)
     and auth.uid() is not null
     and not coalesce(public.is_admin(), false) then
    -- A signed-in team member who is not an owner, i.e. staff.
    if not (old.public_token is null
            and new.public_token is not null
            and new.public_token_revoked is not distinct from old.public_token_revoked) then
      raise exception 'order_link_owner_only'
        using errcode = '42501',
              hint = 'Only an owner can replace or revoke a customer link. Staff can create a missing one.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.orders_link_guard() from public;

drop trigger if exists orders_link_guard on public.orders;
create trigger orders_link_guard
  before insert or update on public.orders
  for each row
  execute function public.orders_link_guard();

-- 3. The lookup function --------------------------------------------------

-- Tidies a list of names for display: accepts an array whose entries are
-- strings or objects with a name / label / color / hex, or a single string.
-- Returns a jsonb array of at most 20 short strings. Never throws.
create or replace function public.order_link_names(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  arr jsonb;
begin
  if p is null then
    return '[]'::jsonb;
  end if;
  arr := case pg_catalog.jsonb_typeof(p)
           when 'array' then p
           when 'string' then pg_catalog.jsonb_build_array(p)
           else '[]'::jsonb
         end;
  return coalesce((
    select pg_catalog.jsonb_agg(s.x)
    from (
      select pg_catalog.left(pg_catalog.btrim(
               case pg_catalog.jsonb_typeof(a.e)
                 when 'string' then a.e #>> '{}'
                 when 'object' then coalesce(a.e ->> 'name', a.e ->> 'label', a.e ->> 'color', a.e ->> 'colour', a.e ->> 'hex')
                 else null
               end), 120) as x
      from pg_catalog.jsonb_array_elements(arr) with ordinality as a(e, ord)
      order by a.ord
      limit 20
    ) s
    where s.x is not null and s.x <> ''
  ), '[]'::jsonb);
exception when others then
  return '[]'::jsonb;
end;
$$;

revoke all on function public.order_link_names(jsonb) from public, anon, authenticated;

-- Safe numeric cast: '12.50' -> 12.5, anything else -> null. Never throws.
create or replace function public.order_link_num(p text)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p is null or p !~ '^-?[0-9]{1,10}(\.[0-9]{1,4})?$' then
    return null;
  end if;
  return p::numeric;
exception when others then
  return null;
end;
$$;

revoke all on function public.order_link_num(text) from public, anon, authenticated;

-- public.public_order_status(p_token)
--
-- Returns one jsonb object for the order that owns p_token, or null when the
-- token is unknown, malformed (the uuid type rejects those before this runs),
-- revoked, or the caller has looked up too often. The object:
--   reference, alt_reference     order codes the customer can quote
--   first_name                   first word of the name only
--   kind                         'checkout' | 'custom'
--   status, status_label, stage  raw status, a customer-facing label, and the
--                                current step of the timeline
--   event {on, time, text, fulfillment, area}
--   items [{name, qty, variant, addons[], colors[], colour_notes,
--           unit_price, line_total}]
--   money {subtotal, delivery_fee, tax_amount, tax_label, total, deposit,
--          paid, balance}        balance is null while no total is set
--   payment_status               unpaid | deposit_paid | paid | refunded
--   payment {etransfer_email, instructions, reference}   only when a balance
--                                is owed and the owner has set instructions
--   colour_notes                 the customer's own colour request, if any
--   created_at, updated_at
--   timeline [{key, done, current, at}]  keys: placed, contacted, quoted,
--                                confirmed, fulfilled (or placed, cancelled)
--
-- It is volatile (not stable) because it records each lookup for the rate
-- limit. It reads orders as the function owner (security definer), so it
-- works even though anon has no right to read the table.
create or replace function public.public_order_status(p_token uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  per_key_hour     constant integer := 60;
  per_unknown_hour constant integer := 300;
  v_key        text;
  v_limit      integer;
  v_hits       integer;
  v            jsonb;
  v_id         bigint;
  v_status     text;
  v_pay_status text;
  v_kind       text;
  v_ref        text;
  v_pay_ref    text;
  v_total      numeric;
  v_paid       numeric;
  v_balance    numeric;
  v_items      jsonb;
  v_settings   jsonb := '{}'::jsonb;
  v_payment    jsonb := null;
  v_created    timestamptz;
  v_updated    timestamptz;
  t_contacted  timestamptz;
  t_quoted     timestamptz;
  t_confirmed  timestamptz;
  t_fulfilled  timestamptz;
  t_cancelled  timestamptz;
  d_confirmed  boolean;
  d_quoted     boolean;
  d_contacted  boolean;
  d_fulfilled  boolean;
  v_timeline   jsonb;
  v_stage      text;
  v_label      text;
begin
  if p_token is null then
    return null;
  end if;

  -- Rate limit (per connection, per hour). If the limiter tables are missing
  -- (older database) lookups are simply not limited.
  begin
    if not coalesce(public.rate_limit_exempt(), false) then
      v_key := public.rate_limit_client_key();
      delete from public.rate_limit_hits h
       where h.bucket = 'order_lookup' and h.created_at < now() - interval '1 hour';
      v_limit := per_key_hour;
      if v_key is null then
        v_limit := per_unknown_hour;
      end if;
      select count(*) into v_hits from public.rate_limit_hits h
       where h.bucket = 'order_lookup'
         and h.client_key is not distinct from v_key
         and h.created_at > now() - interval '1 hour';
      if v_hits >= v_limit then
        return null;
      end if;
      insert into public.rate_limit_hits (bucket, client_key) values ('order_lookup', v_key);
    end if;
  exception when others then
    null;
  end;

  -- to_jsonb(o) instead of named columns: columns added by other upgrades
  -- (payment_reference, subtotal, ...) are read when they exist and are just
  -- null when they don't, so this function never fails on a missing column.
  select pg_catalog.to_jsonb(o) into v
    from public.orders o
   where o.public_token = p_token
     and not coalesce(o.public_token_revoked, false)
   limit 1;
  if v is null then
    return null;
  end if;

  v_id         := public.order_link_num(v ->> 'id')::bigint;
  v_status     := coalesce(nullif(v ->> 'status', ''), 'new');
  v_pay_status := coalesce(nullif(v ->> 'payment_status', ''), 'unpaid');
  v_kind       := case when v ->> 'kind' = 'custom' then 'custom' else 'checkout' end;
  v_created    := (v ->> 'created_at')::timestamptz;

  -- Reference: the database-made payment reference when it exists, else the
  -- AUR- code the checkout wrote at the top of the summary.
  v_ref := upper(coalesce(
    substring(coalesce(v ->> 'summary', '') from '^\s*Ref:\s*(AUR-[A-Za-z0-9]+)'), ''));
  v_pay_ref := pg_catalog.left(pg_catalog.btrim(coalesce(v ->> 'payment_reference', '')), 40);

  -- Items --------------------------------------------------------------
  select coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'name', pg_catalog.left(coalesce(nullif(pg_catalog.btrim(t.e ->> 'name'), ''), 'Item'), 200),
             'qty', coalesce(public.order_link_num(t.e ->> 'qty'), 1),
             'variant', nullif(pg_catalog.left(pg_catalog.btrim(
                 case pg_catalog.jsonb_typeof(t.e -> 'variant')
                   when 'string' then t.e ->> 'variant'
                   when 'object' then coalesce(t.e -> 'variant' ->> 'name', t.e -> 'variant' ->> 'label')
                   else null
                 end), 200), ''),
             'addons', public.order_link_names(t.e -> 'addons'),
             'colors', public.order_link_names(t.e -> 'colors'),
             'colour_notes', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(t.e ->> 'colour_notes', t.e ->> 'color_notes', '')), 500), ''),
             'unit_price', public.order_link_num(t.e ->> 'unit_price'),
             'line_total', public.order_link_num(t.e ->> 'line_total')
           ) order by t.ord), '[]'::jsonb)
    into v_items
    from pg_catalog.jsonb_array_elements(
           case when pg_catalog.jsonb_typeof(v -> 'items') = 'array' then v -> 'items' else '[]'::jsonb end
         ) with ordinality as t(e, ord)
   where pg_catalog.jsonb_typeof(t.e) = 'object' and t.ord <= 100;

  -- Money --------------------------------------------------------------
  v_total := public.order_link_num(v ->> 'total_amount');
  v_paid  := coalesce(public.order_link_num(v ->> 'amount_paid'), 0);
  if v_total is not null then
    v_balance := case when v_pay_status = 'refunded' then 0 else greatest(v_total - v_paid, 0) end;
  end if;

  -- Timeline -----------------------------------------------------------
  -- Times come from the order's activity log when it exists (status and
  -- payment changes only: never notes, messages or who made the change).
  v_updated := v_created;
  begin
    select min(e.created_at) filter (where e.kind = 'status' and e.to_value in ('contacted', 'quoted', 'fulfilled')),
           min(e.created_at) filter (where e.kind = 'status' and e.to_value in ('quoted', 'fulfilled')),
           min(e.created_at) filter (where e.kind = 'payment' and e.to_value in ('deposit_paid', 'paid')),
           min(e.created_at) filter (where e.kind = 'status' and e.to_value = 'fulfilled'),
           max(e.created_at) filter (where e.kind = 'status' and e.to_value = 'cancelled'),
           max(e.created_at) filter (where e.kind in ('status', 'payment', 'amount_paid'))
      into t_contacted, t_quoted, t_confirmed, t_fulfilled, t_cancelled, v_updated
      from public.order_events e
     where e.order_id = v_id;
    v_updated := greatest(coalesce(v_updated, v_created), v_created);
  exception when others then
    v_updated := v_created;
  end;
  begin
    t_quoted    := coalesce(t_quoted, (v ->> 'quote_sent_at')::timestamptz);
    t_confirmed := coalesce(t_confirmed, (v ->> 'payment_received_at')::timestamptz);
  exception when others then
    null;
  end;

  d_fulfilled := v_status = 'fulfilled';
  d_confirmed := v_pay_status in ('deposit_paid', 'paid') or d_fulfilled;
  d_quoted    := v_status in ('quoted', 'fulfilled') or d_confirmed;
  d_contacted := v_status = 'contacted' or d_quoted;

  if v_status = 'cancelled' then
    v_timeline := pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'placed', 'done', true, 'current', false, 'at', v_created),
      pg_catalog.jsonb_build_object('key', 'cancelled', 'done', true, 'current', true, 'at', coalesce(t_cancelled, v_updated)));
    v_stage := 'cancelled';
    v_label := 'Cancelled';
  else
    v_stage := case when d_fulfilled then 'fulfilled'
                    when d_confirmed then 'confirmed'
                    when d_quoted then 'quoted'
                    when d_contacted then 'contacted'
                    else 'placed' end;
    v_label := case v_stage
                 when 'fulfilled' then 'Complete'
                 when 'confirmed' then case when v_pay_status = 'paid' then 'Confirmed and paid' else 'Confirmed' end
                 when 'quoted' then case when v_kind = 'custom' then 'Quote ready' else 'Order reviewed' end
                 when 'contacted' then 'We are in touch'
                 else 'Received' end;
    v_timeline := pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'placed',    'done', true,        'current', v_stage = 'placed',    'at', v_created),
      pg_catalog.jsonb_build_object('key', 'contacted', 'done', d_contacted, 'current', v_stage = 'contacted', 'at', case when d_contacted then t_contacted end),
      pg_catalog.jsonb_build_object('key', 'quoted',    'done', d_quoted,    'current', v_stage = 'quoted',    'at', case when d_quoted then t_quoted end),
      pg_catalog.jsonb_build_object('key', 'confirmed', 'done', d_confirmed, 'current', v_stage = 'confirmed', 'at', case when d_confirmed then t_confirmed end),
      pg_catalog.jsonb_build_object('key', 'fulfilled', 'done', d_fulfilled, 'current', v_stage = 'fulfilled', 'at', case when d_fulfilled then t_fulfilled end));
  end if;

  -- Public site settings: tax label, and (only while money is owed) how to pay.
  begin
    select coalesce(pg_catalog.jsonb_object_agg(s.key, s.value), '{}'::jsonb)
      into v_settings
      from public.site_settings s
     where s.key in ('payment_etransfer_email', 'payment_instructions', 'tax_label');
  exception when others then
    v_settings := '{}'::jsonb;
  end;

  if v_balance is not null and v_balance > 0 and v_status <> 'cancelled' then
    v_payment := pg_catalog.jsonb_build_object(
      'etransfer_email', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v_settings ->> 'payment_etransfer_email', '')), 200), ''),
      'instructions', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v_settings ->> 'payment_instructions', '')), 2000), ''),
      'reference', nullif(coalesce(nullif(v_pay_ref, ''), v_ref), ''));
    if v_payment ->> 'etransfer_email' is null and v_payment ->> 'instructions' is null then
      v_payment := null;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'reference', nullif(coalesce(nullif(v_pay_ref, ''), v_ref), ''),
    'alt_reference', case when v_pay_ref <> '' and v_ref <> '' and v_pay_ref <> v_ref then v_ref end,
    'first_name', nullif(pg_catalog.left(pg_catalog.split_part(pg_catalog.btrim(coalesce(v ->> 'name', '')), ' ', 1), 60), ''),
    'kind', v_kind,
    'status', v_status,
    'status_label', v_label,
    'stage', v_stage,
    'event', pg_catalog.jsonb_build_object(
      'on', nullif(pg_catalog.left(coalesce(v ->> 'event_on', ''), 10), ''),
      'time', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v ->> 'event_time', '')), 100), ''),
      'text', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v ->> 'event_date', '')), 40), ''),
      'fulfillment', case when v ->> 'fulfillment' = 'pickup' then 'pickup' else 'delivery' end,
      'area', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v ->> 'delivery_area', '')), 100), '')),
    'items', v_items,
    'money', pg_catalog.jsonb_build_object(
      'subtotal', public.order_link_num(v ->> 'subtotal'),
      'delivery_fee', public.order_link_num(v ->> 'delivery_fee'),
      'tax_amount', public.order_link_num(v ->> 'tax_amount'),
      'tax_label', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v_settings ->> 'tax_label', '')), 40), ''),
      'total', v_total,
      'deposit', public.order_link_num(v ->> 'deposit_amount'),
      'paid', v_paid,
      'balance', v_balance),
    'payment_status', v_pay_status,
    'payment', v_payment,
    'colour_notes', nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v ->> 'colour_notes', v ->> 'color_notes', '')), 1000), ''),
    'created_at', v_created,
    'updated_at', v_updated,
    'timeline', v_timeline);
exception when others then
  -- Never leak an error (or the reason for one) to the public.
  return null;
end;
$$;

revoke all on function public.public_order_status(uuid) from public;
grant execute on function public.public_order_status(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
