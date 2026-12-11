# Customers (admin)

> **Note:** this was written for the previous admin page. Screens it mentions may be gone; the current ones are in [admin.md](admin.md). The database parts still apply.

The **Customers** tab (Sales group, next to Orders) shows everyone who has ever ordered, with their history, and lets you keep private notes about them. There is no separate customer list to maintain: it is worked out from your orders.

## One-time setup (2 minutes, optional)

The list works straight away. To save **notes, tags and "do not contact"** you need one small database addition:

1. Open your Supabase project, then **SQL Editor, New query**.
2. Open `supabase-migrations/90-customers.sql`, paste all of it, press **Run**. It is safe to run again and never deletes anything.

Until you do, the list, search and CSV export work and the notes box says which file to run. Staff logins need `30-safety.sql` to have been run too (it is what defines staff); without it only the owner can save notes.

## How customers are worked out

Two orders belong to the same customer when they share the **same phone number** (compared by its last 10 digits, so `+1 (647) 555-0123` and `647-555-0123` match) **or the same email** (ignoring capital letters and spaces). So someone who ordered with two phone numbers but the same email shows up once, with all their orders.

- Orders with no usable phone or email are never joined to anything. Each is shown as "Unnamed customer" or by its name, with "No contact details".
- Two different people who share one phone or email (a family, an office) **are** joined, because there is no way to tell them apart. Their row gets a **Shared contact** badge when the first names differ, and the customer panel explains why under **Merged from N contact details, Why?**. Use the notes to say who is who. Splitting them is not supported yet.
- If a later order links two customers you had separate notes for (for example the same person turns out to use both numbers), the notes are combined the first time you open and save that customer. If the old notes cannot be combined automatically you will see "Add them to these notes".

## The list

- **Search** by name, phone number (any format), email or tag.
- **Sort**: most recent order, most spent, most orders, next event soonest, name.
- **Filters** (they stack): Repeat customers (2 or more orders), Upcoming event, Has balance due, Tagged, Do not contact.
- Each row shows the name, tap-to-call and email links, order count, total spent, last order, the next event date, any balance due and the tags. Tap a row to open the customer.
- **Total spent** adds up each order's total and leaves out cancelled and refunded orders. A custom order that only has a budget ("Budget: $300") has no price yet and is not counted; the panel tells you when that happens.
- **Export CSV** (owner only) downloads the customers matching your current search and filters: name, phones, emails, order counts, spent, first and last order, next event, balance due, do not contact, tags and notes. Cells that start with `=`, `+`, `-` or `@` are quoted so a spreadsheet can't run them as a formula.

## The customer panel

- **Contact**: each phone and email with WhatsApp, Call and Email buttons.
- **Lifetime**: orders, total spent, average order, first and last order, balance due, and what they usually order.
- **Private notes and tags**: type in the notes box and it saves by itself a moment after you stop (and when you click away). The line under it shows "Saved". Tags are quick labels such as VIP, Allergic to latex or Wedding; press Enter to add one, or tap a suggestion. Tags you have used before are suggested.
- **Do not contact**: tick it and the WhatsApp and Email buttons turn off in this panel, a red badge shows, and the customer is flagged in the list. It does not stop anything automatic (like order confirmation emails); it is a reminder for you and your team.
- **Order history**: tap an order to open it in the Orders tab.

Notes, tags and the flag are private to the admin. Staff can read and edit them; only the owner can export the list.

## For whoever maintains the code

- The page is `js/admin-customers.js` (styles in `css/admin-customers.css`). Grouping is done in the browser (a union-find over the orders), and 5,000 orders group in about 15 ms.
- `public.customer_notes` is keyed by `customer_key`: `phone:<last 10 digits>`, else `email:<lowercase email>`, else `order:<order id>`. A merged group uses the key of its **oldest order that has a phone**, else the oldest that has an email. Reading looks at all of a group's keys; saving writes to the group's own key and (best effort) removes the old rows.
- Other code can open a customer: `window.openCustomerForOrder(orderId)` (switches to the Customers tab and opens the customer who placed that order), or `adminNavigate("customers", { orderId })` / `#customers?orderId=12`, or `{ customer: "phone:6475550123" }`.
- The orders it reads: `id, kind, name, phone, email, address, status, created_at, event_on, event_date, total_amount, total, amount_paid, payment_status, notes`. If a column does not exist yet it is dropped and the query retried, so an older database still works.
- The audit trigger is attached to `customer_notes` when the activity log (`30-safety.sql`) is installed.
- `customer_notes` is not in Backup/Restore yet: add it to `TABLES` in `js/admin-backup.js` and to the allowlist in `admin_restore_rows()` in `30-safety.sql` (or list it as excluded in `scripts/check-backup-coverage.js`), then run `node scripts/build-sql.js`.
