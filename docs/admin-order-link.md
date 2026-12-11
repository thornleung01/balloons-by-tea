# Customer order link (track your order)

> **Note:** this was written for the previous admin page. Screens it mentions may be gone; the current ones are in [admin.md](admin.md). The database parts still apply.

Every new order and custom request now gets a private link, like
`https://your-site/order.html?t=4f1c...`. The customer opens it to see where their order is at, without calling or messaging you.

## What the customer sees

- A plain headline for where things are ("We are preparing your quote", "Your quote is ready", "You are booked in", "All done, thank you!").
- A short progress line: received, we are in touch, quoted or reviewed, confirmed, delivered.
- Their event date, time and delivery or pick-up.
- The items (with options, add-ons and colours).
- Subtotal, delivery, tax, total, what they have paid and the balance due.
- When a balance is due and you have set your e-transfer details (Settings): how to pay, with Copy buttons for the e-transfer email and the reference.
- Buttons to message you on WhatsApp or email, an "Add to calendar" button (when the event date is known), and a Print button.

They never see your private notes, the activity log, their own or anyone else's phone, email or address, or photos. The page asks the database for one order only and gets back a short, fixed list of safe fields.

## How the link gets to them

1. **On the thank-you screen** after checkout or a custom order: "Track your order", with the link and a **Copy link** button. The link is also remembered in that browser: a **My order** link appears in the site footer.
2. **In the emails** (needs the notification setup, see `docs/admin-notifications.md`): the customer confirmation email ends with "Track your order: ..." and your own new-order email has a "Customer link" row.
3. **In your messages**: the placeholder `{link}` in a message template fills in the link. The built-in Confirmation message now ends with "Track your order: {link}". If an order has no link (or it is revoked), the line that contains `{link}` is left out.

## In the admin (Orders tab, open an order)

The **Customer link** section shows:

- **Copy link** and **Open** (to see exactly what the customer sees).
- **Revoke** (owner only): the link stops working and shows "We couldn't find that order". **Restore link** turns it back on. Both are recorded in the order's timeline.
- **Create link**, for orders placed before this feature. Staff and owners can both create one.

## One-time setup

1. Supabase, **SQL Editor, New query**, paste all of `supabase-migrations/100-order-link.sql`, press **Run**. Safe to run again. Until you do, checkout works exactly as before (orders just have no link) and the admin shows a note.
2. Optional, for the email links: in Supabase, Edge Functions, Secrets, add `SITE_URL` (for example `https://thornleung01.github.io/balloons-by-tea/`). Without it the link uses the folder your `ADMIN_URL` is in. Then re-deploy `notify-new-order` (copy `supabase/functions/notify-new-order/index.ts` into the function editor again).
3. Optional, for "How to pay": the e-transfer email and instructions come from the payment settings (site settings keys `payment_etransfer_email` and `payment_instructions`) when those exist.

## Privacy and safety notes

- The link is the key. It is a random 36-character code made in the customer's browser; nobody can guess it. Anyone who has the link can see that one order, so the page tells the customer not to share it. Revoke a link if it was sent to the wrong person.
- Lookups are limited to 60 an hour per connection. Past that, the page says it could not find the order.
- The page is hidden from search engines (`noindex`, `robots.txt`), sends no referrer, and does not load analytics or Clarity, so the code never ends up in your analytics.
- The customer-facing page does not change anything: it can only read.

## For whoever maintains the code

- `public.public_order_status(p_token uuid)` returns `jsonb` (or null). It reads the order row as JSON, so columns that other upgrades add (`payment_reference`, `subtotal`, `delivery_fee`, `tax_amount`, `delivery_area`, `colour_notes`) are returned when they exist and skipped when they do not.
- The guard trigger `orders_link_guard` stops customers marking their own link revoked, and only lets an owner replace or revoke a link (staff may only add a missing one).
- Page: `order.html`, `js/order-status.js`, styles at the end of `css/styles.css`. Checkout side: `newOrderToken()` and `showOrderLink()` in `js/app.js`. Admin side: `buildOrderLinkSection()` in `js/admin-orders.js`.
