# Checkout rules: minimum notice, delivery fees, tax

Three optional rules for the cart and checkout. All are OFF until you set them, so nothing changes for customers until you do.

The order of the maths, everywhere (cart, checkout, saved order, admin, print):

1. Line prices (sale price, size and add-ons are already in the unit price)
2. Delivery fee (free when the items total reaches the area's "free over")
3. Tax
4. Total

## One-time setup

1. Supabase Dashboard, SQL Editor, paste `supabase-migrations/70-checkout-rules.sql`, Run. Safe to run again. It needs `supabase-setup.sql` and `10-orders-v2.sql` first (it stops with a clear message if the second is missing).
2. In the admin: Settings, then **Orders** (under "More") for minimum notice and tax. Delivery tab for fees. A product's own notice is in its form, under Visibility.

If you skip step 1 nothing breaks. Minimum notice for all products and tax still work on the website, but:

- the product "Minimum notice" field is disabled (it says why),
- delivery fees are hidden in the Delivery tab,
- the server does not double-check the notice (the website still enforces it),
- an order records the delivery and tax lines in its summary text and in the total, but not in the separate Subtotal / Delivery / Tax fields.

## Minimum notice

- **Settings, Orders, Minimum notice (days)**: the site default. 0 or blank = off.
- **Product form, Visibility, Minimum notice (days)**: blank uses the site default. A product's number can only raise the notice, never lower it.
- The notice for an order is the longest of the site default and every product in the cart. Custom orders use the site default only.
- Calendar days, not business days: weekends count. "3 days" on Oct 16 means the earliest date is Oct 19.
- On the checkout and custom-order forms the date field's earliest date is set, and a note under it says why ("This order needs 3 days notice. Earliest date: Oct 19."). It updates when the cart changes. If that first date is blocked or fully booked, the note says so and names the first open date. A date that is too early is flagged right away and blocks the order at submit.
- Cards and the product page show "Needs N days notice" for products that set their own.
- The database repeats the rule for customer orders (trigger `orders_checkout_rules_guard`). It never rejects an order without a date, never blocks when the settings are missing, and gives every time zone a day of slack ("today" is the UTC date minus one). Admin inserts are never blocked.

## Delivery fee by area

- Delivery tab, Delivery areas. Each area has a **fee** and an optional **free over** amount (items total at or above it means free delivery). Fee 0 = no charge.
- Add areas with a fee, click a fee badge on an area chip to change it (validated), or use "Set the fee for all areas".
- Customers: choose delivery, enter a postal code in an area, and the checkout shows "Delivery to M5V: $15.00" (or "Free") and the total includes it. Until a postal code is entered the cart says the fee is added at checkout. A postal code outside every area is blocked as before. Pick-up and custom orders have no fee.
- The order stores `delivery_fee` and `delivery_area` (the first three characters used).

## Tax

Settings, Orders, Tax. You decide; the default is no tax and no rate is built in.

| Mode | What happens |
|---|---|
| No tax | No tax lines. Total = items + delivery. |
| Prices include tax | Your prices already contain tax. The tax inside (items + delivery) x rate / (100 + rate) is shown for information. Total unchanged. |
| Add tax at checkout | Tax = (items + delivery) x rate, added on top. |

Rate is a percent (13 or 9.975). The name (for example HST) is shown next to the amount. The business tax number is printed on work orders for taxed orders. All maths is in whole cents, rounded half up. A live worked example on the settings page shows the result.

## Where it shows up

- Cart drawer and checkout summary: Subtotal, Delivery, tax, Total.
- Saved order: `total_amount` is the FINAL total (items + delivery + tax). `subtotal`, `delivery_fee`, `tax_amount`, `delivery_area` show how it was made. Older orders have none of these and keep showing just their total.
- Admin order drawer: Subtotal / Delivery to M5V / HST 13% / Total (or "Includes HST 13%" when prices include tax). "Balance due" is still total minus paid. If you edit the total by hand a line called Adjustment shows the difference.
- CSV export: new columns Subtotal, Delivery Fee, Tax, Delivery Area (blank for older orders).
- Printed work order: the same lines; the day sheet shows "incl. delivery $15, HST $14.95" under an order's total.
- Overview revenue and Analytics use `total_amount`, so they include delivery and tax and keep working for older orders.

## Settings keys (site_settings)

`min_notice_days_default`, `tax_mode` (`none`, `included`, `added`), `tax_rate`, `tax_label`, `tax_number`.

## Files

`js/pricing.js` (shared maths, also used by the admin), `js/checkout-rules.js` (public rules), `js/delivery-area.js`, `js/availability.js`, `js/app.js`, `js/admin-checkout-rules.js` (Settings, Orders and order totals), `js/admin-delivery-areas.js`, `css/admin-checkout-rules.css`, `supabase-migrations/70-checkout-rules.sql`.
