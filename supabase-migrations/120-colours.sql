-- ==========================================================================
-- 120-colours.sql: Balloon colours as structured data
-- ==========================================================================
-- The owner defines a colour palette once (Settings -> Colours, stored in
-- the existing site_settings table under the key `balloon_palette`, so it
-- needs no SQL), chooses which colours each product allows, and customers
-- pick colours on the product page. The picks travel with the order.
-- Run it in the Supabase SQL editor AFTER supabase-setup.sql (it needs the
-- products and orders tables and is_admin()). 10-orders-v2.sql and
-- 40-products.sql are NOT required first, but the colour picks are stored
-- inside orders.items, which 10-orders-v2.sql adds; without it the picks
-- still go to the order's free-text summary.
--
-- Safe to re-run: every column is `add column if not exists`, every
-- constraint is drop-then-add (`not valid`: enforced on every new write,
-- never re-checked on old rows), the function is `create or replace` and
-- the trigger is drop-then-create. Purely additive: nothing is renamed or
-- removed, every new column is optional or has a default, so the public
-- site and the admin keep working whether or not this has been run.
--
-- Until this has been run:
--   - the admin product form can't save the colour fields (it tells the
--     owner, and the rest of the product still saves);
--   - checkout sends the customer's colour note inside the order's summary
--     instead of orders.colour_notes, and the picked colours are still in
--     orders.items and in the summary text, so nothing is lost.
--
-- products columns (all optional):
--   colors               allowed colours for this product:
--                        [{"name":"Blush","hex":"#f4c2c2"}, ...]. Names refer
--                        to the palette (site_settings.balloon_palette); the
--                        hex is kept too, so the product still renders if a
--                        colour is later removed from the palette.
--   colors_required      true = the customer must choose colours before the
--                        product can go in the cart
--   max_colors           null = no cap; e.g. 4 for a garland that uses up
--                        to four colours
--   allow_custom_colors  true = the customer may describe colours in a note
--
-- orders column:
--   colour_notes         the customer's overall colour note from checkout
--                        (max 500 characters). Per-item colours are inside
--                        orders.items[].colors / .colour_note.

-- 1. products ---------------------------------------------------------------

alter table public.products add column if not exists colors jsonb not null default '[]'::jsonb;
alter table public.products add column if not exists colors_required boolean not null default false;
alter table public.products add column if not exists max_colors int;
alter table public.products add column if not exists allow_custom_colors boolean not null default false;

alter table public.products drop constraint if exists products_colors_check;
alter table public.products add constraint products_colors_check
  check (jsonb_typeof(colors) = 'array') not valid;
alter table public.products drop constraint if exists products_max_colors_check;
alter table public.products add constraint products_max_colors_check
  check (max_colors is null or (max_colors >= 1 and max_colors <= 50)) not valid;

-- No change to the products policies: the public read policy and the admin
-- "manage" policy from supabase-setup.sql / 40-products.sql already cover
-- every column of the table.

-- 2. orders -----------------------------------------------------------------

alter table public.orders add column if not exists colour_notes text not null default '';

alter table public.orders drop constraint if exists orders_colour_notes_check;
alter table public.orders add constraint orders_colour_notes_check
  check (char_length(colour_notes) <= 500) not valid;

-- 3. Insert guard -------------------------------------------------------------
-- Anyone can insert an order (the public checkout runs as anon) and the
-- insert policy can't restrict columns, so for everyone except the admin:
--   - colour_notes is trimmed to 500 characters (an over-long note is cut
--     rather than rejecting the whole order);
--   - items must still be a JSON array (anything else becomes '[]'); the
--     size and length limits stay in orders_v2_insert_guard().
-- A separate trigger, so the existing order triggers are not touched. It is
-- BEFORE INSERT triggers fire alphabetically, so orders_checkout_rules_guard
-- runs before this one: it must not assume items is already an array.
create or replace function public.orders_colours_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_admin(), false) then
    new.colour_notes := pg_catalog.left(coalesce(new.colour_notes, ''), 500);
    -- Looked up through to_jsonb(new) so this still works (and never breaks
    -- an order) on a database where 10-orders-v2.sql has not added `items`.
    if (pg_catalog.to_jsonb(new) ? 'items')
       and coalesce(pg_catalog.jsonb_typeof(pg_catalog.to_jsonb(new) -> 'items'), 'null') <> 'array' then
      new := pg_catalog.jsonb_populate_record(new, '{"items":[]}'::jsonb);
    end if;
  else
    new.colour_notes := coalesce(new.colour_notes, '');
  end if;
  return new;
end;
$$;

revoke all on function public.orders_colours_guard() from public;

drop trigger if exists orders_colours_guard on public.orders;
create trigger orders_colours_guard
  before insert on public.orders
  for each row
  execute function public.orders_colours_guard();
