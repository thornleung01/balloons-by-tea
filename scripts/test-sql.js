#!/usr/bin/env node
/* End-to-end test of the whole database schema in a throwaway in-memory
 * Postgres (PGlite). No live database is ever contacted.
 *
 *   npm i --no-save @electric-sql/pglite      (anywhere, e.g. a scratch dir)
 *   PGLITE_PATH=/path/to/node_modules/@electric-sql/pglite node scripts/test-sql.js
 *
 * PGlite is resolved from the PGLITE_PATH env var (the package directory, or
 * its dist/index.js, or a node_modules directory) or from a normal
 * require('@electric-sql/pglite'). Exits non-zero when anything fails.
 *
 * What it does (see docs/DATABASE.md, "Testing the SQL"):
 *   1. install matrix: fresh supabase-all.sql, all.sql twice, setup + each
 *      migration in numeric order (twice), original setup re-run after all.sql
 *      (guards must hold), schema comparison all.sql vs step-by-step;
 *   2. orders trigger order + a realistic anon checkout with every field;
 *   3. security smoke tests across features (anon, staff, owner);
 *   4. old data migrated forward (data safety).
 * Supabase pieces are stubbed by scripts/sql-test-stubs.sql (pg_net, Vault,
 * Realtime, MFA are NOT real there; see that file).
 * No dependencies besides PGlite. */
"use strict";
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const STUBS = fs.readFileSync(path.join(__dirname, "sql-test-stubs.sql"), "utf8").replace(/\r\n?/g, "\n");

// ---------------------------------------------------------------- PGlite --
function loadPglite() {
  const tries = [];
  const p = process.env.PGLITE_PATH;
  if (p) {
    const cands = [p, path.join(p, "dist", "index.js"), path.join(p, "@electric-sql", "pglite"),
      path.join(p, "node_modules", "@electric-sql", "pglite")];
    for (const c of cands) {
      try { return require(c); } catch (e) { tries.push(c + ": " + e.message.split("\n")[0]); }
    }
  }
  try { return require("@electric-sql/pglite"); } catch (e) { tries.push("require('@electric-sql/pglite'): " + e.message.split("\n")[0]); }
  console.error("PGlite is not installed, so the SQL tests cannot run.\n" +
    "Install it somewhere (it is NOT a project dependency):\n" +
    "  mkdir /tmp/pg && cd /tmp/pg && npm init -y && npm i --no-save @electric-sql/pglite\n" +
    "then run:  PGLITE_PATH=/tmp/pg/node_modules/@electric-sql/pglite node scripts/test-sql.js\n" +
    (tries.length ? "\nTried:\n  " + tries.join("\n  ") : ""));
  process.exit(2);
}
const { PGlite } = loadPglite();

// --------------------------------------------------------------- helpers --
// Line endings normalised (a Windows checkout has CRLF; the repository and build-sql.js use LF).
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n?/g, "\n");
const migrations = fs.readdirSync(path.join(root, "supabase-migrations"))
  .filter((f) => /^\d+-.+\.sql$/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  .map((f) => "supabase-migrations/" + f);

// PGlite has no pg_net; the stubs provide a `net` schema instead.
const prep = (sql) => sql.replace(/^\s*create extension if not exists pg_net\s*;/gim, "-- (pg_net: stubbed by the test harness)");

let failures = 0, passes = 0;
function ok(cond, msg, detail) {
  if (cond) { passes++; if (process.env.VERBOSE) console.log("  ok   " + msg); }
  else { failures++; console.log("  FAIL " + msg + (detail !== undefined ? "\n       " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : "")); }
}
const section = (t) => console.log("\n== " + t);

async function newDb() {
  const db = new PGlite();
  await db.exec(STUBS);
  return db;
}
async function install(db, rels, label) {
  for (const rel of rels) {
    try { await db.exec(prep(read(rel))); }
    catch (e) { ok(false, `${label}: ${rel} runs clean`, e.message); return false; }
  }
  ok(true, `${label}: ${rels.length} file(s) ran clean`);
  return true;
}

// Run `fn` as anon / authenticated / the SQL editor (superuser).
const UID = {
  owner: "00000000-0000-0000-0000-00000000000a",   // builtin owner email
  staff: "00000000-0000-0000-0000-00000000000b",
  owner2: "00000000-0000-0000-0000-00000000000c",  // admin_users role=owner
  stranger: "00000000-0000-0000-0000-00000000000d"
};
const EMAIL = {
  owner: "amandatea02@outlook.com", staff: "staff@example.com",
  owner2: "owner2@example.com", stranger: "stranger@example.com"
};
// opts: "aal2" (string) or { aal: "aal2", ip: "1.2.3.4" }. ip sets the
// x-forwarded-for header the way PostgREST does (used by the rate limits).
async function as(db, who, fn, opts) {
  const o = typeof opts === "string" ? { aal: opts } : (opts || {});
  await db.exec("reset role");
  await db.query("select set_config('request.headers', $1, false)", [o.ip ? JSON.stringify({ "x-forwarded-for": o.ip }) : ""]);
  if (who === "anon" || !who) {
    await db.query("select set_config('request.jwt.claims', '', false)");
    await db.exec("set role anon");
  } else if (who === "service") {
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "service_role" })]);
    await db.exec("set role service_role");
  } else {
    await db.query("select set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ sub: UID[who], email: EMAIL[who], aal: o.aal || "aal1", role: "authenticated" })]);
    await db.exec("set role authenticated");
  }
  try { return await fn(); }
  finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claims', '', false)");
    await db.query("select set_config('request.headers', '', false)");
  }
}
// query that never throws: { rows } or { error, code }
async function q(db, sql, params) {
  try { return { rows: (await db.query(sql, params)).rows }; }
  catch (e) { return { error: e.message, code: e.code }; }
}
// as + q: do the statement in one transaction-less call
const aq = (db, who, sql, params, opts) => as(db, who, () => q(db, sql, params), opts);
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];

// ---------------------------------------------------- schema fingerprint --
// A pg_dump-style, order-independent description of everything the SQL
// creates: columns, constraints (incl. validated flag), indexes, policies,
// functions (full definition, owner-independent), triggers, RLS flags, grants,
// publication membership, storage buckets.
async function fingerprint(db) {
  const out = {};
  const add = async (name, sql) => { out[name] = (await db.query(sql)).rows.map((r) => Object.values(r).join(" | ")).sort(); };
  await add("columns", `select c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
      coalesce(pg_get_expr(d.adbin, d.adrelid), ''), a.attidentity::text, a.attgenerated::text
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = 'public' and c.relkind in ('r','v','m','p') and a.attnum > 0 and not a.attisdropped`);
  await add("relations", `select c.relname, c.relkind::text, c.relrowsecurity, c.relforcerowsecurity
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','p','S')`);
  await add("constraints", `select c.conrelid::regclass::text, c.conname, c.contype::text, pg_get_constraintdef(c.oid), c.convalidated
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public'`);
  await add("indexes", `select tablename, indexname, indexdef from pg_indexes where schemaname = 'public'`);
  await add("policies", `select schemaname, tablename, policyname, permissive, roles::text, cmd, coalesce(qual,''), coalesce(with_check,'')
    from pg_policies where schemaname in ('public','storage')`);
  await add("functions", `select p.oid::regprocedure::text, p.prosecdef, p.provolatile::text, coalesce(p.proconfig::text,''),
      coalesce(p.proacl::text,''), pg_get_functiondef(p.oid)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`);
  await add("triggers", `select c.relname, t.tgname, pg_get_triggerdef(t.oid), t.tgenabled::text
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal and n.nspname = 'public'`);
  await add("table_grants", `select table_name, grantee, privilege_type from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon','authenticated','service_role')`);
  await add("column_grants", `select table_name, column_name, grantee, privilege_type from information_schema.column_privileges
    where table_schema = 'public' and grantee in ('anon','authenticated') and privilege_type in ('INSERT','UPDATE')`);
  await add("publication", `select pubname, schemaname, tablename from pg_publication_tables`);
  await add("buckets", `select id, name, public, coalesce(file_size_limit::text,''), coalesce(allowed_mime_types::text,'') from storage.buckets`);
  return out;
}
function diffPrints(a, b) {
  const lines = [];
  for (const k of Object.keys(a)) {
    const sa = new Set(a[k]), sb = new Set(b[k] || []);
    for (const x of sa) if (!sb.has(x)) lines.push(`[${k}] only in A: ${x.slice(0, 300)}`);
    for (const x of sb) if (!sa.has(x)) lines.push(`[${k}] only in B: ${x.slice(0, 300)}`);
  }
  return lines;
}
async function seedDump(db) {
  // Seed / default rows that the SQL itself inserts (must match across install paths).
  const t = {};
  for (const [name, sql] of [
    ["admin_users", "select role, display_name from public.admin_users order by 1,2"],
    ["site_settings", "select key, value from public.site_settings order by 1"],
    ["delivery_areas", "select * from public.delivery_areas order by 1"]
  ]) { const r = await q(db, sql); t[name] = r.rows ? JSON.stringify(r.rows) : "n/a"; }
  return t;
}

// ================================================================ TESTS ===
async function installMatrix() {
  section("1. install matrix");
  const all = ["supabase-all.sql"];
  const setup = ["supabase-setup.sql"];

  // (a) + (b)
  const dbA = await newDb();
  await install(dbA, all, "(a) fresh supabase-all.sql");
  const fpA1 = await fingerprint(dbA), seedA1 = await seedDump(dbA);
  await install(dbA, all, "(b) supabase-all.sql second run");
  const fpA2 = await fingerprint(dbA), seedA2 = await seedDump(dbA);
  const dBA = diffPrints(fpA1, fpA2);
  ok(dBA.length === 0, "(b) second run of supabase-all.sql changes nothing in the schema", dBA.slice(0, 8));
  ok(JSON.stringify(seedA1) === JSON.stringify(seedA2), "(b) second run changes no seed rows", [seedA1, seedA2]);

  // (c)
  const dbC = await newDb();
  await install(dbC, [...setup, ...migrations], "(c) setup + migrations in numeric order");
  const fpC1 = await fingerprint(dbC);
  await install(dbC, [...setup, ...migrations], "(c) setup + migrations again");
  const fpC2 = await fingerprint(dbC);
  const dC = diffPrints(fpC1, fpC2);
  ok(dC.length === 0, "(c) second pass of the step-by-step install changes nothing", dC.slice(0, 8));
  // (c') per-file idempotence: each migration run twice in a row right away
  const dbC2 = await newDb();
  let okTwice = await install(dbC2, setup, "(c') setup");
  for (const m of migrations) {
    okTwice = (await install(dbC2, [m], "(c') " + m + " first")) && okTwice;
    okTwice = (await install(dbC2, [m], "(c') " + m + " immediately again")) && okTwice;
  }

  // (e) compare (a) vs (c)
  const dAC = diffPrints(fpA1, fpC1);
  ok(dAC.length === 0, "(e) schema from supabase-all.sql is identical to setup + migrations", dAC.slice(0, 12));
  const seedC = await seedDump(dbC);
  ok(JSON.stringify(seedA1) === JSON.stringify(seedC), "(e) seed rows identical", [seedA1, seedC]);

  // (d) original setup re-run after all.sql: guards must hold
  const before = await fingerprint(dbA);
  await install(dbA, setup, "(d) original supabase-setup.sql re-run on top of all.sql");
  await guardChecks(dbA, "(d) after re-running supabase-setup.sql");
  const afterFp = await fingerprint(dbA);
  const dD = diffPrints(before, afterFp);
  ok(dD.length === 0, "(d) re-running supabase-setup.sql changes nothing (full fingerprint)", dD.slice(0, 12));
  return dbA;
}

async function guardChecks(db, label) {
  const f = await one(db, `select pg_get_functiondef('public.is_admin()'::regprocedure) d, to_regprocedure('public.admin_role()') r`);
  ok(/admin_role|admin_mfa_satisfied/.test(f.d), `${label}: is_admin() is still the team-role version`, f.d.slice(0, 200));
  ok(f.r !== null, `${label}: admin_role() still exists`);
  const pol = await q(db, `select qual from pg_policies where schemaname='public' and tablename='products' and cmd='SELECT' and roles::text like '%anon%' or (schemaname='public' and tablename='products' and cmd='SELECT')`);
  ok(pol.rows && pol.rows.some((r) => /deleted_at/.test(r.qual || "")), `${label}: a products SELECT policy still hides deleted_at rows`, pol.rows);
  ok(pol.rows && !pol.rows.some((r) => r.qual === "true"), `${label}: no products SELECT policy is "using (true)"`, pol.rows);
  const chk = await q(db, `select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.orders'::regclass and contype='c' and pg_get_constraintdef(oid) ilike '%status%'`);
  ok(chk.rows && chk.rows.some((r) => /quoted/.test(r.d)), `${label}: orders status check still allows 'quoted'`, chk.rows);
}


// ----------------------------------------------------------- shared setup --
// A database with everything installed plus the four test people.
async function freshAll() {
  const db = await newDb();
  const okInstall = await install(db, ["supabase-all.sql"], "supabase-all.sql");
  if (!okInstall) throw new Error("supabase-all.sql did not install; cannot continue");
  for (const who of Object.keys(UID)) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [UID[who], EMAIL[who]]);
  }
  // staff and a second owner through the real owner-only function
  const r1 = await aq(db, "owner", "select public.admin_set_team_role('staff@example.com', 'staff', 'Sam')");
  ok(!r1.error, "owner can add staff via admin_set_team_role", r1.error);
  const r2 = await aq(db, "owner", "select public.admin_set_team_role('owner2@example.com', 'owner', 'Olive')");
  ok(!r2.error, "owner can add a second owner", r2.error);
  return db;
}

const ITEMS = JSON.stringify([
  { product_id: "sb-1", name: "Pastel Arch", qty: 1, unit_price: 100, line_total: 100,
    colors: [{ name: "Blush", hex: "#f4c2c2" }, { name: "Sage", hex: "#b2ac88" }], colour_note: "more blush please" }
]);

// ---------------------------------------------------- 2. orders triggers --
async function ordersTriggers() {
  section("2. orders triggers: firing order and a realistic checkout");
  const db = await freshAll();

  const trg = (await db.query(`select t.tgname, (t.tgtype & 2) > 0 as before, (t.tgtype & 4) > 0 as ins,
      (t.tgtype & 16) > 0 as upd, (t.tgtype & 8) > 0 as del
    from pg_trigger t where t.tgrelid = 'public.orders'::regclass and not t.tgisinternal order by t.tgname`)).rows;
  const names = (f) => trg.filter(f).map((r) => r.tgname);
  const bi = names((r) => r.before && r.ins), bu = names((r) => r.before && r.upd);
  const ai = names((r) => !r.before && r.ins), au = names((r) => !r.before && r.upd), ad = names((r) => !r.before && r.del);
  console.log("  BEFORE INSERT order: " + bi.join(" > "));
  console.log("  BEFORE UPDATE order: " + bu.join(" > "));
  console.log("  AFTER  INSERT      : " + ai.join(", "));
  console.log("  AFTER  UPDATE      : " + au.join(", "));
  console.log("  AFTER  DELETE      : " + ad.join(", "));
  const before = (a, b) => bi.indexOf(a) >= 0 && bi.indexOf(b) >= 0 && bi.indexOf(a) < bi.indexOf(b);
  ok(JSON.stringify(bi) === JSON.stringify([
    "orders_check_attachments", "orders_checkout_rules_guard", "orders_colours_guard", "orders_link_guard",
    "orders_reset_admin_fields", "orders_set_payment_reference", "orders_spam_guard", "orders_v2_insert_guard"]),
    "BEFORE INSERT trigger set and order is the reviewed one (update this test when you add one)", bi);
  // dependencies the SQL comments rely on
  ok(before("orders_checkout_rules_guard", "orders_v2_insert_guard"), "checkout_rules_guard runs before v2_insert_guard (it does its own event_on lookup because of this)");
  ok(before("orders_reset_admin_fields", "orders_set_payment_reference"), "reset_admin_fields runs before set_payment_reference (nothing after the generator may null the reference)");
  ok(before("orders_set_payment_reference", "orders_spam_guard") && before("orders_set_payment_reference", "orders_v2_insert_guard"),
    "set_payment_reference runs before the last two triggers, none of which touch payment_reference");
  ok(JSON.stringify(bu) === JSON.stringify(["orders_link_guard", "orders_track_quote_sent"]), "BEFORE UPDATE set and order", bu);
  ok(JSON.stringify(au) === JSON.stringify(["audit_log_capture", "orders_log_changes"]), "AFTER UPDATE set", au);
  // no BEFORE trigger other than set_payment_reference may write payment_reference / quote_sent_at
  const writers = (await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'orders\\_%' and p.prorettype = 'trigger'::regtype
      and p.prosrc ~ 'new\\.payment_reference\\s*:=' order by 1`)).rows.map((r) => r.proname);
  ok(JSON.stringify(writers) === JSON.stringify(["orders_set_payment_reference"]), "only orders_set_payment_reference assigns new.payment_reference", writers);

  // site rules for the checkout
  await db.exec(`
    insert into public.site_settings (key, value) values ('min_notice_days_default', '3')
      on conflict (key) do update set value = excluded.value;
    insert into public.delivery_areas (fsa, label, fee) values ('M5V', 'Downtown', 15) on conflict (fsa) do nothing;
    insert into public.products (collection, name, price, min_notice_days) values ('birthday', 'Pastel Arch', 100, 7);
  `);
  const prodId = (await one(db, "select id from public.products where name = 'Pastel Arch'")).id;
  const items = ITEMS.replace("sb-1", "sb-" + prodId);
  const tok = "11111111-2222-4333-8444-555555555555";
  const long600 = "x".repeat(600);

  const fullInsert = `insert into public.orders
    (kind, name, phone, email, address, event_date, event_on, notes, summary, total, items, colour_notes,
     subtotal, delivery_fee, tax_amount, total_amount, delivery_area, public_token, attachments,
     status, payment_status, amount_paid, deposit_amount, payment_reference, payment_method, payment_received_at,
     quote_sent_at, public_token_revoked, admin_notes)
    values ('checkout', 'Ann Lee', '647-555-0123', 'ann@example.com', '1 Main St, Toronto M5V 1A1',
      (current_date + 30)::text, current_date + 30, 'Leave at door', 'Ref: AUR-ABC123' || chr(10) || '1 x Pastel Arch', '$130.00',
      $1::jsonb, $2, 100, 15, 15.6, 130.6, 'M5V', $3::uuid, '{}'::text[],
      'fulfilled', 'paid', 999, 500, 'FAKE', 'cash', now(), now(), true, 'x')`;
  let r = await aq(db, "anon", fullInsert, [items, long600, tok]);
  ok(!r.error, "anon checkout with ALL new fields (and forged admin fields) is accepted", r.error);
  const o = await one(db, "select * from public.orders where public_token = $1", [tok]);
  ok(!!o, "the order was stored");
  if (o) {
    ok(o.name === "Ann Lee" && o.phone === "647-555-0123" && o.email === "ann@example.com" && /Main St/.test(o.address), "customer fields kept");
    ok(o.kind === "checkout" && o.notes === "Leave at door" && o.total === "$130.00", "kind / notes / text total kept");
    ok(/^BT-[A-Z2-9]{5,6}$/.test(o.payment_reference || "") && o.payment_reference !== "FAKE", "payment_reference generated by the database, not 'FAKE'", o.payment_reference);
    ok(o.status === "new", "forged status reset to 'new'", o.status);
    ok(o.payment_status === "unpaid" && Number(o.amount_paid) === 0 && o.deposit_amount === null, "forged payment_status / amount_paid / deposit reset", [o.payment_status, o.amount_paid, o.deposit_amount]);
    ok(o.payment_method === null && o.payment_received_at === null && o.quote_sent_at === null, "forged payment_method / payment_received_at / quote_sent_at reset");
    ok(o.public_token_revoked === false, "forged public_token_revoked reset to false");
    ok(o.admin_notes === "", "forged admin_notes cleared");
    ok(o.public_token === tok, "public_token kept", o.public_token);
    ok(Number(o.subtotal) === 100 && Number(o.delivery_fee) === 15 && Number(o.tax_amount) === 15.6 && Number(o.total_amount) === 130.6 && o.delivery_area === "M5V",
      "legitimate subtotal / delivery_fee / tax / total / delivery_area kept", [o.subtotal, o.delivery_fee, o.tax_amount, o.total_amount, o.delivery_area]);
    ok(o.colour_notes.length === 500, "colour_notes capped at 500", o.colour_notes.length);
    ok(Array.isArray(o.items) && o.items[0].colors && o.items[0].colors.length === 2 && o.items[0].colour_note === "more blush please", "items jsonb with colours kept");
    ok(o.attachments.length === 0 && String(o.event_on).length > 0, "attachments [] and event_on kept");
  }
  ok((await one(db, "select count(*)::int n from net._calls")).n === 0, "no notification was sent (nothing configured in Vault)");

  // money columns: negative / absurd values reset, not rejected
  r = await aq(db, "anon", `insert into public.orders (kind, name, items, subtotal, delivery_fee, tax_amount, total_amount, delivery_area)
    values ('checkout', 'Neg', '[]'::jsonb, -10, -5, -1, -99, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')`);
  ok(!r.error, "anon order with negative money values is accepted (values reset, not an error)", r.error);
  const neg = await one(db, "select * from public.orders where name = 'Neg'");
  ok(neg && neg.subtotal === null && Number(neg.delivery_fee) === 0 && Number(neg.tax_amount) === 0 && neg.total_amount === null && neg.delivery_area.length === 20,
    "negative subtotal/total -> null, negative fee/tax -> 0, delivery_area cut to 20", neg);
  // notice rules
  r = await aq(db, "anon", `insert into public.orders (kind, name, event_on, items) values ('checkout', 'Soon', current_date + 1, '[]'::jsonb)`);
  ok(r.error && /order_notice_required/.test(r.error), "event too soon for min_notice_days_default (3) raises order_notice_required", r.error);
  r = await aq(db, "anon", `insert into public.orders (kind, name, event_on, items) values ('checkout', 'ProdNotice', current_date + 5, $1::jsonb)`, [items]);
  ok(r.error && /order_notice_required/.test(r.error), "a product with min_notice_days 7 needs 7 days (event in 5 days refused)", r.error);
  r = await aq(db, "anon", `insert into public.orders (kind, name, event_on, items) values ('checkout', 'ProdOk', current_date + 12, $1::jsonb)`, [items]);
  ok(!r.error, "event far enough away is accepted", r.error);
  r = await aq(db, "anon", `insert into public.orders (kind, name, event_date) values ('custom', 'TextSoon', to_char(current_date + 1, 'YYYY-MM-DD'))`);
  ok(r.error && /order_notice_required/.test(r.error), "old text event_date is checked for notice too", r.error);
  r = await aq(db, "anon", `insert into public.orders (kind, name, items) values ('checkout', 'NoDate', '[]'::jsonb)`);
  ok(!r.error, "order without an event date is never refused", r.error);

  // old-style payload (what a cached copy of the site sends)
  r = await aq(db, "anon", `insert into public.orders (kind, name, phone, email, address, event_date, notes, summary, total)
    values ('checkout', 'Old Style', '416-555-0000', 'old@example.com', '2 Side St', (current_date + 40)::text, '', 'Ref: AUR-OLD111', '$80.00')`);
  ok(!r.error, "anon old-style payload (no new fields) is accepted", r.error);
  const old = await one(db, "select * from public.orders where name = 'Old Style'");
  ok(old && /^BT-/.test(old.payment_reference) && old.status === "new" && Number(old.delivery_fee) === 0 && old.colour_notes === "" && old.public_token === null,
    "old-style order gets defaults + a payment reference + event_on", old && [old.payment_reference, old.status, old.event_on]);
  ok(old && old.event_on !== null, "event_on filled from the old text date");

  // custom kind
  r = await aq(db, "anon", `insert into public.orders (kind, name, phone, email, event_date, notes, summary, total, public_token, status, payment_reference)
    values ('custom', 'Custom Cathy', '905-555-0101', 'c@example.com', (current_date + 45)::text || ' 14:30', 'Service option: Pick-up', 'Custom order: arch', 'Budget: $300', gen_random_uuid(), 'quoted', 'BT-ZZZZZ')`);
  ok(!r.error, "anon custom order accepted", r.error);
  const cu = await one(db, "select * from public.orders where name = 'Custom Cathy'");
  ok(cu && cu.status === "new" && cu.payment_reference !== "BT-ZZZZZ" && cu.quote_sent_at === null && cu.public_token !== null,
    "custom order: forged status 'quoted' + reference reset, token kept", cu && [cu.status, cu.payment_reference, cu.quote_sent_at]);
  // payment_reference is unique and cannot be claimed by copying an existing one
  const existing = (await one(db, "select payment_reference r from public.orders where name = 'Old Style'")).r;
  r = await aq(db, "anon", `insert into public.orders (kind, name, payment_reference) values ('checkout', 'Dup', $1)`, [existing]);
  const dup = await one(db, "select payment_reference r from public.orders where name = 'Dup'");
  ok(!r.error && dup && dup.r !== existing && /^BT-/.test(dup.r), "an anon order cannot reuse another order's payment reference");
  // duplicate public_token is refused by the unique index (no overwrite of someone's link)
  r = await aq(db, "anon", `insert into public.orders (kind, name, public_token) values ('checkout', 'TokenDup', $1::uuid)`, [tok]);
  ok(r.error && /unique|duplicate/i.test(r.error), "re-using an existing public_token is refused (unique)", r.error);
  // all-zero uuid is not a token
  r = await aq(db, "anon", `insert into public.orders (kind, name, public_token) values ('checkout', 'ZeroTok', '00000000-0000-0000-0000-000000000000'::uuid)`);
  const zt = await one(db, "select public_token from public.orders where name = 'ZeroTok'");
  ok(!r.error && zt && zt.public_token === null, "all-zero uuid token is dropped", r.error);
  // attachments rules from the base setup still apply
  r = await aq(db, "anon", `insert into public.orders (kind, name, attachments) values ('checkout', 'Att', array['../../etc/passwd'])`);
  ok(r.error && /invalid_attachments/.test(r.error), "bad attachment path still refused", r.error);
  // items must be an array (colours guard) and not huge (v2 guard)
  r = await aq(db, "anon", `insert into public.orders (kind, name, items) values ('checkout', 'ItemsObj', '{"a":1}'::jsonb)`);
  const io = await one(db, "select items from public.orders where name = 'ItemsObj'");
  ok(!r.error && io && Array.isArray(io.items) && io.items.length === 0, "non-array items becomes []", r.error);
  r = await aq(db, "anon", `insert into public.orders (kind, name, items) values ('checkout', 'Big', (select jsonb_agg(jsonb_build_object('name','x','qty',1)) from generate_series(1,101)))`);
  ok(r.error && /order_field_too_long/.test(r.error), "more than 100 items refused", r.error);

  // ---- owner / staff updates ----
  const oid = o.id;
  let u = await aq(db, "owner", "update public.orders set status = 'quoted' where id = $1 returning quote_sent_at", [oid]);
  ok(!u.error && u.rows.length === 1 && u.rows[0].quote_sent_at !== null, "owner: status -> 'quoted' sets quote_sent_at", u.error);
  const ev1 = (await db.query("select kind, from_value, to_value, actor_email from public.order_events where order_id = $1 order by id", [oid])).rows;
  ok(ev1.some((e) => e.kind === "status" && e.to_value === "quoted" && e.actor_email === EMAIL.owner), "status change logged in order_events with the actor", ev1);
  const q1 = (await one(db, "select quote_sent_at from public.orders where id = $1", [oid])).quote_sent_at;
  await aq(db, "owner", "update public.orders set status = 'contacted' where id = $1", [oid]);
  ok(String((await one(db, "select quote_sent_at from public.orders where id = $1", [oid])).quote_sent_at) === String(q1), "moving off 'quoted' keeps quote_sent_at");
  u = await aq(db, "owner", "update public.orders set payment_status = 'deposit_paid', amount_paid = 50, payment_method = 'etransfer', payment_received_at = now() where id = $1", [oid]);
  ok(!u.error, "owner records a payment", u.error);
  const ev2 = (await db.query("select kind, to_value from public.order_events where order_id = $1 order by id", [oid])).rows;
  ok(ev2.some((e) => e.kind === "payment" && e.to_value === "deposit_paid") && ev2.some((e) => e.kind === "amount_paid" && Number(e.to_value) === 50),
    "payment edits logged in order_events (payment + amount_paid)", ev2);
  const pm = await one(db, "select payment_method, payment_received_at from public.orders where id = $1", [oid]);
  ok(pm.payment_method === "etransfer" && pm.payment_received_at !== null, "admin payment_method / payment_received_at are kept on update");
  const al = await one(db, "select count(*)::int n from public.audit_log where table_name = 'orders' and row_id = $1::text", [oid]);
  ok(al.n >= 3, "owner updates to orders appear in the activity log", al);

  u = await aq(db, "owner", "update public.orders set public_token_revoked = true where id = $1", [oid]);
  ok(!u.error, "owner can revoke a token", u.error);
  ok((await aq(db, "anon", "select public.public_order_status($1::uuid) s", [tok])).rows[0].s === null, "revoked token -> public_order_status null");
  await aq(db, "owner", "update public.orders set public_token_revoked = false where id = $1", [oid]);
  ok((await aq(db, "anon", "select public.public_order_status($1::uuid) s", [tok])).rows[0].s !== null, "un-revoked token works again");

  // owner may insert with an explicit valid reference (restore), duplicates are regenerated
  u = await aq(db, "owner", "insert into public.orders (kind, name, payment_reference, status, public_token_revoked, public_token) values ('checkout', 'Admin Made', 'BT-ADMIN', 'quoted', true, gen_random_uuid()) returning payment_reference, quote_sent_at, public_token_revoked");
  ok(!u.error && u.rows[0].payment_reference === "BT-ADMIN" && u.rows[0].quote_sent_at !== null && u.rows[0].public_token_revoked === true,
    "owner insert keeps a valid unused reference, stamps quote_sent_at for 'quoted', may set revoked", u.error || u.rows);

  // staff
  u = await aq(db, "staff", "update public.orders set status = 'contacted' where id = $1 returning id", [oid]);
  ok(!u.error && u.rows.length === 1, "staff can update status", u.error);
  u = await aq(db, "staff", "update public.orders set status = 'quoted' where id = $1 returning quote_sent_at", [oid]);
  ok(!u.error && u.rows.length === 1 && u.rows[0].quote_sent_at !== null, "staff: 'quoted' stamps quote_sent_at (trigger runs as definer)", u.error);
  u = await aq(db, "staff", "update public.orders set public_token_revoked = true where id = $1", [oid]);
  ok(u.error && /order_link_owner_only/.test(u.error), "staff cannot revoke a token", u.error);
  u = await aq(db, "staff", "update public.orders set public_token = gen_random_uuid() where id = $1", [oid]);
  ok(u.error && /order_link_owner_only/.test(u.error), "staff cannot replace an existing token", u.error);
  const noTok = (await one(db, "select id from public.orders where name = 'Old Style'")).id;
  u = await aq(db, "staff", "update public.orders set public_token = gen_random_uuid() where id = $1 returning public_token", [noTok]);
  ok(!u.error && u.rows.length === 1 && u.rows[0].public_token, "staff can create a missing token", u.error);
  u = await aq(db, "staff", "delete from public.orders where id = $1 returning id", [oid]);
  ok((u.rows && u.rows.length === 0) || u.error, "staff cannot delete an order", u);
  ok((await one(db, "select count(*)::int n from public.orders where id = $1", [oid])).n === 1, "order still exists after the staff delete attempt");
  u = await aq(db, "staff", "select count(*)::int n from public.order_events");
  ok(!u.error && u.rows[0].n === 0, "staff cannot read order_events (owner only)", u);
  u = await aq(db, "staff", "select count(*)::int n from public.audit_log");
  ok(!u.error && u.rows[0].n === 0, "staff cannot read audit_log", u);
  u = await aq(db, "staff", "select count(*)::int n from public.orders");
  ok(!u.error && u.rows[0].n > 0, "staff can read orders");

  // someone logged in who is not on the team
  u = await aq(db, "stranger", "select count(*)::int n from public.orders");
  ok(!u.error && u.rows[0].n === 0, "logged-in stranger sees no orders");
  u = await aq(db, "stranger", "update public.orders set status = 'fulfilled' returning id");
  ok(!u.error && u.rows.length === 0, "logged-in stranger cannot update orders");
  u = await aq(db, "stranger", "delete from public.orders returning id");
  ok(!u.error && u.rows.length === 0, "logged-in stranger cannot delete orders");

  // ---- photos + notification, together with the new fields ----
  const folder = "0f0f0f0f-1111-4222-8333-444444444444";
  u = await aq(db, "anon", "select public.start_order_upload($1::uuid)", [folder]);
  ok(!u.error, "anon start_order_upload(folder) works", u.error);
  u = await aq(db, "anon", "insert into storage.objects (bucket_id, name) values ('order-uploads', $1)", [`pending/${folder}/0.jpg`]);
  ok(!u.error, "anon may upload a photo into the folder it registered", u.error);
  u = await aq(db, "anon", "insert into storage.objects (bucket_id, name) values ('order-uploads', $1)", ["pending/ffffffff-1111-4222-8333-444444444444/0.jpg"]);
  ok(!!u.error, "anon may not upload into a folder it did not register");
  u = await aq(db, "anon", "select count(*)::int n from storage.objects where bucket_id = 'order-uploads'");
  ok(!u.error && u.rows[0].n === 0, "anon cannot list order photos");
  u = await aq(db, "owner", "select count(*)::int n from storage.objects where bucket_id = 'order-uploads'");
  ok(!u.error && u.rows[0].n === 1, "owner can see order photos");
  u = await aq(db, "staff", "select count(*)::int n from storage.objects where bucket_id = 'order-uploads'");
  ok(!u.error && u.rows[0].n === 1, "staff can see order photos (30-safety staff policy, like staff reading orders)");

  u = await aq(db, "owner", "select public.set_notify_config('https://abc.supabase.co/functions/v1/notify-new-order', 'a-long-enough-secret-123')");
  ok(!u.error && !/^error/.test(String(u.rows[0].set_notify_config)), "owner can configure notifications (Vault stubbed)", u.error || u.rows);
  u = await aq(db, "anon", `insert into public.orders (kind, name, phone, email, event_on, items, colour_notes, attachments, public_token, payment_reference, status)
    values ('checkout', 'With Photo', '1', 'p@example.com', current_date + 30, $1::jsonb, 'blush', array[$2], gen_random_uuid(), 'FAKE', 'fulfilled')`, [items, `pending/${folder}/0.jpg`]);
  ok(!u.error, "anon checkout with a photo + every new field is accepted", u.error);
  const calls = (await db.query("select url, body, headers from net._calls order by id")).rows;
  const wp = await one(db, "select * from public.orders where name = 'With Photo'");
  ok(calls.length === 1 && calls[0].headers["x-notify-secret"] === "a-long-enough-secret-123" && calls[0].body.table === "orders",
    "the new-order notification was queued once with the secret header", calls.length);
  ok(calls[0] && wp && calls[0].body.record.payment_reference === wp.payment_reference && /^BT-/.test(wp.payment_reference) && calls[0].body.record.status === "new",
    "the notification carries the DB-made payment reference and the sanitized status", calls[0] && calls[0].body.record.payment_reference);
  ok(wp && wp.attachments.length === 1 && wp.colour_notes === "blush", "photo path and colour note stored");

  // owner delete works, second owner works
  u = await aq(db, "owner2", "delete from public.orders where name = 'Dup' returning id");
  ok(!u.error && u.rows.length === 1, "second owner can delete an order", u.error);

  // 2-step login: verified factor + aal1 = not admin; aal2 = admin
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [UID.owner2]);
  u = await aq(db, "owner2", "select count(*)::int n from public.orders", [], "aal1");
  ok(!u.error && u.rows[0].n === 0, "owner with a verified 2-step factor but aal1 session sees no orders");
  u = await aq(db, "owner2", "select count(*)::int n from public.orders", [], "aal2");
  ok(!u.error && u.rows[0].n > 0, "same owner at aal2 sees orders");
  await db.query("delete from auth.mfa_factors");
  return db;
}

// ----------------------------------------------------- 3. security smoke --
const PUBLIC_STATUS_KEYS = ["alt_reference", "colour_notes", "created_at", "event", "first_name", "items", "kind", "money", "payment",
  "payment_status", "reference", "stage", "status", "status_label", "timeline", "updated_at"];
const ANON_FUNCTIONS = ["admin_role()", "fully_booked_dates(date,date)", "is_admin()", "is_staff_or_admin()", "order_upload_allowed(text)",
  "orders_parse_amount(text)", "orders_parse_event_date(text)", "public_order_status(uuid)", "start_order_upload(uuid)"];

async function securitySmoke() {
  section("3. security smoke across features");
  const db = await freshAll();
  const tok = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", tok2 = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  await db.exec(`
    insert into public.site_settings (key, value) values ('payment_etransfer_email', 'pay@example.com'),
      ('payment_instructions', 'Send an e-transfer'), ('tax_label', 'HST'), ('private_unlisted', 'x')
      on conflict (key) do update set value = excluded.value;
    insert into public.products (collection, name, price, deleted_at, available_from, available_until) values
      ('birthday', 'Visible', 10, null, null, null),
      ('birthday', 'Trashed', 10, now(), null, null),
      ('birthday', 'Scheduled', 10, null, now() + interval '5 days', null),
      ('birthday', 'Expired', 10, null, null, now() - interval '1 day');
    insert into public.delivery_areas (fsa, label, fee) values ('M5V', 'Downtown', 12);
    insert into public.reviews (author_name, body, published) values ('Pub Paula', 'Great', true), ('Draft Dan', 'Hidden', false);
    insert into public.customer_notes (customer_key, notes) values ('phone:6475550123', 'private VIP note');
    insert into public.content_history (kind, snapshot) values ('settings', '{"a":1}'::jsonb);
    insert into public.orders (kind, name, phone, email, address, summary, notes, items, status, admin_notes, attachments, public_token,
        total_amount, amount_paid, payment_status, subtotal, delivery_fee, tax_amount, delivery_area, colour_notes, event_on, event_time, fulfillment, quote_sent_at)
      values ('checkout', 'Ann Lee', '647-555-0123', 'ann.secret@example.com', '99 Secret Lane', 'Ref: AUR-QWE789' || chr(10) || '1 x Arch',
        'private notes', '[{"name":"Arch","qty":2,"unit_price":50,"line_total":100,"colors":[{"name":"Blush","hex":"#f4c2c2"},"Sage"],"colour_notes":"soft"}]'::jsonb,
        'quoted', 'ADMIN-ONLY-NOTE', array['pending/11111111-1111-1111-1111-111111111111/0.jpg'], '${tok}',
        100, 20, 'deposit_paid', 100, 0, 0, 'M5V', 'pastel please', current_date + 20, '2pm', 'delivery', now());
    insert into public.orders (kind, name, public_token, public_token_revoked) values ('checkout', 'Revoked Rita', '${tok2}', true);
  `);
  // (the inserts above ran as the SQL editor, which is not "the admin": admin-only fields were reset)
  await aq(db, "owner", "update public.orders set amount_paid = 20, payment_status = 'deposit_paid' where name = 'Ann Lee'");
  await aq(db, "owner", "update public.orders set public_token_revoked = true where name = 'Revoked Rita'");
  await aq(db, "owner", "update public.orders set status = 'contacted' where name = 'Ann Lee'");
  await aq(db, "owner", "update public.orders set status = 'quoted' where name = 'Ann Lee'");

  // anon cannot read private tables (row counts are zero or access is denied)
  for (const t of ["orders", "customer_notes", "order_events", "audit_log", "admin_users", "content_history", "analytics_events",
    "layout_overrides_history", "rate_limit_hits", "rate_limit_secret", "order_upload_folders"]) {
    const seen = (await one(db, `select count(*)::int n from public.${t}`)).n;
    const r = await aq(db, "anon", `select * from public.${t} limit 5`);
    const blocked = !!r.error || r.rows.length === 0;
    ok(blocked, `anon cannot SELECT ${t}` + (seen === 0 ? " (table is empty in this test, weak)" : ""), r.rows);
    const w = await aq(db, "anon", `delete from public.${t} returning 1`);
    ok(!!w.error || w.rows.length === 0, `anon cannot DELETE from ${t}`);
  }
  for (const t of ["order_events", "customer_notes", "reviews", "products", "delivery_areas", "site_settings", "admin_users", "audit_log", "content_history"]) {
    const bad = {
      order_events: "insert into public.order_events (order_id, kind) values (1, 'note')",
      customer_notes: "insert into public.customer_notes (customer_key) values ('x')",
      reviews: "insert into public.reviews (author_name, body) values ('a','b')",
      products: "insert into public.products (collection, name) values ('x','y')",
      delivery_areas: "insert into public.delivery_areas (fsa) values ('A1A')",
      site_settings: "insert into public.site_settings (key, value) values ('hack','1')",
      admin_users: "insert into public.admin_users (user_id, role) values (gen_random_uuid(), 'owner')",
      audit_log: "insert into public.audit_log (table_name, action) values ('x','y')",
      content_history: "insert into public.content_history (kind, snapshot) values ('faq','{}')"
    }[t];
    const r = await aq(db, "anon", bad);
    ok(!!r.error, `anon cannot INSERT into ${t}`, r);
  }
  let r = await aq(db, "anon", "update public.orders set status = 'fulfilled' returning id");
  ok(!r.error ? r.rows.length === 0 : true, "anon cannot UPDATE orders");
  r = await aq(db, "anon", "update public.site_settings set value = 'hacked' returning key");
  ok(!r.error ? r.rows.length === 0 : true, "anon cannot UPDATE site_settings");

  // website changes made on the page (js/page-editor.js): owner writes, page "*" included
  const save = "insert into public.layout_overrides (page, element_key, property, value) values ('*', 'footer-logo', 'image', 'https://x.test/a.png') on conflict (page, element_key, property) do update set value = excluded.value returning id";
  const log = "insert into public.layout_overrides_history (page, element_key, property, old_value, new_value, changed_at) values ('*', 'footer-logo', 'image', null, 'https://x.test/a.png', now())";
  r = await aq(db, "owner", log);
  ok(!r.error, "owner can record a website change", r.error);
  r = await aq(db, "owner", save);
  ok(!r.error && r.rows.length === 1, "owner can save a website change for every page", r.error);
  r = await aq(db, "owner", save);
  ok(!r.error && r.rows.length === 1, "owner can save it again (upsert)", r.error);
  r = await aq(db, "anon", "select value from public.layout_overrides where page = '*'");
  ok(!r.error && r.rows.length === 1, "visitors can read website changes", r);
  for (const who of ["anon", "staff", "stranger"]) {
    r = await aq(db, who, save.replace("footer-logo", "nav-logo"));
    ok(!!r.error, `${who} cannot save a website change`, r);
    r = await aq(db, who, "update public.layout_overrides set value = 'hacked' returning 1");
    ok(!!r.error || r.rows.length === 0, `${who} cannot change a website change`, r);
    r = await aq(db, who, "delete from public.layout_overrides returning 1");
    ok(!!r.error || r.rows.length === 0, `${who} cannot delete a website change`, r);
    r = await aq(db, who, log);
    ok(!!r.error, `${who} cannot write website history`, r);
    r = await aq(db, who, "select * from public.layout_overrides_history");
    ok(!!r.error || r.rows.length === 0, `${who} cannot read website history`, r);
  }
  r = await aq(db, "owner", "delete from public.layout_overrides where page = '*' returning 1");
  ok(!r.error && r.rows.length === 1, "owner can remove a website change", r);

  // reviews
  r = await aq(db, "anon", "select author_name from public.reviews order by 1");
  ok(!r.error && r.rows.length === 1 && r.rows[0].author_name === "Pub Paula", "anon sees only published reviews", r);
  r = await aq(db, "staff", "select author_name from public.reviews order by 1");
  ok(!r.error && r.rows.length === 2, "staff sees drafts too", r);
  r = await aq(db, "staff", "insert into public.reviews (author_name, body) values ('s','s')");
  ok(!!r.error, "staff cannot write reviews", r);
  r = await aq(db, "owner", "insert into public.reviews (author_name, body, published) values ('Owner added', 'Nice', true) returning id");
  ok(!r.error && r.rows.length === 1, "owner can write reviews", r.error);
  r = await aq(db, "anon", "select * from public.reviews where published = false");
  ok(!r.error && r.rows.length === 0, "anon filtering for drafts still gets none");

  // customer_notes for staff / owner
  r = await aq(db, "staff", "select notes from public.customer_notes");
  ok(!r.error && r.rows.length === 1, "staff can read customer notes");
  r = await aq(db, "staff", "update public.customer_notes set notes = 'staff edit' where customer_key = 'phone:6475550123' returning updated_by");
  ok(!r.error && r.rows.length === 1 && r.rows[0].updated_by === EMAIL.staff, "staff can edit notes; updated_by comes from the login, not the client", r);
  r = await aq(db, "staff", "delete from public.customer_notes returning 1");
  ok(!r.error ? r.rows.length === 0 : true, "staff cannot delete customer notes");
  r = await aq(db, "stranger", "select * from public.customer_notes");
  ok(!r.error ? r.rows.length === 0 : true, "logged-in stranger cannot read customer notes");

  // public data
  r = await aq(db, "anon", "select name from public.products order by 1");
  ok(!r.error && r.rows.length === 1 && r.rows[0].name === "Visible", "anon sees only live products (trashed/scheduled/expired hidden)", r);
  r = await aq(db, "owner", "select count(*)::int n from public.products");
  ok(!r.error && r.rows[0].n === 4, "owner sees all products incl. trashed", r);
  r = await aq(db, "anon", "select fsa, fee from public.delivery_areas");
  ok(!r.error && r.rows.length === 1 && Number(r.rows[0].fee) === 12, "anon can read delivery areas with fees", r);
  r = await aq(db, "anon", "update public.delivery_areas set fee = 0 returning 1");
  ok(!r.error ? r.rows.length === 0 : true, "anon cannot change delivery fees");

  // anon-callable functions are exactly the intended list
  const fns = (await db.query(`select p.oid::regprocedure::text sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prorettype <> 'trigger'::regtype and has_function_privilege('anon', p.oid, 'execute') order by 1`)).rows.map((x) => x.sig);
  ok(JSON.stringify(fns) === JSON.stringify(ANON_FUNCTIONS), "functions callable by anon are exactly the intended list", { got: fns, want: ANON_FUNCTIONS });
  for (const call of ["select public.admin_restore_rows('reviews', '[]'::jsonb)", "select * from public.admin_team_list()",
    "select public.admin_set_team_role('x@y.z', 'owner')", "select public.audit_log_prune(1)", "select public.generate_payment_reference()",
    "select public.set_notify_config('http://x', 'y')", "select public.notify_setup_status()",
    "select public.analytics_summary(now() - interval '1 day', now())", "select public.admin_builtin_owner_email()"]) {
    r = await aq(db, "anon", call);
    ok(!!r.error && /permission denied/i.test(r.error), "anon cannot call: " + call.slice(0, 60), r.error || r.rows);
  }
  for (const call of ["select public.admin_restore_rows('reviews', '[]'::jsonb)", "select * from public.admin_team_list()",
    "select public.admin_set_team_role('x@y.z', 'owner')", "select public.audit_log_prune(1)"]) {
    r = await aq(db, "staff", call);
    ok(!!r.error, "staff cannot call (owner only): " + call.slice(0, 60), r.rows);
    r = await aq(db, "stranger", call);
    ok(!!r.error, "logged-in stranger cannot call: " + call.slice(0, 60), r.rows);
  }
  r = await aq(db, "staff", "select public.generate_payment_reference()");
  ok(!!r.error, "staff cannot call generate_payment_reference() directly");

  // public_order_status: the safe field list, exactly
  r = await aq(db, "anon", "select public.public_order_status($1::uuid) s", [tok], { ip: "7.7.7.7" });
  const s = r.rows && r.rows[0] && r.rows[0].s;
  ok(!!s, "valid token returns the order", r.error);
  if (s) {
    const keys = Object.keys(s).sort();
    ok(JSON.stringify(keys) === JSON.stringify(PUBLIC_STATUS_KEYS), "public_order_status top-level keys are exactly the safe list", keys);
    const sub = (o, want, label) => ok(o && typeof o === "object" && JSON.stringify(Object.keys(o).sort()) === JSON.stringify(want.sort()), `public_order_status ${label} keys`, o && Object.keys(o).sort());
    sub(s.event, ["on", "time", "text", "fulfillment", "area"], "event");
    sub(s.money, ["subtotal", "delivery_fee", "tax_amount", "tax_label", "total", "deposit", "paid", "balance"], "money");
    sub(s.items[0], ["name", "qty", "variant", "addons", "colors", "colour_notes", "unit_price", "line_total"], "item");
    sub(s.payment, ["etransfer_email", "instructions", "reference"], "payment");
    sub(s.timeline[0], ["key", "done", "current", "at"], "timeline entry");
    const blob = JSON.stringify(s);
    for (const secret of ["647-555-0123", "ann.secret", "99 Secret", "ADMIN-ONLY-NOTE", "private notes", "pending/", "Lee", tok, "private_unlisted"]) {
      ok(!blob.includes(secret), `public_order_status does not contain "${secret}"`);
    }
    ok(s.first_name === "Ann" && s.status === "quoted" && s.items[0].colors.join() === "Blush,Sage", "status payload content is right", [s.first_name, s.status, s.items[0].colors]);
    ok(Number(s.money.balance) === 80 && /^BT-/.test(s.reference) && s.payment && s.payment.reference === s.reference, "balance owed + reference + payment instructions present", s.money);
  }
  r = await aq(db, "anon", "select public.public_order_status('99999999-9999-4999-8999-999999999999'::uuid) s", [], { ip: "7.7.7.8" });
  ok(!r.error && r.rows[0].s === null, "unknown token -> null (not an error)", r);
  r = await aq(db, "anon", "select public.public_order_status($1::uuid) s", [tok2], { ip: "7.7.7.8" });
  ok(!r.error && r.rows[0].s === null, "revoked token -> null", r);
  r = await aq(db, "anon", "select public.public_order_status(null) s");
  ok(!r.error && r.rows[0].s === null, "null token -> null");
  r = await aq(db, "anon", "select public.public_order_status('not-a-uuid') s");
  ok(!!r.error, "malformed token is rejected by the uuid type");
  // rate limit: 60 per connection per hour
  let good = 0, last;
  for (let i = 1; i <= 61; i++) {
    last = (await aq(db, "anon", "select public.public_order_status($1::uuid) s", [tok], { ip: "8.8.8.8" })).rows[0].s;
    if (last !== null && i <= 60) good++;
  }
  ok(good === 60 && last === null, "lookup rate limit: 60 lookups per hour answer, the 61st returns null", { good, last61: last });
  r = await aq(db, "anon", "select public.public_order_status($1::uuid) s", [tok], { ip: "8.8.4.4" });
  ok(r.rows && r.rows[0].s !== null, "a different connection is not affected by the first one's limit");
  await db.exec("delete from public.rate_limit_hits where bucket = 'order_lookup'");

  // restore allowlist
  r = await aq(db, "owner", `select public.admin_restore_rows('reviews', $1::jsonb) r`,
    [JSON.stringify([{ id: 42, author_name: "Restored Rae", body: "From backup", published: true, rating: 5 }])]);
  ok(!r.error && r.rows[0].r.inserted === 1, "owner restores a reviews row (identity id) in merge mode", r.error || r.rows);
  const rev = await one(db, "select id, author_name from public.reviews where id = 42");
  ok(rev && rev.author_name === "Restored Rae", "restored review kept its original id 42");
  r = await aq(db, "owner", "insert into public.reviews (author_name, body) values ('After', 'x') returning id");
  ok(!r.error && Number(r.rows[0].id) > 42, "id counter moved past the restored id", r.error || r.rows);
  r = await aq(db, "owner", `select public.admin_restore_rows('reviews', $1::jsonb) r`,
    [JSON.stringify([{ id: 42, author_name: "Restored Rae", body: "Edited", published: true, rating: 5 }])]);
  ok(!r.error && r.rows[0].r.updated === 1 && r.rows[0].r.inserted === 0, "second merge updates instead of duplicating", r.error || r.rows);
  r = await aq(db, "owner", `select public.admin_restore_rows('customer_notes', $1::jsonb) r`,
    [JSON.stringify([{ customer_key: "email:rae@example.com", notes: "restored note", tags: ["VIP"], do_not_contact: true }, { customer_key: "phone:6475550123", notes: "overwritten" }])]);
  ok(!r.error && r.rows[0].r.inserted === 1 && r.rows[0].r.updated === 1, "owner restores customer_notes in merge mode (1 new, 1 overwritten)", r.error || r.rows);
  const cn = await one(db, "select notes, tags, do_not_contact from public.customer_notes where customer_key = 'email:rae@example.com'");
  ok(cn && cn.notes === "restored note" && cn.do_not_contact === true && cn.tags[0] === "VIP", "restored customer note content", cn);
  const aud = (await db.query("select table_name, action, note from public.audit_log where table_name in ('reviews', 'customer_notes') order by id")).rows;
  ok(aud.some((a) => a.table_name === "reviews" && a.note === "restore") && aud.some((a) => a.table_name === "customer_notes" && a.note === "restore"),
    "restores of reviews and customer_notes are recorded in the activity log with note 'restore'", aud);
  for (const t of ["admin_users", "audit_log", "rate_limit_hits", "pg_class"]) {
    r = await aq(db, "owner", `select public.admin_restore_rows('${t}', '[{"x":1}]'::jsonb)`);
    ok(r.error && /table_not_restorable/.test(r.error), `restore refuses ${t}`, r.error || r.rows);
  }
  r = await aq(db, "staff", `select public.admin_restore_rows('reviews', '[{"id":900,"author_name":"s","body":"s"}]'::jsonb)`);
  ok(!!r.error && /owner only/.test(r.error), "staff cannot restore", r.error);
  ok((await one(db, "select count(*)::int n from public.reviews where id = 900")).n === 0, "staff restore wrote nothing");

  // restoring an order that exists must keep its payment reference
  const ex = await one(db, "select id, payment_reference from public.orders where name = 'Ann Lee'");
  r = await aq(db, "owner", `select public.admin_restore_rows('orders', $1::jsonb) r`,
    [JSON.stringify([{ id: Number(ex.id), name: "Ann Renamed", payment_reference: ex.payment_reference, status: "contacted" }])]);
  ok(!r.error && r.rows[0].r.updated === 1, "owner restores (merge) an order that already exists", r.error || r.rows);
  const after = await one(db, "select name, payment_reference, status from public.orders where id = $1", [ex.id]);
  ok(after.name === "Ann Renamed" && after.payment_reference === ex.payment_reference,
    "restore (merge) of an existing order keeps its payment_reference", { before: ex.payment_reference, after: after.payment_reference });
  // restoring a missing order brings back its reference and token
  r = await aq(db, "owner", `select public.admin_restore_rows('orders', $1::jsonb) r`,
    [JSON.stringify([{ id: 9000, name: "Back From Backup", payment_reference: "BT-BACK1", public_token: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee", status: "quoted" }])]);
  const back = await one(db, "select payment_reference, public_token, quote_sent_at from public.orders where id = 9000");
  ok(!r.error && back && back.payment_reference === "BT-BACK1" && back.public_token === "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "restore of a deleted order keeps its reference and customer link", r.error || back);
  return db;
}

// ------------------------------------------------------ 4. data migration --
async function dataMigration() {
  section("4. old data survives migrations 10-120");
  const db = await newDb();
  await install(db, ["supabase-setup.sql"], "old schema (setup only)");
  await db.exec("set session_replication_role = replica");
  await db.exec(`
    insert into public.orders (kind, name, phone, email, address, event_date, notes, summary, total, status, created_at, admin_notes) values
     ('checkout', 'Ann Lee',   '647-555-0123', 'ann@example.com', '1 Main St', '2026-12-12', '', 'Ref: AUR-100001', '$120.00', 'new',       now() - interval '40 days', ''),
     ('checkout', 'Ann Lee',   '647-555-0123', 'ann@example.com', '1 Main St', '2026-11-01', '', 'Ref: AUR-100002', '$1,250.50', 'contacted', now() - interval '30 days', 'called'),
     ('checkout', 'Bo Chen',   '416-555-0000', '',                '2 Side St', 'June 5, 2026', 'text date', 'Ref: AUR-100003', '$80', 'fulfilled', now() - interval '20 days', ''),
     ('checkout', 'Cy Diaz',   '',             'cy@example.com',  '',          '2026-02-30', '', 'Ref: AUR-100004', 'TBD', 'cancelled', now() - interval '15 days', ''),
     ('custom',   'Di Park',   '905-555-0111', 'di@example.com',  '3 Park Rd', '2026-09-09 14:30', 'Service option: Pick-up', 'Custom order: arch', 'Budget: $300', 'new', now() - interval '10 days', ''),
     ('custom',   'Ed Ng',     '',             'ed@example.com',  '',          '', '', 'Custom order: wall', '', 'contacted', now() - interval '9 days', ''),
     ('checkout', 'Fay Quote', '647-555-0199', 'fay@example.com', '4 Quote St', '2027-01-15', '', 'Ref: AUR-100007', '$200.00', 'new', now() - interval '8 days', ''),
     ('checkout', 'Gus Quote', '647-555-0188', 'gus@example.com', '5 Quote St', '2027-01-16', '', 'Ref: AUR-100008', '$300.00', 'new', now() - interval '7 days', ''),
     ('checkout', '',         '',             '',                '',          '', '', '', '', 'new', now() - interval '1 days', '');
    insert into public.products (collection, name, price, description, style, image_url, images, active) values
     ('birthday', 'Gold Arch', 120, 'd', 'gold', 'a.jpg', '{a.jpg,b.jpg}', true), ('kids', 'Blue Wall', 90, '', null, null, '{}', true),
     ('birthday', 'Hidden Thing', 10, '', null, null, '{}', false), ('anniversary', 'Heart', 60, '', null, null, '{}', true);
    insert into public.delivery_areas (fsa, label) values ('M5V', 'Downtown'), ('L4C', 'Richmond Hill'), ('M4W', '');
    insert into public.site_settings (key, value) values ('hero_heading', 'Hi there'), ('business_name', 'Balloons'), ('contact_email', 'a@b.c'), ('empty_one', '');
    insert into public.blocked_dates (day) values (current_date + 10), (current_date + 11);
  `);
  await db.exec("set session_replication_role = origin");
  const snap = async (extra) => {
    const out = {};
    out.orders = (await db.query("select id, kind, name, phone, email, address, event_date, notes, summary, total, status, created_at, admin_notes from public.orders order by id")).rows;
    out.products = (await db.query("select id, collection, name, price, description, style, image_url, images, active, created_at from public.products order by id")).rows;
    out.delivery_areas = (await db.query("select fsa, label from public.delivery_areas order by fsa")).rows;
    out.site_settings = (await db.query("select key, value from public.site_settings order by key")).rows;
    out.blocked_dates = (await db.query("select count(*)::int n from public.blocked_dates")).rows;
    return JSON.stringify(out);
  };
  const counts = async () => {
    const o = {};
    for (const t of ["orders", "products", "delivery_areas", "site_settings", "blocked_dates"]) o[t] = (await one(db, `select count(*)::int n from public.${t}`)).n;
    return o;
  };
  const before = await counts(), snap0 = await snap();
  const [m10, ...rest] = migrations;
  await install(db, [m10], "10 on old data");
  // two quotes: one with a timeline event, one without
  const idFay = (await one(db, "select id from public.orders where name = 'Fay Quote'")).id;
  const idGus = (await one(db, "select id from public.orders where name = 'Gus Quote'")).id;
  await db.exec(`update public.orders set status = 'quoted' where id = ${idFay}`);
  await db.exec("set session_replication_role = replica");
  await db.exec(`update public.orders set status = 'quoted' where id = ${idGus}`);
  await db.exec("set session_replication_role = origin");
  const snap1 = await snap();
  const evFay = (await one(db, "select max(created_at) t from public.order_events where order_id = $1 and to_value = 'quoted'", [idFay])).t;
  ok(!!evFay, "(setup) Fay's quote is on the timeline, Gus's is not");
  const t0 = Date.now();
  await install(db, rest, "migrations 20-120 on old data");

  const afterCounts = await counts();
  ok(JSON.stringify(before) === JSON.stringify(afterCounts), "row counts unchanged (orders, products, delivery_areas, site_settings, blocked_dates)", { before, afterCounts });
  ok((await snap()) === snap1, "every original column of every row is byte-identical after the migrations");
  void snap0;

  const orders = (await db.query("select * from public.orders order by id")).rows;
  const refs = orders.map((o) => o.payment_reference);
  ok(refs.every((x) => /^BT-[A-Z2-9]{5,6}$/.test(x || "")), "every existing order got a payment_reference", refs);
  ok(new Set(refs).size === refs.length, "payment references are unique");
  const quoted = orders.filter((o) => o.status === "quoted"), unq = orders.filter((o) => o.status !== "quoted");
  ok(quoted.length === 2 && quoted.every((o) => o.quote_sent_at), "quote_sent_at backfilled for the quoted rows");
  ok(unq.every((o) => o.quote_sent_at === null), "quote_sent_at stays null for every non-quoted row");
  const fay = orders.find((o) => Number(o.id) === Number(idFay)), gus = orders.find((o) => Number(o.id) === Number(idGus));
  ok(new Date(fay.quote_sent_at).getTime() === new Date(evFay).getTime(), "Fay quote_sent_at = the moment the timeline says", [fay.quote_sent_at, evFay]);
  ok(Math.abs(new Date(gus.quote_sent_at).getTime() - t0) < 120000 || new Date(gus.quote_sent_at).getTime() >= t0 - 120000, "Gus's quote_sent_at (no timeline) = migration time, not months ago");
  ok(orders.every((o) => Number(o.delivery_fee) === 0 && Number(o.tax_amount) === 0 && o.subtotal === null && o.colour_notes === "" && o.public_token === null && o.public_token_revoked === false),
    "new order columns have neutral defaults on old rows");
  ok(orders.every((o) => o.payment_status === "unpaid" && Number(o.amount_paid) === 0 && Array.isArray(o.items) && o.items.length === 0), "payment_status/amount_paid/items defaults on old rows");
  const byName = (n) => orders.filter((o) => o.name === n);
  const ann = byName("Ann Lee");
  ok(ann.length === 2 && String(ann[0].event_on).includes("2026") && Number(ann[0].total_amount) === 120 && Number(ann[1].total_amount) === 1250.5, "10 backfill: event_on + total_amount parsed from '$120.00' / '$1,250.50'", ann.map((o) => [o.event_on, o.total_amount]));
  ok(byName("Bo Chen")[0].event_on === null && Number(byName("Bo Chen")[0].total_amount) === 80, "unparseable text date stays null; '$80' parsed");
  ok(byName("Cy Diaz")[0].event_on === null && byName("Cy Diaz")[0].total_amount === null, "impossible date and 'TBD' stay null");
  ok(byName("Di Park")[0].total_amount === null && byName("Di Park")[0].fulfillment === "pickup" && byName("Di Park")[0].event_time === "14:30", "custom order: budget is not a price, pick-up and time recovered");
  ok(orders.filter((o) => o.status === "cancelled" || o.status === "fulfilled").length === 2, "closed statuses preserved");

  // constraints are 'not valid': would validating them pass on the old data?
  const nv = (await db.query(`select c.conrelid::regclass::text tbl, c.conname from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    where n.nspname = 'public' and not c.convalidated order by 1, 2`)).rows;
  ok(nv.length > 10, "there are NOT VALID constraints to check (" + nv.length + ")");
  const offenders = [];
  for (const c of nv) {
    try { await db.exec(`alter table ${c.tbl} validate constraint "${c.conname}"`); }
    catch (e) { offenders.push(`${c.tbl}.${c.conname}: ${e.message}`); }
  }
  ok(offenders.length === 0, "`validate constraint` would pass for every NOT VALID constraint on the migrated old data", offenders);

  // idempotence with data: running the whole chain again changes no data
  const dump = async () => JSON.stringify((await db.query("select * from public.orders order by id")).rows) +
    JSON.stringify((await db.query("select * from public.products order by id")).rows);
  const d1 = await dump();
  await install(db, ["supabase-all.sql"], "supabase-all.sql again on the migrated data");
  ok((await dump()) === d1, "re-running supabase-all.sql changes no order or product data (references, quote times stable)");
  ok((await one(db, "select count(*)::int n from public.audit_log")).n === 0, "migrations wrote nothing to the activity log (no actor)");

  // the migrated site still works for the public and the admin
  let r = await aq(db, "anon", "insert into public.orders (kind, name, phone, email, address, event_date, notes, summary, total) values ('checkout', 'Post Migration', '1', 'a@b.c', 'x', (current_date + 30)::text, '', 'Ref: AUR-1', '$10')");
  ok(!r.error, "old-style anon checkout works on the migrated database", r.error);
  r = await aq(db, "anon", "select public.public_order_status(gen_random_uuid()) s");
  ok(!r.error && r.rows[0].s === null, "public_order_status on migrated data answers null for unknown token");
  r = await aq(db, "anon", "select name from public.products");
  ok(!r.error && r.rows.length === 4, "old products (incl. active=false) are still publicly readable as before", r.rows && r.rows.length);
  return db;
}

// ------------------------------------------------ 5. dependencies/upgrades --
// What each migration needs before it, as documented in docs/DATABASE.md.
// Installing a file on top of setup + only these must work; the first two
// rows are hard requirements the SQL itself enforces.
const MIGRATION_NEEDS = { 10: [], 20: [], 30: [], 40: [], 50: [], 60: [], 70: [10], 80: [], 90: [], 100: [], 110: [30], 120: [] };
const numOf = (m) => parseInt(m.split("/").pop(), 10);

async function dependencies() {
  section("5. migration prerequisites and upgrade paths");
  const by = (n) => migrations.find((m) => numOf(m) === n);
  // (i) each file installs (twice) on setup + exactly its documented prerequisites
  for (const m of migrations) {
    const n = numOf(m);
    const db = await newDb();
    const files = ["supabase-setup.sql", ...MIGRATION_NEEDS[n].map(by), m, m];
    await install(db, files, `${m} on setup + [${MIGRATION_NEEDS[n].join(",")}]`);
    const r = await aq(db, "anon", "insert into public.orders (kind, name, phone, email, summary) values ('checkout', 'Solo', '1', 'a@b.c', 'x')");
    ok(!r.error, `anon checkout still works with only setup + ${n}`, r.error);
  }
  // (ii) the two hard requirements really are enforced with a clear message
  let db = await newDb();
  await install(db, ["supabase-setup.sql"], "setup");
  let e = await q(db, "select 1");
  try { await db.exec(prep(read(by(70)))); ok(false, "70 without 10 must stop with a message"); }
  catch (err) { ok(/10-orders-v2/.test(err.message), "70 without 10 stops and names 10-orders-v2.sql", err.message); }
  try { await db.exec(prep(read(by(110)))); ok(false, "110 without 30 must fail"); }
  catch (err) { ok(/is_staff_or_admin/.test(err.message), "110 without 30 fails on is_staff_or_admin() (so: run 30 first)", err.message); }
  void e;

  // (iii) an existing project that stopped at some point: apply every file it is
  // missing, in numeric order, and end up identical to a fresh install.
  const full = await newDb();
  await install(full, ["supabase-setup.sql", ...migrations], "reference: fresh setup + all migrations");
  const fpFull = await fingerprint(full);
  const seedFull = await seedDump(full);
  const states = [[], [10], [10, 20], [10, 30, 40], [30, 60], [10, 20, 30, 40, 50, 60]];
  for (const have of states) {
    const d = await newDb();
    const okOld = await install(d, ["supabase-setup.sql", ...have.map(by)], `project that had setup + [${have.join(",")}]`);
    if (!okOld) continue;
    const missing = migrations.filter((m) => !have.includes(numOf(m)));
    await install(d, missing, `  then the missing files in numeric order [${missing.map(numOf).join(",")}]`);
    const diff = diffPrints(fpFull, await fingerprint(d));
    ok(diff.length === 0, `  result identical to a fresh install (had [${have.join(",")}])`, diff.slice(0, 6));
    ok(JSON.stringify(await seedDump(d)) === JSON.stringify(seedFull), `  seed rows identical (had [${have.join(",")}])`);
  }

  // (iv) the documented caveat: 90 run before 30 is owner-only until 90 is run again
  {
    const d = await newDb();
    await install(d, ["supabase-setup.sql", by(10), by(90)], "90 run before 30");
    const pol = await one(d, "select qual from pg_policies where tablename = 'customer_notes' and cmd = 'SELECT'");
    ok(/is_admin/.test(pol.qual) && !/staff/.test(pol.qual), "90 before 30: only the owner can read notes for now", pol);
    await install(d, [by(30), by(90)], "30, then 90 run again");
    const pol2 = await one(d, "select qual from pg_policies where tablename = 'customer_notes' and cmd = 'SELECT'");
    ok(/is_staff_or_admin/.test(pol2.qual), "after 30 and a re-run of 90, staff can read notes", pol2);
    const trg = await one(d, "select count(*)::int n from pg_trigger where tgrelid = 'public.customer_notes'::regclass and tgname = 'audit_log_capture'");
    ok(trg.n === 1, "after 30 and a re-run of 90, customer note changes are in the activity log");
    await install(d, migrations.filter((m) => ![10, 30, 90].includes(numOf(m))), "  rest in numeric order");
    const diff = diffPrints(fpFull, await fingerprint(d));
    ok(diff.length === 0, "  result identical to a fresh install", diff.slice(0, 6));
  }
}

module.exports = { installMatrix, ordersTriggers, securitySmoke, dataMigration, dependencies, newDb, install, as, q, aq, one, ok, section, fingerprint, diffPrints, prep, read, migrations, UID, EMAIL };

if (require.main === module) {
  (async () => {
    const only = process.argv[2];
    const steps = { matrix: installMatrix, triggers: ordersTriggers, security: securitySmoke, data: dataMigration, deps: dependencies };
    for (const [name, fn] of Object.entries(steps)) {
      if (only && only !== name) continue;
      await fn();
    }
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures ? 1 : 0);
  })().catch((e) => { console.error(e); process.exit(1); });
}
