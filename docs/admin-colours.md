# Balloon colours (admin)

> **Note:** this was written for the previous admin page. Screens it mentions may be gone; the current ones are in [admin.md](admin.md). The database parts still apply.

Customers can now pick balloon colours on the product page, and the picks follow the order everywhere: the order panel, the printed work order, your notification email and your message templates.

## One-time setup

Run `supabase-migrations/120-colours.sql` once in the Supabase SQL editor (after `supabase-setup.sql`). It is safe to run again and never deletes anything.

Until you do, nothing breaks. The palette itself (Settings, Colours) needs no SQL. The product form just can't save its colour fields (it tells you), and checkout keeps working: the customer's colour picks still go into the order and its summary text, and a colour note is added to the summary instead of its own field.

## 1. Build your palette (Settings, Colours)

Open **Settings**, then **Colours** (under "More").

- **Add colour**: a name, a colour (colour picker or a hex code such as `#f4c2c2`, both stay in sync), a finish (Matte, Chrome, Metallic, Pastel, Clear, or none) and In stock.
- **Add common party colours**: only offered while the palette is empty. It adds about 25 usual colours (pastel pink, blush, coral ... chrome silver) for you to review and edit. Nothing is saved until you press **Save colours**.
- **Reorder**: drag a swatch, or use the left and right arrow buttons (these work with a keyboard and on a phone). The order is the order customers see.
- **In stock / Out of stock** switch on every colour. An out-of-stock colour stays on the product page but is greyed out, marked "Unavailable" and can't be chosen.
- **Remove**: asks first. If the colour is on products, it tells you how many and also takes it off those products when you save.
- **Rename**: if products use the colour, they are renamed too when you save.
- Two colours can't share a name (capital letters don't matter).

The palette is stored in your site settings as `balloon_palette`, so it is part of **Settings history** (History button) and the Activity log. Restoring an older Settings version never deletes your palette.

## 2. Choose colours per product (Products, Colours section)

In the product form, the **Colours** section lists your palette as swatches.

- Tick the colours this product offers (**Select all** / **Select none**). Leave all unticked for a product with no colour choice: it behaves exactly as before.
- **Customers must choose colours**: they can't add it to the cart until they pick at least one.
- **Max colours**: for example 4 for a garland. Blank means no limit. With a limit of 1, picking another colour swaps the first.
- **Allow a custom colour request**: shows a note box so customers can describe colours that aren't in your palette. If colours are also required, a note is enough.

The product list shows a small strip of the first five colours and "+3" for the rest. **Duplicate** copies the colours too.

### CSV

The export has a **Colours** column: names separated by `|`, for example `Blush | Gold | White`. Importing matches names to your palette (capital letters don't matter). Names that aren't in your palette are skipped and listed as a warning in the review step. A blank Colours cell on an update clears the product's colours, so leave the column out of the file if you don't want that.

## 3. What customers see

- **Product cards** show a small strip of colour dots. A product that needs colours opens its page from the cart button so the colours can be chosen.
- **Product page**: "Choose colours" swatches (large tap targets, the name under each, a tick on the chosen ones), a counter such as "2 of 4 chosen", a message if required colours are missing, and an optional note box. Everything works with the keyboard and screen readers (each swatch is labelled with its name and finish).
- **Cart and checkout**: each line shows its colours as dots with names. The same product with different colours is a separate line; the same colours merge. The checkout form has an optional **Colour notes** box (up to 500 characters) near the notes field. It only appears if you have a palette or the cart has colours.

## 4. Where the colours show up for you

- **Orders panel**: each item shows its colour dots and names (and the customer's note for that item). Order-level colour notes get their own section. The CSV export has a **Colours** column.
- **Print work order**: each item has `COLOURS: Blush, Gold, White` in bold with a row of small outlined swatches, plus a **Colour notes** box. The names always print, so a black-and-white printout still says what to use.
- **Message templates**: the new placeholder `{colours}` becomes the colour list ("Blush, Gold, White", or "Garland: Blush, Gold; Arch: White" for several items). It says "to be confirmed" when no colours were chosen.
- **New order email to you**: each item line adds "Colours: ...".

## For whoever maintains the code

| Piece | File |
| --- | --- |
| Shared helpers and the public picker, cart dots, checkout field (`window.AuraColours`) | `js/colours.js` |
| Palette manager (`window.AdminColours`) | `js/admin-colours.js`, `css/admin-colours.css` |
| Product form section (`window.ProductColours`) | `js/admin-products-colours.js` |
| Public styles | end of `css/styles.css` ("Balloon colours") |
| SQL | `supabase-migrations/120-colours.sql` |

- `site_settings.balloon_palette`: JSON text of `[{name, hex, finish?, available?}]`.
- `products.colors` `[{name, hex}]`, `colors_required`, `max_colors`, `allow_custom_colors`. The catalog item gets `colourOptions`, `colourRequired`, `colourMax`, `colourCustom` (`item.colors` is already the card art preset).
- Cart line: `colors: [{name, hex}]`, `colour_note`. `key` gains `c:<name>` per colour (sorted) and `n:<note>`. `orders.items[]` keeps both; `orders.colour_notes` is the checkout note.
- The product page takes the live hex, finish and availability from the palette by colour name; a colour removed from the palette keeps the product's own copy of its hex.
- Saving a product tries the colour columns first and, if only those are missing, retries without just them (other 40-products fields still save).
- Swatch colours are data. In admin markup they are set by `js/colours.js` helpers (inline `background`) or from JS with `style.setProperty("--sw", ...)`, so `scripts/check-admin-tokens.js` stays clean.
- The new `--a-swatch-ink-dark` / `--a-swatch-ink-light` tokens (admin-tokens.css) are the label colours on a swatch, chosen by luminance.
