# Payments and quote follow-ups (admin)

> **Note:** this was written for the previous admin page. Screens it mentions may be gone; the current ones are in [admin.md](admin.md). The database parts still apply.

Keeps track of e-transfers and cash, matches e-transfers to orders by a short reference, and reminds you to chase quotes that went quiet.

## One-time setup (2 minutes)

1. Open your Supabase project, then **SQL Editor, New query**.
2. Paste all of `supabase-migrations/80-payments.sql` and press **Run**. It is safe to run again and never deletes anything.
3. In the admin, open **Settings, Payments** and fill in your e-transfer email.

Until you run the SQL, the site and the admin keep working. Orders keep their old reference, "Record payment" still works, and the Orders tab shows a small note naming the file. Customers are never blocked at checkout.

## Payment reference

Every order gets a short reference such as `BT-7K3Q9` when it is placed (and existing orders get one when you run the SQL). The letters and digits avoid 0, O, 1, I and L so it is easy to type. The database makes it, a customer cannot choose it.

- It is shown in the order list, the order panel, messages ({reference} and {ref}) and the CSV export, and you can search for it (with or without the dash, any case).
- If the customer confirmation email is switched on, it carries a "Payment reference" line. Redeploy the `notify-new-order` function after pulling this change.

## Record a payment

Open an order, then **Record payment**.

1. Enter the amount (or tap **Deposit 50%**, **Balance received**, or **Paid in full (cash)** to fill it in), pick the method (E-transfer, Cash, Other), the date the money arrived and an optional note.
2. Press **Record payment**. "Paid so far" goes up by that amount, the payment status becomes Deposit paid or Paid on its own, and the payment shows in the timeline.
3. If the amount is more than what is owing you are warned and asked to confirm.
4. Several payments can be recorded on one order. **Undo last payment** takes the latest one off again (it stays in the timeline as reversed).

The deposit button uses the percentage in Settings, Payments (default 50). Orders with no total yet (custom orders before you quote) show "No total yet": you can still record money, but the quick buttons wait until you set a total.

The older "Paid so far" boxes above are still there for correcting figures. Payments typed there are not listed under "Recorded payments".

Staff accounts can record payments, but the timeline is owner-only in the database, so a staff payment is not listed for undo.

## Send payment instructions

**Send payment instructions** (next to Record payment) opens the message box with the "Payment instructions" template: the amount due now (the rest of the deposit when a deposit is set, otherwise the balance), your e-transfer email, and the order's reference. Open it in WhatsApp or email, or copy it; the send is logged in the timeline. Placeholders: `{reference}` `{amount}` `{etransfer_email}` `{balance_after}` plus the usual `{name}` `{date}` `{total}`. Edit the wording under Orders, Message templates.

## Awaiting payment

In the Orders tab, the **Awaiting payment** chip shows orders that are not cancelled, still owe money and have an event within 14 days (or ended within the last 14 days), soonest first. Each row shows how long until the event (orange from 7 days, red from 3 days) and a **Record payment** button.

## Match e-transfers

**Match e-transfers** (top of the Orders tab). Paste lines from your bank or the e-transfer notification emails. It finds references like `BT-7K3Q9` (any case, `BT 7K3Q9`, `bt7k3q9`, trailing punctuation) and amounts like `$1,240.50`, and proposes a match for each.

- Rows ready to record are ticked; rows with a warning (more than the balance, cancelled order, no amount, pasted twice, same amount already recorded today) are not.
- You can change the amount per row. Nothing is saved until you press **Record** on a row or **Record ticked payments** (you confirm a summary first).
- Lines with no reference, or a reference no order has, are listed as not matched. Find those orders by name.
- Tip: separate different payments with a blank line when you paste whole emails. One payment per line also works.

## Quote follow-up

When you set an order to **Quoted**, the database stamps the time. On the **Overview**, "Quotes waiting for a reply" lists quoted orders that have waited at least the follow-up days (default 3), oldest first, with "Quoted 5 days ago" (orange at the limit, red at double).

- **Send follow-up** opens the order with the "Quote follow-up" message ready (friendly check-in; wording under Orders, Message templates, placeholders `{name}` `{date}` `{total}`).
- **Mark lost** (after a confirmation) sets the order to Cancelled and adds a note to its timeline.
- **View quoted** opens the Orders tab filtered to Quoted.

Before the SQL has been run the card counts from the day the order was placed and says so.

## Settings, Payments

| Setting | Key | Default |
|---|---|---|
| E-transfer email | `payment_etransfer_email` | none |
| How to pay (shown on the customer's order page) | `payment_instructions` | none |
| Deposit shortcut (%) | `payment_deposit_percent` | 50 |
| Follow up on quotes after (days) | `quote_followup_days` | 3 |

These are stored with your site settings, which anyone can technically read. Only put in what customers are told anyway. The how-to-pay text is plain text; only `{reference}` and `{etransfer_email}` are filled in (by the customer's order page). Placeholders such as `{amount}` and `{name}` work only in the messages you send from the admin (Orders, Message templates), not in this text.

## For developers

- `supabase-migrations/80-payments.sql`: columns `payment_reference` (unique), `payment_method` (etransfer, cash, other), `payment_received_at`, `quote_sent_at`; triggers `orders_set_payment_reference` (before insert; non-admin input for these fields is discarded) and `orders_track_quote_sent` (before update).
- Payments are `order_events` rows with `kind = 'payment'`: `from_value` is `received:<method>:<YYYY-MM-DD>` or `reversed:<id of the received event>`, `to_value` the amount, `note` free text. The database's own status-change events share the kind but have other `from_value`s.
- `js/admin-payments-core.js` is pure (money as integer cents, reference and amount parsing, matching, quote arithmetic) and runs in node. `js/admin-payments.js` is the UI, `js/admin-payments-settings.js` the Settings page, `js/admin-quotes.js` the quote actions, and the Overview card is `renderQuotes` in `js/admin-overview.js`.
