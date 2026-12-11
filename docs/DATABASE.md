# Database setup (Supabase)

All of the site's database setup is plain SQL that you paste into
**Supabase Dashboard -> SQL Editor -> New query -> Run**. There are no
tools to install.

## New project: run one file

Run **`supabase-all.sql`** once. That is everything: the original setup plus
all twelve upgrade files below, in the right order. You are done with the
database. (Then do the few non-SQL steps in the "Manual steps" column of the
table, for the features you want, e.g. deploy the `notify-new-order` function
for order emails.)

## Every file, in the order to run them

`supabase-setup.sql` is the base (tables, security rules, spam protection,
photo uploads). The upgrade files live in `supabase-migrations/`. Run them in
**numeric order** (10, 20, ... 120 - note 100 comes after 90, not after 10).

| File (in `supabase-migrations/`) | What it adds | Needs first | Manual steps |
| --- | --- | --- | --- |
| `10-orders-v2.sql` | Orders: items list, real event date (`event_on`), numeric total, payment tracking columns, the "quoted" status, the order timeline (`order_events`), an insert guard that resets admin-only fields, and adds `orders` to Realtime | `supabase-setup.sql` | None. Live order updates need the `supabase_realtime` publication, which every Supabase project has; the file adds `orders` to it by itself (skipped quietly if the publication is missing). |
| `20-notifications.sql` | Database half of new-order emails/texts: a trigger that calls the `notify-new-order` Edge Function through `pg_net`, the URL and secret kept in Vault, and the admin "Notifications" card's `set_notify_config()` | `supabase-setup.sql` | Deploy the `notify-new-order` Edge Function and set its secrets (Resend key etc.), then save its URL and secret in the Vault (step 5 of the notifications guide). Steps: `docs/admin-notifications.md`. If the file stops on `pg_net`: Dashboard -> Database -> Extensions -> enable `pg_net`, run it again. |
| `30-safety.sql` | Team roles (owner / staff), 2-step login enforcement, Activity log (`audit_log`), "Restore from backup" (`admin_restore_rows`), staff access to orders and order photos | `supabase-setup.sql` | Optional: add staff users in Authentication -> Users, then give them a role in the `admin_users` table. Turn on 2-step login per account. See `docs/admin-safety.md`. |
| `40-products.sql` | Products: trash / undo, scheduling, sale price, stock, sizes and add-ons, tags, SEO fields. Public read policy now hides trashed and not-yet-launched products | `supabase-setup.sql` | None |
| `50-analytics.sql` | `analytics_summary_v2()`: faster, richer Analytics tab | `supabase-setup.sql` | None |
| `60-content.sql` | Revert-able Settings/FAQ history (`content_history`), photo alt text (`photo_meta`) | `supabase-setup.sql` | None |
| `70-checkout-rules.sql` | Minimum notice (site default and per product), delivery fee per area, tax fields on orders, server-side notice check (`orders_checkout_rules_guard`) | `10-orders-v2.sql` (the file stops with a clear message without it) | Set the rules in admin Settings. See `docs/checkout-rules.md`. |
| `80-payments.sql` | Short e-transfer payment reference (`BT-XXXXX`) made by the database, payment method / received date, `quote_sent_at` follow-up clock | `10-orders-v2.sql` (installs without it, but the quote backfill and the payment tools use its timeline and columns) | The admin has no editor for the e-transfer email / instructions; set them in the `site_settings` table. See `docs/admin-payments.md`. |
| `90-customers.sql` | Customers tab notes: `customer_notes` (private notes, tags, do-not-contact) | `supabase-setup.sql`. Optionally `30-safety.sql` first: then staff can keep notes and changes appear in the Activity log. Without it only the owner can use notes. | None. If you run `30-safety.sql` later, run this file again. |
| `100-order-link.sql` | Customer order status link: `orders.public_token`, the `orders_link_guard` trigger, and the only public door `public_order_status(token)` | `supabase-setup.sql`. It shows the payment reference / subtotal / delivery / tax / colours when `80`, `70`, `120` are installed and leaves them out when not. | None. Link page and success view are in the site files. See `docs/admin-order-link.md`. |
| `110-reviews.sql` | `reviews` table: owner writes, staff read drafts, the public reads published reviews only | `supabase-setup.sql` **and `30-safety.sql`** (uses `is_staff_or_admin()`; the file fails without it) | None. Nothing is pre-filled; publish reviews in the admin Reviews tab. |
| `120-colours.sql` | Balloon colours: `products.colors` and related fields, `orders.colour_notes` (capped at 500 characters by a trigger) | `supabase-setup.sql`. The picked colours live in `orders.items`, which comes from `10-orders-v2.sql`; without it they go in the order summary text. | The admin has no palette editor; the list is the `balloon_palette` row in `site_settings`. See `docs/admin-colours.md`. |

Dependencies are "run this before it", not "must be installed to work": apart
from the two hard ones (70 needs 10, 110 needs 30) every file installs on top
of `supabase-setup.sql` alone (this is tested, see "Testing the SQL"). The
admin page shows a "run ... first" notice for any feature whose file is
missing. Running everything in the order above is the tested order and the
order `supabase-all.sql` uses.

## Upgrading an existing project

Do **not** start over. In the SQL Editor, one query per file:

1. Download a backup first (admin Settings -> Download backup).
2. Work out which files you have already run (an `audit_log` table exists = 30 was run, a `payment_reference` on orders = 80 was run, and so on). When unsure, running a file again is harmless.
3. Run the files you are missing **in numeric order** (10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120), skipping the ones already run. Always run `10` before `70`, and `30` before `110`. Run `30` before `90` if you want staff to use customer notes.
4. Optional: instead of 3, run `supabase-all.sql` once. It is safe on an existing project and gives the same result as step 3.
5. Do the "Manual steps" for the features you want (the Edge Function for 20, the settings pages for 70/80/120).
6. Do not worry about re-running `supabase-setup.sql` later: it detects the upgrades and leaves the team-role `is_admin()`, the products policy and the "quoted" status alone.

## Is it safe to run a file twice?

Yes. Every file is written to be re-run: it only adds what is missing and
never deletes your shop data. Re-running the original `supabase-setup.sql`
after the upgrades is also safe now: it detects that upgrades are in place
and leaves these three things alone instead of putting the old versions back:

- the admin check (`is_admin()`), so team roles and 2-step login keep working;
- the public products policy, so trashed or not-yet-launched products stay hidden;
- the order status rule, so the "quoted" status keeps working.

`scripts/test-sql.js` (below) checks all of this automatically: fresh install
of `supabase-all.sql`, installing it twice, setup then each file in order
(twice), re-running the original setup on top, and that the result of the
one-file install and the step-by-step install is identical.

## For whoever maintains the code

- `supabase-setup.sql` and `supabase-migrations/*.sql` are the source of
  truth. **`supabase-all.sql` is generated**: never edit it by hand.
- After changing any of those files (or adding `130-something.sql`), run:

  ```
  node scripts/build-sql.js
  ```

  and commit the updated `supabase-all.sql`.
- Checks (Node only, no installs):

  ```
  node scripts/build-sql.js --check        # fails if supabase-all.sql is stale
  node scripts/check-backup-coverage.js    # fails if a table is forgotten by Backup/Restore
  ```

- **Adding a new table?** Add it to `TABLES` in `js/admin-backup.js` and to the
  `allowed` list in `admin_restore_rows()` (`30-safety.sql`), or list it as
  excluded (with a reason) in `scripts/check-backup-coverage.js`. The coverage
  check names any table that is in neither place.
- Backup deliberately includes `admin_users` and `audit_log` for the record but
  **never restores them** (restoring role rows could grant admin access, and the
  activity log must not be rewritable). The private anti-spam tables
  (`rate_limit_secret`, `rate_limit_hits`, `order_upload_folders`) are not backed up.
- **Adding a trigger on `orders`?** Postgres fires triggers of the same kind
  in alphabetical order of their names. See "Orders triggers" below and add
  the new name to the expected list in `scripts/test-sql.js`.

### Orders triggers (firing order)

Alphabetical, as Postgres runs them:

| When | Order |
| --- | --- |
| BEFORE INSERT | `orders_check_attachments` (setup), `orders_checkout_rules_guard` (70), `orders_colours_guard` (120), `orders_link_guard` (100), `orders_reset_admin_fields` (setup), `orders_set_payment_reference` (80), `orders_spam_guard` (setup), `orders_v2_insert_guard` (10) |
| BEFORE UPDATE | `orders_link_guard` (100), `orders_track_quote_sent` (80) |
| AFTER INSERT | `orders_notify_new_order` (20) |
| AFTER UPDATE | `audit_log_capture` (30), `orders_log_changes` (10) |
| AFTER DELETE | `audit_log_capture` (30) |

Each guard works on its own columns and only for non-admins, so none depends
on another having run, except two things that the ordering guarantees:

- `orders_set_payment_reference` runs after `orders_reset_admin_fields`, and
  nothing after it writes `payment_reference`, so the database-made reference
  is never overwritten by a later trigger.
- `orders_checkout_rules_guard` runs before `orders_v2_insert_guard`, which is
  why it looks up the event date from the old text itself.

A new BEFORE INSERT trigger whose name sorts after `orders_set_payment_reference`
must not touch `payment_reference` or the payment fields.

### Testing the SQL

`scripts/test-sql.js` installs the whole schema into an in-memory Postgres
([PGlite](https://github.com/electric-sql/pglite)) with small stand-ins for what
Supabase provides (`scripts/sql-test-stubs.sql`: roles `anon` /
`authenticated` / `service_role`, `auth.uid()` / `auth.jwt()` driven by
`request.jwt.claims`, `auth.users`, `auth.mfa_factors`, `storage`, `vault`,
`net.http_post`, the `supabase_realtime` publication). It never contacts a real
database. PGlite is not a project dependency; install it anywhere:

```
mkdir /tmp/pg && cd /tmp/pg && npm init -y && npm i --no-save @electric-sql/pglite
cd <this project>
PGLITE_PATH=/tmp/pg/node_modules/@electric-sql/pglite node scripts/test-sql.js
```

(`PGLITE_PATH` may point at the package directory or its `node_modules`; without
it the script tries a normal `require`. Run one part with an argument:
`matrix`, `triggers`, `security`, `data`, `deps`.) It takes about a minute
and exits non-zero if anything fails. It checks:

1. **Install matrix**: fresh `supabase-all.sql`; the same twice; `supabase-setup.sql`
   then each migration in numeric order, twice; every migration run twice in a row;
   the original `supabase-setup.sql` re-run on top of `supabase-all.sql` (the
   guards above must hold); and a catalog comparison (columns, constraints,
   indexes, policies, functions, triggers, grants, buckets) of the one-file
   install against the step-by-step install.
2. **Orders triggers**: the firing order above, a realistic anonymous checkout
   with every new field and every forged admin field at once, an old-style
   payload, a custom order, notice rules, photos, the notification payload, and
   owner / staff / stranger updates (quote stamp, payment events, token revoke,
   no delete for staff, 2-step login).
3. **Security smoke**: what anon can and cannot read, write and call;
   `public_order_status()` returns exactly the safe field list and is rate
   limited; reviews and products visibility; backup restore allowlist.
4. **Old data**: orders, products, delivery areas and settings created with
   only `supabase-setup.sql` survive migrations 10-120 unchanged (counts, every
   original column, payment references unique, `quote_sent_at` only for quoted
   rows, every NOT VALID constraint would validate).
5. **Prerequisites and upgrade paths**: each file on top of only its documented
   prerequisites; upgrading from several partial states ends identical to a
   fresh install.

What the stand-ins do **not** prove: real `pg_net` delivery (the call is only
recorded), Vault encryption, Realtime delivery, real Supabase Auth / MFA
enrolment (a verified factor is just a row), the Storage API (only the policies
on `storage.objects` are exercised), PostgREST behaviour (grants and RLS are
exercised, the HTTP layer is not), and Postgres version differences. Run
`supabase-all.sql` on a scratch Supabase project once before the real one if you
want that last confidence.
