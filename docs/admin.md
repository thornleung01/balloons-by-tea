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

**Edit website** shows your page inside the admin. Click words or a photo to
change it, or the background of a section to hide it. Changing the header,
footer or logo changes every page. Anything that comes from a list says which
one. Every change can be undone from the same box. **Done** shows the page as
visitors see it. Only the owner can edit.

Below it, one folded block per list:

- **Contact details**: phone, email, WhatsApp, social links.
- **Questions and answers**: put `**two stars**` around words to make them bold.
- **Gallery** photos.
- **Categories**: name, tagline, photo, order. The four built-in ones can't be
  deleted; an added one can when no product uses it.
- **Menu**: words, link (your own pages or `https://`), show or hide, order.
- **Customer reviews**: add, show or hide, feature, delete.
- **Balloon colours**: the choices you can tick on a product.
- **Website colours**: five colours, with **Back to original**.

While the questions, categories or menu list is empty the website shows its
built-in ones. **Copy what is on the website now** fills the list with them, so
adding one doesn't replace the rest.

## Settings

Delivery areas and fees, closed dates and the daily order limit, minimum notice
and tax, password and 2-step login, and a backup download.

## No longer in the admin

The data is still in the database. Change it in the Supabase dashboard if you
need to.

- Reports, overview, calendar, customers, activity log, staff logins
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
| `js/page-editor.js` | Edit website |
| `js/admin-website.js` | Shared by the Website lists |
| `js/admin-settings.js`, `js/admin-faq.js`, `js/admin-gallery.js`, `js/admin-categories.js`, `js/admin-menu.js`, `js/admin-reviews.js`, `js/admin-colours.js` | Website lists |
| `js/admin-delivery-areas.js`, `js/admin-availability.js`, `js/admin-checkout-rules.js`, `js/admin-auth-extras.js`, `js/admin-backup.js` | Settings |
| `js/admin-ui.js` | Pop-up questions and short messages |

## Checking changes

They need Playwright (set `PW_PATH` to its folder) and use a stand-in database,
so try anything important on the real site too.

```
node scripts/admin-flows-check.js    # does every action still save correctly?
node scripts/admin-visual-check.js   # screenshots, text contrast, sideways scrolling
node scripts/public-pages-check.js   # do saved changes show for visitors?
node scripts/check-editable.js       # is every word and photo editable somewhere?
```

A new word or picture on a public page needs one of: `data-edit-key` with
`data-edit-type="text"` or `"image"`, `data-edit-list="…"`, or
`data-edit-fixed`. `check-editable.js` fails until it has one.
