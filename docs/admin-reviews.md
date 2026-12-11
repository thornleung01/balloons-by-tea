# Reviews

> **Note:** this was written for the previous admin page. Screens it mentions may be gone; the current ones are in [admin.md](admin.md). The database parts still apply.

Only real reviews are ever shown on the site. There are no sample or placeholder reviews anywhere: the home page "What Customers Are Saying" section appears only when you have published at least one review of your own (or Google reviews are connected, see below). With none, the whole section is hidden.

## One-time setup

Run `supabase-migrations/110-reviews.sql` in the Supabase SQL Editor (Dashboard, SQL Editor, New query, paste, Run). It is safe to run more than once. It creates an empty `reviews` table. Until it has been run, the admin Reviews tab says reviews aren't set up yet and the home page hides the section. Nothing else changes.

## The Reviews tab (Site group)

Add reviews you have actually received. Each one has:

| Field | Notes |
|---|---|
| Customer name | Required. First name and initial is fine. |
| Detail | Optional, shown under the review, for example "Birthday party, Scarborough". |
| Rating | 1 to 5 stars, or no rating. |
| Review | Required, up to 1500 characters. The home page shortens anything over about 300 characters. |
| Where it came from | Typed in / told to me, Google, Instagram, RedNote, Other. Anything other than "typed in" shows a small source label on the site. |
| Link to the original | Optional. If set, the source label links to it. |
| Event type, date, photo | Optional. The photo comes from your photo library. |
| Published | Off by default. A draft is never visible to visitors. |
| Featured | Featured reviews are shown first. |

Other things on the tab:

- **Filters**: All, Published, Draft, Featured, each with a count.
- **Switches** on every row publish or unpublish, and feature or unfeature, straight away.
- **Order**: drag a row by its handle, or use the Move up / Move down buttons (also Alt+Up / Alt+Down). Reordering works in the "All" view. On the site the order is featured first, then this order, then newest.
- **Duplicate warning**: saving a review with the same name and text as an existing one asks you to confirm.
- **Import from paste**: paste one or many reviews separated by a blank line. Start each with `Name, rating` on its own line, then the text:

  ```
  Sarah M., 5
  The arch was perfect for our party.

  James T., 4
  Great service and on time.
  ```

  A preview shows what will be added (and flags missing text or duplicates). Imported reviews are always added as drafts.
- **Bulk actions**: tick rows, then Publish, Unpublish or Delete. Deleting 5 or more at once asks you to type "delete".
- **Preview on site** opens the home page at the reviews section.
- **Request a review** explains how to ask customers for one and has a Copy link button for your Google review link.

Staff logins can see reviews (the Site group is owner-only in the nav) but cannot add, change or delete anything.

## Asking customers for reviews

1. Settings, Reviews: paste your Google review link. In your Google Business Profile choose "Ask for reviews" and copy the link.
2. When an order is done, open it in the Orders tab and send the "Thank you + review request" message. It now includes your link through the `{review_link}` placeholder. If no link is saved, the sentence with the link is left out automatically.
3. When a review arrives, add it on the Reviews tab and publish it.

Message templates you have already edited keep their own wording. To use the link there, add `{review_link}` to the text (it is one of the placeholder chips in the template editor).

## Settings, Reviews

- **Google review link** (`review_google_url`): used only for the review request message and the Copy link button.
- **Reviews section on the home page** (`reviews_show_section`): Automatic (default) shows the section when there is something to show, Always hide keeps it off.

## What the public site does

- Loads published reviews from the `reviews` table only. Drafts are protected by database rules, not just by the page.
- Starts with the section hidden and reveals it once there is a real review, so nothing flashes or leaves a gap.
- Hides the section on any problem: table not created yet, network error, nothing published, or "Always hide".
- One review shows without arrows or dots. Two or more get the arrows, dots and the gentle automatic advance (stopped for visitors who ask their device to reduce motion).

### Google reviews (optional second source)

If you have set up the Google Places connection (README section 6, `js/google-reviews-config.js`), those live Google reviews are shown too, labelled "Google", with "Some reviews are from Google" under the carousel. If it is not set up, nothing changes. Google only supplies up to 5 reviews.

### Search engine markup

When at least 3 published reviews have a rating, the home page's business markup (`js/structured-data.js`) also lists a rating summary and those reviews, built from the real reviews only. With fewer, nothing is added. Note that Google may not show star ratings in search results for reviews a business hosts about itself, so this is accurate markup, not a promise of stars in search.

## Backups and history

Reviews are included in the Backup download (not yet in Restore) and changes show in the Activity tab.
