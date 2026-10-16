-- ==========================================================================
-- 110-reviews.sql - real customer reviews (admin Reviews tab + public site)
-- ==========================================================================
-- Adds one table:
--   reviews   Reviews the owner has actually received (typed in, or copied
--             from Google / Instagram / RedNote). Nothing is pre-filled:
--             the table starts empty and a review only appears on the
--             public site once the owner publishes it.
--
-- Access:
--   public (anon + signed-in)  read published reviews only
--   staff                      read all reviews (drafts included)
--   owner (public.is_admin())  read and write everything
--
-- New settings (review_google_url, reviews_show_section) live in the existing
-- site_settings table as ordinary key/value rows, so they need no schema
-- change. They are not seeded.
--
-- Safe to re-run: if-not-exists / drop-then-create throughout, nothing is
-- dropped or altered on existing tables. Run it after supabase-setup.sql and
-- 30-safety.sql (it needs public.is_admin() / public.is_staff_or_admin(), and
-- attaches the activity log trigger when 30-safety.sql has been run).
--
-- Until this has been run: the admin Reviews tab says reviews aren't set up
-- yet, and the public site hides its reviews section entirely. Nothing else
-- changes.

-- --------------------------------------------------------------------------
-- reviews
-- --------------------------------------------------------------------------
create table if not exists public.reviews (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  author_name text not null,
  author_detail text,
  rating integer,
  body text not null,
  source text not null default 'manual',
  source_url text,
  event_type text,
  photo_url text,
  published boolean not null default false,
  featured boolean not null default false,
  sort_order integer not null default 0,
  reviewed_on date
);

alter table public.reviews enable row level security;

-- `not valid` so a re-run never fails on rows entered some other way; new
-- and changed rows are always checked.
alter table public.reviews drop constraint if exists reviews_author_name_check;
alter table public.reviews add constraint reviews_author_name_check check (trim(author_name) <> '' and char_length(author_name) <= 120) not valid;
alter table public.reviews drop constraint if exists reviews_author_detail_check;
alter table public.reviews add constraint reviews_author_detail_check check (author_detail is null or char_length(author_detail) <= 160) not valid;
alter table public.reviews drop constraint if exists reviews_rating_check;
alter table public.reviews add constraint reviews_rating_check check (rating is null or (rating between 1 and 5)) not valid;
alter table public.reviews drop constraint if exists reviews_body_check;
alter table public.reviews add constraint reviews_body_check check (trim(body) <> '' and char_length(body) <= 1500) not valid;
alter table public.reviews drop constraint if exists reviews_source_check;
alter table public.reviews add constraint reviews_source_check check (source in ('manual', 'google', 'instagram', 'rednote', 'other')) not valid;
alter table public.reviews drop constraint if exists reviews_source_url_check;
alter table public.reviews add constraint reviews_source_url_check check (source_url is null or (char_length(source_url) <= 500 and source_url ~* '^https?://')) not valid;
alter table public.reviews drop constraint if exists reviews_event_type_check;
alter table public.reviews add constraint reviews_event_type_check check (event_type is null or char_length(event_type) <= 80) not valid;
alter table public.reviews drop constraint if exists reviews_photo_url_check;
alter table public.reviews add constraint reviews_photo_url_check check (photo_url is null or char_length(photo_url) <= 500) not valid;

create index if not exists reviews_public_order_idx on public.reviews (published, featured desc, sort_order, created_at desc);

-- Public: published reviews only (drafts are never readable by visitors).
drop policy if exists "Public can read published reviews" on public.reviews;
create policy "Public can read published reviews"
  on public.reviews for select
  to anon, authenticated
  using (published = true);

-- Staff: read everything, change nothing.
drop policy if exists "Staff can read all reviews" on public.reviews;
create policy "Staff can read all reviews"
  on public.reviews for select
  to authenticated
  using (public.is_staff_or_admin());

-- Owner: full control.
drop policy if exists "Admin can manage reviews" on public.reviews;
create policy "Admin can manage reviews"
  on public.reviews for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- --------------------------------------------------------------------------
-- Activity log (Activity tab). Only when 30-safety.sql has been run.
-- --------------------------------------------------------------------------
do $$
begin
  if pg_catalog.to_regprocedure('public.audit_log_capture()') is not null then
    drop trigger if exists audit_log_capture on public.reviews;
    create trigger audit_log_capture
      after insert or update or delete on public.reviews
      for each row execute function public.audit_log_capture('id');
  else
    raise notice '110-reviews: public.audit_log_capture() not found (run 30-safety.sql first); activity logging skipped for reviews';
  end if;
end
$$;
