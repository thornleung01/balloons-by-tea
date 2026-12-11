# Admin: your setup checklist

Everything is already in the code. The steps below are the ones only you can do, because they happen in your Supabase account, your Resend account and your website host. Do them in this order.

Nothing breaks if you skip a step. Each new feature quietly falls back to how things worked before until its step is done, and the admin tells you what's missing.

---

## Before you start (2 minutes)

1. Open the admin page, go to **Settings** and press **Download backup**. Keep that file somewhere safe.
2. Use `supabase-all.sql` for the database update (Step 1). It already includes the original setup file. Running the original `supabase-setup.sql` again later is also safe now: it no longer undoes the newer staff, payment or product rules (this was tested).

---

## Step 1: Update the database (about 5 minutes)

This one step turns on: itemised orders and payments, payment references, delivery fees, tax and minimum notice, balloon colours, the Customers tab, real reviews, private order links for customers, the activity log, staff accounts, trash for products, the new analytics charts, version history and photo alt text.

1. Open your project at <https://supabase.com/dashboard>, then **SQL Editor** and **New query**.
2. Open `supabase-all.sql` from this project, copy everything, paste it in and press **Run**.
3. It's safe to run on your existing project, and safe to run again. It adds things and doesn't delete your products, orders or photos.
4. If you get an error about `pg_net`, go to **Database** then **Extensions**, switch on `pg_net`, then run it again.

How to check it worked: refresh the admin page, open an order, and check that it shows an order link and a **Record payment** form with no "run the update" notice.

More detail, including how to run the updates one at a time, is in `docs/DATABASE.md`.

---

## Step 2: Put the new files on your website

The site is plain files, so deploy the same way you do today (drag the folder onto Netlify, or push to GitHub Pages). Your site is published from the `main` branch on GitHub Pages.

Do Step 1 first. The site still works if you publish first, but some features stay off until the database is updated.

---

## Step 3: Email me when an order arrives (about 20 minutes)

Full instructions are in `docs/admin-notifications.md`. In short:

1. Make a free account at <https://resend.com> and create an API key.
2. Deploy the `notify-new-order` function from `supabase/functions/notify-new-order/` (the dashboard lets you paste it in, or use the Supabase command line). **Turn off "Enforce JWT verification" for this function.**
3. In the function's settings add the secrets: `RESEND_API_KEY`, `NOTIFY_EMAIL_TO`, `NOTIFY_EMAIL_FROM`, `NOTIFY_WEBHOOK_SECRET` (a long random password you make up), plus `ADMIN_URL` (the address of your admin page).
4. Connect the database to the function (Step 5 of `docs/admin-notifications.md`), then place a test order.

If order emails already arrive, there is nothing to redo.

For testing you can send from `onboarding@resend.dev`, but Resend only lets that address send to the email you signed up with. To email customers a confirmation you need to verify your own domain in Resend.

Text messages (Twilio) and customer confirmation emails are optional and described in the same document.

---

## Step 4: Let password reset work (1 minute)

1. In Supabase go to **Authentication**, then **URL Configuration**.
2. Under **Redirect URLs** add the address of your admin page, for example `https://yoursite.com/admin.html`.

Without this, the new "Forgot password?" link can't send you back to the right page.

---

## Step 5: Two-step login (optional, do this carefully)

1. In the admin page go to **Settings** and find **Security**.
2. Press **Turn on 2-step login** and scan the QR code with an authenticator app (Google Authenticator, Authy, 1Password and so on).
3. Enter the 6-digit code to switch it on.

Two-step login has only been tested against a local stand-in, never against a real Supabase project. If it misbehaves, it could lock you out of your own admin. So before turning it on for your real account, either try it on a free throwaway Supabase project first, or keep a second owner account that doesn't have it switched on. `docs/admin-safety.md` explains how to recover if you lose your phone.

---

## Step 6: Set your business rules

Nothing below changes what customers see until you save it. All of it is under **Settings**.

1. **Tax.** Choose *No tax*, *Prices include tax* or *Add tax at checkout*, then your rate and a label. A worked example shows what a customer will pay. This is your decision, and there is no default rate.
2. **Minimum notice.** A site-wide number of days, for example 2. A product that needs longer can have its own, under **More options** on the product.
3. **Delivery areas.** Each postal-code area can have a fee and an optional "free over" amount. Pick-up has no fee.
4. **Closed dates and daily limit.** Block days you can't work and, if you like, cap orders per day.

---

## Check it all works

On your live site, in order:

1. Place a test order. Reload the admin page: it should be at the top of **Orders** in bold.
2. Open it, change its status, record a payment, then press **Mark paid in full**.
3. In **Products**, add a test product with a photo, check it on the site, then delete it.
4. In **Website**, change your phone number and check the site, then change it back.
5. In **Settings**, block a date and check the checkout refuses it, then unblock it.
6. Press **Download backup**.
7. If you set up email alerts, check the test order's email arrived.

---

## Known gaps

- Stock isn't reduced automatically when someone orders. You change it by hand.
- The normal checkout form doesn't ask for a delivery time or pickup, only the custom-order form does.
- Orders don't appear by themselves; reload the page to see new ones.
- A sale price on a product that has several sizes may show a "Sale" badge while the size prices themselves aren't discounted.
- Tax is worked out at checkout and stored on the order as an amount. The order doesn't remember which tax mode was active, so if you change the mode later, old orders keep the amounts they were saved with.
- The minimum-notice check on the database side allows up to a day of slack so it never wrongly refuses a customer in another time zone. The site itself enforces the exact date.
- The order link page needs the database update (Step 1). Orders placed before the update have no link, and you can create one from the order screen.
- Reviews are shown on your own site, so Google may not show star ratings for them in search results.
- None of this has been run against your real Supabase project yet. It was tested against local stand-ins. If something misbehaves, the admin shows a message saying which update is missing, and `docs/DATABASE.md` tells you which file to run.
