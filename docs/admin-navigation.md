# Admin navigation: five sections, each with sub-tabs

Files: `js/admin-core.js` (registry, nav builder, routing), `js/admin-content-ui.js`
(Settings page groups), `js/admin-settings.js` (the three Settings tabs),
`css/admin-shell.css`, `css/admin-safety.css` (staff). Markup: `#adminNav`
(sidebar), `#adminSubnav` (sub-tabs), `#adminBottomBar` (phone) in `admin.html`;
all three are built by `renderAdminNav()`, so don't edit them by hand.

The owner uses this on a phone, so the rule is: few places, clear names. The
sidebar and the phone bottom bar show only the five **sections**. A section's
pages are its **sub-tabs**, a row of buttons at the top of the content.

## Sections and sub-tabs

| Section | Sub-tab label | Tab key (hash) | Panel |
|---|---|---|---|
| Home | Overview | `overview` | `#overviewPanel` |
| Home | Reports | `analytics` | `#analyticsPanel` |
| Orders | Orders (list and calendar toggle) | `orders` | `#ordersPanel` |
| Orders | Customers | `customers` | `#customersPanel` |
| Products | Items | `products` | `#productsPanel` |
| Products | Categories | `collections` | `#collectionsPanel` |
| Products | Photos | `library` | `#libraryPanel` |
| Products | Deleted | `trash` | `#trashPanel` |
| Website | Pages and look | `site` | `#settingsPanel` (website pages) |
| Website | Gallery | `gallery` | `#galleryPanel` |
| Website | Reviews | `reviews` | `#reviewsPanel` |
| Website | FAQ | `faq` | `#faqPanel` |
| Website | Menu | `nav` | `#navPanel` |
| Settings | Business | `business` (alias `settings`) | `#settingsPanel` (business pages) |
| Settings | Delivery | `delivery` | `#deliveryPanel` |
| Settings | Account and backup | `account` | `#settingsPanel` (account pages) |
| Settings | Activity | `activity` | `#activityPanel` |

The section list (id, label, icon, order) is `ADMIN_SECTIONS` in `js/admin-core.js`.
The table of known keys is `ADMIN_TAB_DEFAULTS` right below it: for a key listed
there, the section, `subLabel`, `subOrder` and `ownerOnly` come from that table, so
labels and places are changed in one spot.

## Registering a tab

```js
registerAdminTab("gift-cards", {
  panelId: "giftCardsPanel",   // required; panel element inside #dashboardView, with `hidden`
  section: "products",         // home | orders | products | website | settings (default: settings)
  subLabel: "Gift cards",      // short label of the sub-tab button
  subOrder: 40,                // position in the section (lower first)
  badgeId: "giftBadge",        // optional count badge, see below
  rollup: true,                // optional, false = badge on the sub-tab only
  ownerOnly: false,            // optional, true = hidden from staff
  btnId: "tabGiftCardsBtn",    // optional, default tab<Key>Btn
  onEnter: (params, { from }) => {}   // every time the tab is shown
});
```

- `label`, `group` and `order` are the old option names. `label` is still the
  fallback for `subLabel`, `order` for `subOrder`, and `group` is honoured only
  when it names a section. A tab with no usable section goes into **Settings**, so
  a forgotten tab still shows up.
- `ownerOnly` defaults to true for the Website and Settings sections and false
  elsewhere.
- Tabs may share a panel (`site`, `business` and `account` all use
  `#settingsPanel`); the panel is shown whenever any of them is current.
- `onEnter(params, { from })`: `from` is the previous tab key (or `null`).
  `document` also gets an `admin-tab-changed` event with `detail: { tab, from, params }`.

To add a sub-tab to an existing section: add its panel to `admin.html`, call
`registerAdminTab` with that `section`, and (optional) add a row to
`ADMIN_TAB_DEFAULTS` if you want the label kept with the others.

## Hash routes

`#<tabKey>` and `#<tabKey>?a=1&b=2`, as before. `switchTab(key, params, opts)`
and `adminNavigate(key, params)` are unchanged. Old keys are resolved through
`ADMIN_TAB_ALIASES` (`settings` -> `business`), and the hash is rewritten to the
real key (`#settings` becomes `#business`). An unknown key, or one the current
role can't use, opens Overview. Switching tabs uses `pushState`, so Back and
Forward move between sub-tabs and sections.

Clicking a section opens the sub-tab last used in it, else its first visible one.

## Badges

`setTabBadge(key, n)` sets the count on the sub-tab button (`badgeId`); code that
writes to the badge element directly (Orders does with `#ordersBadge`) works too:
badges are watched. The counts of a section's sub-tabs add up on its sidebar and
bottom bar badge (and the button's `aria-label`). Deleted items (`trash`) use
`rollup: false`: the count shows on the Deleted sub-tab only, not on Products.
Sub-tabs hidden from the current role don't count.

## Settings pages and the three Settings tabs

`site`, `business` and `account` show the same `#settingsPanel`: **one form, one
dirty check, one Save bar**. Moving between them never reloads or resets the form,
so unsaved edits stay (the "Unsaved changes" bar shows in every view, and Save,
Preview and History work in all of them). Each view lists only its own pages in
the panel's sub-nav, and selects the first one when the view changes. The panel
title follows the view.

Every page has a group:

| Group | Tab | Pages |
|---|---|---|
| `website` | Pages and look (`site`) | Hero and branding, About page, Social, Theme colours, SEO and sharing |
| `business` (default) | Business (`business`) | Contact, Orders, Payments, Colours, Reviews, Notifications |
| `account` | Account and backup (`account`) | Security, Team, Backup |

How a page gets its group:

- `window.addSettingsSection(id, title, element, { show, group })`: pass
  `group: "website" | "business" | "account"` (default `"business"`).
- A card appended straight into `#settingsPanel` can set `data-settings-group` on
  itself (Security and Team do; `#backupAdmin` has it in `admin.html`).
- The built-in form fieldsets use the table in `SETTINGS_FORM_GROUPS`
  (`js/admin-content-ui.js`); `data-settings-group` on a fieldset wins.
- The order inside a view is `SETTINGS_PAGE_ORDER`; unlisted pages come after.

Functions (`js/admin-content-ui.js`):

- `window.setSettingsView(group)`: `"website"` (or `"site"`), `"business"`,
  `"account"`. Used by the three tabs' `onEnter`.
- `window.showSettingsSection(id)`: select a page by id. If the page belongs to
  another view, the matching tab is opened first (`site`, `business` or `account`).
  Reveals invalid fields on a failed Save the same way.

Pages keep their DOM ids. Settings deep links: pass `business` for anything in
Contact, Orders, Payments, Colours, Reviews, Notifications; `site` for Hero,
About, Social, Theme, SEO; `account` for Security, Team, Backup.

## Staff (`body.role-staff`)

Staff see: Home (Overview only), Orders (Orders and Customers), Products (Items,
read-only as before). Everything else is `ownerOnly`: Reports, Categories, Photos,
Deleted, all of Website and all of Settings.

- JS: `adminTabAllowed(key)` is false for `ownerOnly` tabs when the body has
  `role-staff`. Their sub-tab buttons are hidden, a section with no usable sub-tab
  disappears from the sidebar and the bottom bar, and the sub-nav is hidden when
  fewer than two sub-tabs are usable (so staff see no sub-nav on Home or
  Products). `switchTab` refuses an owner-only tab and opens Overview; the nav
  re-syncs if the role class changes after load.
- CSS (`css/admin-safety.css`): the sub-tab buttons also carry `data-owner-only`
  and `data-tab`, so the staff rule hides them before JS runs. The write controls
  inside panels staff can use (products list, orders) are hidden there as before.
- This is tidying only. The database refuses staff writes regardless.

## Layout notes

- Sub-nav: `.admin-subnav` > `.admin-subnav-list[role=tablist]` > `.admin-subtab`
  (44px targets, `--a-*` tokens only). It scrolls sideways with scroll-snap on
  phones (sticky under the header) and wraps on wide screens.
- Bottom bar: five equal buttons, safe-area inset kept, labels never wrap.
- The panels' own `h2` titles stay; the sub-nav sits above them.
