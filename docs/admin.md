# The admin page

`admin.html` has four screens, one row of links across the top: **Orders**,
**Products**, **Website**, **Settings**. It is white, light only, and loads one
stylesheet, `css/admin.css`.

## Orders (opens here)

- One list: event date, name, order, total, status, paid. New orders are bold
  and the Orders link shows how many there are.
- **Show** picks Open orders (New, Contacted, Quoted), Fulfilled, Cancelled or
  All. Open orders lists new ones first, then the soonest event; orders with no
  date come last. The search box looks up a name or phone number.
- Tap a name to open the order: status, event, phone, email, address, items,
  customer notes, photos, amount paid, your private notes, the customer's order
  link, and a folded history.
- **Mark paid in full** records the balance as a payment. To record part of it,
  use the amount box and **Record payment**. Changing the price or deposit never
  overwrites what has been paid.
- Orders can be cancelled (set the status), not deleted.

## Products

A list with photo, name, category, price and a shown/hidden tick. **Add
product**, **Edit** and **Delete** work from the list. Less common settings (sale
price, stock, sizes, add-ons, colours, dates, tags, search text) are under
**More options**. A deleted product disappears from the site and this list; its
row stays in the database with `deleted_at` set.

## Website

Contact details and social links, FAQ questions, and gallery photos.

## Settings

Delivery areas and fees, closed dates and the daily order limit, minimum notice
and tax, password and 2-step login, and a backup download.

## No longer in the admin

The data is still in the database. Change it in the Supabase dashboard if you
need to.

- Reports, overview, calendar, customers, activity log, staff logins
- Editors for page text, theme, top menu, categories, reviews and the colour
  list
- Editors for e-transfer payment instructions, new-order email settings and
  e-transfer matching
- Restoring from a backup (downloading one still works)
- CSV import and export, printing, message templates, product reordering and
  duplicating, bulk actions

## Files

| File | What it does |
|---|---|
| `js/admin-core.js` | Sign-in, the four screens, shared helpers |
| `js/admin-orders.js`, `js/admin-payments.js`, `js/admin-payments-core.js` | Orders and payments |
| `js/admin-products*.js` | Products |
| `js/admin-settings.js`, `js/admin-faq.js`, `js/admin-gallery.js` | Website |
| `js/admin-delivery-areas.js`, `js/admin-availability.js`, `js/admin-checkout-rules.js`, `js/admin-auth-extras.js`, `js/admin-backup.js` | Settings |
| `js/admin-ui.js` | Pop-up questions and short messages |

## Checking changes

Both need Playwright (set `PW_PATH` to its folder) and use a stand-in database,
so try anything important on the real site too.

```
node scripts/admin-flows-check.js    # does every action still save correctly?
node scripts/admin-visual-check.js   # screenshots, text contrast, sideways scrolling
```
