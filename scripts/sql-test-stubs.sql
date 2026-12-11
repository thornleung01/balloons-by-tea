-- ==========================================================================
-- sql-test-stubs.sql: minimal stand-ins for what Supabase provides, so the
-- project's SQL can be installed in a plain Postgres (PGlite) by
-- scripts/test-sql.js. TEST ONLY: never run this on a real Supabase project.
--
-- Stubbed: roles anon/authenticated/service_role, schemas auth / storage /
-- vault / net, supabase_realtime publication, Supabase's default privileges
-- on the public schema. NOT real: pg_net (net.http_post only logs the call
-- to net._calls), Vault (plain table, no encryption), Realtime (a bare
-- publication), MFA (auth.mfa_factors is a plain table you insert into),
-- Storage (tables only; no storage API, no foldername helpers beyond a stub).
-- ==========================================================================

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
-- The role the SQL editor / migrations run as. PGlite's own user is a
-- superuser, which is a superset of Supabase's "postgres" role.

create schema auth;
create schema storage;
create schema vault;
create schema net;
grant usage on schema public, auth, storage to anon, authenticated, service_role;

-- ---- auth -----------------------------------------------------------------
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email varchar(255),
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);
create type auth.factor_status as enum ('unverified', 'verified');
create table auth.mfa_factors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  status auth.factor_status not null default 'unverified'
);
-- Claims come from the request.jwt.claims setting, exactly like PostgREST.
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid
$$;
create function auth.email() returns text language sql stable as $$
  select nullif(auth.jwt() ->> 'email', '')
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(nullif(auth.jwt() ->> 'role', ''), 'anon')
$$;

-- ---- storage ----------------------------------------------------------------
create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now()
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz default now()
);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select string_to_array(name, '/')
$$;
grant select, insert, update, delete on storage.buckets, storage.objects to anon, authenticated, service_role;

-- ---- vault (plain, unencrypted) -----------------------------------------------
create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text unique,
  description text not null default '',
  secret text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create view vault.decrypted_secrets as
  select id, name, description, secret, secret as decrypted_secret, created_at, updated_at
  from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null,
                                    new_description text default '', new_key_id uuid default null)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into vault.secrets (name, description, secret)
  values (new_name, coalesce(new_description, ''), new_secret) returning id into v_id;
  return v_id;
end $$;
create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null,
                                    new_description text default null, new_key_id uuid default null)
returns void language plpgsql as $$
begin
  update vault.secrets set
    secret = coalesce(new_secret, secret), name = coalesce(new_name, name),
    description = coalesce(new_description, description), updated_at = now()
  where id = secret_id;
end $$;

-- ---- net (pg_net) -----------------------------------------------------------
-- Calls are only recorded; nothing is sent. test-sql.js drops the project's
-- `create extension if not exists pg_net;` line (PGlite has no pg_net).
create table net._calls (id bigserial primary key, url text, body jsonb, headers jsonb, at timestamptz default now());
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
                              headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000)
returns bigint language plpgsql as $$
declare v_id bigint;
begin
  insert into net._calls (url, body, headers) values (url, body, headers) returning id into v_id;
  return v_id;
end $$;

-- ---- realtime ---------------------------------------------------------------
create publication supabase_realtime;

-- ---- Supabase default privileges on public ------------------------------------
-- Supabase gives anon/authenticated/service_role ALL on everything created in
-- public by default; the project's own revoke/grant statements then narrow it.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
