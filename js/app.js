/*
  Balloons by Tea - site behavior
  Sections: CONFIG, icons, balloon art, nav, product grid, cart, checkout.
*/

/* ==========================================================================
   CONFIG — Google Form checkout target
   ==========================================================================
   The checkout modal is fully custom-styled, but on submit it quietly posts
   the order to a Google Form's response endpoint so replies land in a Google
   Sheet. Until this is filled in, orders are simulated locally (see
   submitOrder below) so the site is fully clickable right now.

   How to connect your real form — see README.md "Connect the Google Form"
   for the full walkthrough. Short version:
     1. Create a Google Form with one short-answer/paragraph field per entry
        below (Name, Phone, Email, Address, Preferred Date, Notes, Order
        Summary, Order Total).
     2. Use Form menu -> "Get pre-filled link", fill in dummy values, copy
        the generated link.
     3. Each field appears in that link as entry.123456789=value — copy the
        numbers into CONFIG.googleForm.entries below.
     4. Replace actionUrl with the same link, but swap "viewform" for
        "formResponse" and drop everything from "?" onward.
*/
const CONFIG = {
  googleForm: {
    actionUrl: "https://docs.google.com/forms/d/e/YOUR_FORM_ID/formResponse",
    entries: {
      name: "entry.YOUR_NAME_ID",
      phone: "entry.YOUR_PHONE_ID",
      email: "entry.YOUR_EMAIL_ID",
      address: "entry.YOUR_ADDRESS_ID",
      date: "entry.YOUR_DATE_ID",
      notes: "entry.YOUR_NOTES_ID",
      summary: "entry.YOUR_SUMMARY_ID",
      total: "entry.YOUR_TOTAL_ID"
    }
  },
  currencySymbol: "$"
};

const PRODUCTS_PER_PAGE = 9;
let catalogPage = 1;

function isFormConfigured() {
  return !CONFIG.googleForm.actionUrl.includes("YOUR_FORM_ID");
}

/* ==========================================================================
   Icons — inline SVG, no emoji
   ========================================================================== */
const ICONS = {
  cart: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 4h2l2.2 11.2a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.6L20 8H6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9" cy="20" r="1.4" fill="currentColor" stroke="none"/><circle cx="17" cy="20" r="1.4" fill="currentColor" stroke="none"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 5l14 14M19 5L5 19" stroke-linecap="round"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M4 12h16M4 17h16" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 13l4 4L19 7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  minus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14" stroke-linecap="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14" stroke-linecap="round"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevronLeft: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 6l-6 6 6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevronRight: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  images: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="15" height="13" rx="2"/><path d="M3 15l4-4 3 3 5-5 4 4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  zoom: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M19 19l-4.3-4.3" stroke-linecap="round"/><path d="M10.5 8v5M8 10.5h5" stroke-linecap="round"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M18 18l-3-3M6 18l3-3M18 6l-3 3" stroke-linecap="round"/></svg>',
  truck: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7h10v8H3zM13 11h4l3 3v1h-7z" stroke-linejoin="round"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/></svg>',
  heart: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 20s-7-4.4-9.3-8.8C1.3 8 3 5 6.1 5c1.9 0 3.3 1 4 2.4.7-1.4 2.1-2.4 4-2.4 3.1 0 4.8 3 3.4 6.2C19 15.6 12 20 12 20z" stroke-linejoin="round"/></svg>',
  basket: '<svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 9h16l-1.5 9.5a2 2 0 0 1-2 1.5H7.5a2 2 0 0 1-2-1.5L4 9z" stroke-linejoin="round"/><path d="M8 9a4 4 0 0 1 8 0" stroke-linecap="round"/></svg>'
};

/* ==========================================================================
   Nav — mobile toggle + active link
   ========================================================================== */
function initNav() {
  const page = document.body.dataset.page;
  if (page) {
    document.querySelectorAll(`.nav-links a[data-page="${page}"]`).forEach((a) => {
      a.setAttribute("aria-current", "page");
    });
  }

  const toggle = document.querySelector(".nav-toggle");
  const navLinks = document.getElementById("navLinks");
  if (!toggle || !navLinks) return;

  function closeMenu() {
    navLinks.classList.remove("open");
    toggle.setAttribute("aria-expanded", "false");
  }
  function openMenu() {
    navLinks.classList.add("open");
    toggle.setAttribute("aria-expanded", "true");
  }

  toggle.addEventListener("click", () => {
    if (navLinks.classList.contains("open")) closeMenu();
    else openMenu();
  });
  navLinks.querySelectorAll("a").forEach((a) => a.addEventListener("click", closeMenu));
  document.addEventListener("click", (e) => {
    if (!navLinks.classList.contains("open")) return;
    if (navLinks.contains(e.target) || toggle.contains(e.target)) return;
    closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });
  window.addEventListener("resize", () => {
    if (window.innerWidth > 700) closeMenu();
  });
}

/* ==========================================================================
   Toast
   ========================================================================== */
let toastTimer = null;
function showToast(message) {
  let toast = document.querySelector(".toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    document.body.appendChild(toast);
  }
  toast.innerHTML = `${ICONS.check}<span>${escapeHtml(message)}</span>`;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2200);
}

/* ==========================================================================
   Product grid (collection pages)
   ========================================================================== */
/* Whole amounts look exactly as they always did ("$58"); a sale price or
   option with cents shows them ("$49.99") instead of rounding them away. */
function formatPrice(n) {
  if (typeof formatCatalogMoney === "function") return formatCatalogMoney(n, CONFIG.currencySymbol);
  return `${CONFIG.currencySymbol}${n.toFixed(0)}`;
}

/* Item name/description/image come from the editable Google Sheet catalog
   (see js/catalog.js), not just our own code — anything from there must be
   escaped before it lands in innerHTML, same as any other user input. */
const HTML_ESCAPE_MAP = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
};
function escapeHtml(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => HTML_ESCAPE_MAP[c]);
}

/* Any product without a real photo uploaded yet (via admin/Sheet/Supabase)
   shows this same placeholder graphic, rather than a generated icon —
   keeps every "no photo yet" item looking consistent across the site. */
const NO_PHOTO_IMAGE = "images/no-picture.webp";

/* A product can list several photos via `images: [...]` (array, newest
   format) or a single `image` (legacy, still supported). Falls back to the
   shared placeholder when neither is set. Always returns at least one URL. */
function getItemImages(item) {
  if (Array.isArray(item.images) && item.images.length) return item.images.filter(Boolean);
  if (item.image) return [item.image];
  return [NO_PHOTO_IMAGE];
}

function productArtMarkup(item) {
  const images = getItemImages(item);
  const hasPhoto = images[0] !== NO_PHOTO_IMAGE;
  const cls = hasPhoto ? "has-photo" : "no-photo";
  const multiBadge = images.length > 1
    ? `<span class="product-art-count">${ICONS.images}${images.length}</span>`
    : "";
  return `<div class="product-art ${cls}" role="button" tabindex="0" data-art-id="${escapeHtml(item.id)}" aria-label="View photos of ${escapeHtml(item.name)}">
    <img src="${escapeHtml(images[0])}" alt="${hasPhoto ? escapeHtml(item.name) : "No photo yet"}" loading="lazy"/>
    <div class="product-art-zoom-hint">${ICONS.zoom}</div>
    ${multiBadge}
  </div>`;
}

function getAllItemsFlat() {
  if (!window.COLLECTIONS) return [];
  return Object.keys(window.COLLECTIONS).flatMap((key) =>
    window.COLLECTIONS[key].items.map((item) => ({ ...item, _collection: key }))
  );
}

/* Homepage "Best Sellers" preview — there's no real sales/popularity data
   behind this yet, so it picks round-robin across collections (one item
   from each, then a second from each, etc.) up to `limit`, so the preview
   always shows some variety instead of just the first collection's items.
   Reads live from window.COLLECTIONS, so it stays correct automatically
   if products change via the admin page/Sheet/Supabase. */
function getBestSellers(limit) {
  const collections = window.COLLECTIONS || {};
  const keys = Object.keys(collections);
  const picks = [];
  let round = 0;
  while (picks.length < limit) {
    let addedThisRound = false;
    for (const key of keys) {
      const items = collections[key] && collections[key].items;
      if (items && items[round]) {
        picks.push({ ...items[round], _collection: key });
        addedThisRound = true;
        if (picks.length >= limit) break;
      }
    }
    if (!addedThisRound) break;
    round++;
  }
  return picks;
}

function initBestSellers() {
  const grid = document.getElementById("bestSellersGrid");
  if (!grid) return;
  renderItemCards(getBestSellers(6), "bestSellersGrid");
}

/* ----- Product card extras (sale price, sold out, options) -----
   Each helper returns exactly the markup cards always had when a product
   has no sale, no stock limit and no options, so the bundled catalog and
   a database without supabase-migrations/40-products.sql look the same. */
function productCardPriceMarkup(item) {
  if (typeof productPriceHtml === "function") return productPriceHtml(item, formatPrice, escapeHtml);
  return `<span class="price">${formatPrice(item.price)}</span>`;
}

/* "Needs 3 days notice" when the product sets its own minimum notice
   (supabase-migrations/70-checkout-rules.sql); nothing otherwise. */
function productNoticeText(item) {
  const days = item && Number(item.minNoticeDays);
  if (!days || days < 1) return "";
  return `Needs ${days} ${days === 1 ? "day" : "days"} notice`;
}
function productNoticeMarkup(item) {
  const text = productNoticeText(item);
  return text ? `<p class="product-notice">${escapeHtml(text)}</p>` : "";
}

function itemNeedsOptionChoice(item) {
  if (window.AuraColours && AuraColours.itemNeedsColourChoice(item)) return true; // colours are required
  return Array.isArray(item.variants) && item.variants.length > 1;
}

function itemIsSoldOut(item) {
  return typeof isProductSoldOut === "function" && isProductSoldOut(item);
}

function productCardAddButtonMarkup(item) {
  if (itemIsSoldOut(item)) {
    return `<button type="button" class="add-btn is-sold-out" disabled aria-label="${escapeHtml(item.name)} is sold out" data-id="${escapeHtml(item.id)}">${ICONS.cart}</button>`;
  }
  const choose = itemNeedsOptionChoice(item);
  const label = choose ? `Choose options for ${escapeHtml(item.name)}` : `Add ${escapeHtml(item.name)} to cart`;
  return `<button type="button" class="add-btn" aria-label="${label}" data-id="${escapeHtml(item.id)}" data-name="${escapeHtml(item.name)}" data-price="${item.price}" data-collection="${escapeHtml(item._collection)}"${choose ? ' data-choose-options="1"' : ""}>
            ${ICONS.cart}
          </button>`;
}

function productCardStateClass(item) {
  if (itemIsSoldOut(item)) return " is-sold-out";
  if (item.regularPrice && item.regularPrice > item.price) return " is-on-sale";
  return "";
}

function productCardBadgeMarkup(item) {
  if (itemIsSoldOut(item)) return `<span class="product-badge product-badge-soldout">Sold out</span>`;
  if (item.regularPrice && item.regularPrice > item.price) return `<span class="product-badge product-badge-sale">Sale</span>`;
  return "";
}

function renderItemCards(items, gridId) {
  const grid = document.getElementById(gridId || "productGrid");
  if (!grid) return;

  if (!items.length) {
    grid.innerHTML = `<p style="grid-column:1/-1;text-align:center;color:var(--color-fg-faint);padding:var(--space-6) 0;">No items match. Try a different search or category.</p>`;
    return;
  }

  grid.innerHTML = items.map((item) => `
    <article class="product-card${productCardStateClass(item)}" data-edit-key="${String(item.id).startsWith("sb-") ? "product:" + item.id.slice(3) : ""}">
      ${productCardBadgeMarkup(item)}${productArtMarkup(item)}
      <div class="product-body">
        <h3>${escapeHtml(item.name)}</h3>
        ${productNoticeMarkup(item)}
        ${window.AuraColours ? AuraColours.cardStripHtml(item) : ""}
        <div class="product-footer">
          ${productCardPriceMarkup(item)}
          ${productCardAddButtonMarkup(item)}
        </div>
      </div>
    </article>
  `).join("");

  grid.querySelectorAll(".add-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      // Products with several sizes/options: the card can't know which one
      // the customer wants, so open the detail view to choose.
      if (btn.dataset.chooseOptions && typeof openProductDetail === "function") {
        openProductDetail(btn.dataset.id, { trigger: btn, source: "card", history: "push" });
        return;
      }
      const product = {
        id: btn.dataset.id,
        name: btn.dataset.name,
        price: Number(btn.dataset.price),
        collection: btn.dataset.collection
      };
      // A single size/option (or several, without the detail view loaded):
      // add the first one, at its own price.
      const cardItem = items.find((i) => i.id === btn.dataset.id);
      if (cardItem && Array.isArray(cardItem.variants) && cardItem.variants.length && typeof resolveProductOptions === "function") {
        const choice = resolveProductOptions(cardItem, null, []);
        product.variant = choice.variant;
        product.price = choice.unitPrice;
      }
      addToCart(product);
      btn.classList.add("added");
      btn.innerHTML = ICONS.check;
      showToast(`${btn.dataset.name} added to cart`);
      setTimeout(() => {
        btn.classList.remove("added");
        btn.innerHTML = ICONS.cart;
      }, 1400);
    });
  });

  grid.querySelectorAll(".product-art").forEach((art) => {
    const item = items.find((i) => i.id === art.dataset.artId);
    if (!item) return;
    // Product detail hook (js/product-detail.js): when that file is loaded
    // the photo opens the detail view (which has its own zoom); otherwise
    // it falls back to the plain photo lightbox.
    const open = () => (typeof openProductDetail === "function"
      ? openProductDetail(item.id, { trigger: art, source: "card", history: "push" })
      : openLightbox(getItemImages(item), item.name, art));
    art.addEventListener("click", open);
    art.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
  });

  // Product detail hook (js/product-detail.js): linked names + clickable cards.
  if (typeof enhanceProductCards === "function") enhanceProductCards(grid, items);
}

/* Search + category filter + sort drive every shopping page (home and each
   category page alike) from the same full catalog. A category page's filter
   starts pre-set to its own category (via the "selected" option in its
   HTML), but can be widened to browse everything without leaving the page.
   "Most Popular" has no real popularity data behind it yet — it just keeps
   the catalog's natural order, as a reasonable placeholder until there's
   real order/view data to sort by. */
function applyCatalogFilters(resetPage = true) {
  const grid = document.getElementById("productGrid");
  if (!grid) return;

  const searchInput = document.getElementById("productSearch");
  const filterSelect = document.getElementById("productFilter");
  const sortSelect = document.getElementById("productSort");

  const query = searchInput ? searchInput.value.trim().toLowerCase() : "";
  const category = filterSelect ? filterSelect.value : "all";
  const sort = sortSelect ? sortSelect.value : "popular";

  let items = getAllItemsFlat();
  if (category !== "all") items = items.filter((item) => item._collection === category);
  if (query) items = items.filter((item) => item.name.toLowerCase().includes(query));

  if (sort === "price-asc") items = items.slice().sort((a, b) => a.price - b.price);
  else if (sort === "price-desc") items = items.slice().sort((a, b) => b.price - a.price);
  else if (sort === "alpha") items = items.slice().sort((a, b) => a.name.localeCompare(b.name));
  // Default order: each collection already comes featured-first, then in
  // the admin's manual order (sortCatalogItems in js/catalog.js); across
  // collections, lift featured products to the top too. Stable, and a
  // no-op when nothing is featured.
  else items = items.map((item, i) => ({ item, i }))
    .sort((a, b) => (b.item.featured === true) - (a.item.featured === true) || a.i - b.i)
    .map((x) => x.item);

  if (resetPage) catalogPage = 1;
  const totalPages = Math.max(1, Math.ceil(items.length / PRODUCTS_PER_PAGE));
  if (catalogPage > totalPages) catalogPage = totalPages;

  const start = (catalogPage - 1) * PRODUCTS_PER_PAGE;
  renderItemCards(items.slice(start, start + PRODUCTS_PER_PAGE));
  renderPagination(items.length);
}

function renderPagination(totalItems) {
  const el = document.getElementById("productPagination");
  if (!el) return;

  const totalPages = Math.max(1, Math.ceil(totalItems / PRODUCTS_PER_PAGE));
  if (totalPages <= 1) {
    el.innerHTML = "";
    return;
  }

  const pageBtn = (page, label, ariaLabel, extraClass, disabled) =>
    `<button type="button" class="page-btn${extraClass ? " " + extraClass : ""}" data-page="${page}" ${disabled ? "disabled" : ""} aria-label="${ariaLabel}" ${page === catalogPage ? 'aria-current="page"' : ""}>${label}</button>`;

  let html = pageBtn(catalogPage - 1, ICONS.chevronLeft, "Previous page", "page-nav", catalogPage === 1);
  for (let p = 1; p <= totalPages; p++) {
    html += pageBtn(p, String(p), `Page ${p}`, p === catalogPage ? "active" : "", false);
  }
  html += pageBtn(catalogPage + 1, ICONS.chevronRight, "Next page", "page-nav", catalogPage === totalPages);

  el.innerHTML = html;

  el.querySelectorAll(".page-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = Number(btn.dataset.page);
      if (!p || p < 1 || p > totalPages || p === catalogPage) return;
      catalogPage = p;
      applyCatalogFilters(false);
      const grid = document.getElementById("productGrid");
      if (grid) grid.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

/* Native <select> dropdown popups can't be styled (rounded corners, custom
   colors, etc.) in any browser — that list is rendered by the OS, not the
   page. To get a rounded dropdown, each select is progressively enhanced
   with a custom button + list built from its <option>s; the original
   <select> stays in the DOM (visually hidden) so existing code that reads
   `select.value` / listens for "change" keeps working unmodified. */
function enhanceSelect(select) {
  if (select.dataset.enhanced) return;
  select.dataset.enhanced = "true";

  const wrapper = document.createElement("div");
  wrapper.className = "custom-select";
  select.parentNode.insertBefore(wrapper, select);
  wrapper.appendChild(select);

  select.classList.add("custom-select-native");
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const button = document.createElement("button");
  button.type = "button";
  button.className = "custom-select-btn";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = `<span class="custom-select-label"></span><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const label = button.querySelector(".custom-select-label");

  const list = document.createElement("ul");
  list.className = "custom-select-list";
  list.setAttribute("role", "listbox");
  list.hidden = true;

  /* Each <li> is a roving-tabindex option: exactly one of them is
     tabbable (tabIndex 0) at a time — the rest are -1 — and arrow
     keys move that single "current" stop among them. Before this,
     the only way to change the value with a keyboard was through the
     real <select>, which is tabindex=-1 + aria-hidden and therefore
     completely unreachable — opening the dropdown worked, but nothing
     inside it was operable without a mouse. */
  function choose(value) {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    sync();
    close();
    button.focus();
  }

  const options = Array.from(select.options).map((opt) => {
    const li = document.createElement("li");
    li.className = "custom-select-option";
    li.setAttribute("role", "option");
    li.tabIndex = -1;
    li.dataset.value = opt.value;
    li.textContent = opt.textContent;
    li.addEventListener("click", () => choose(opt.value));
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        choose(opt.value);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveFocus(-1);
      } else if (e.key === "Home") {
        e.preventDefault();
        focusOptionAt(0);
      } else if (e.key === "End") {
        e.preventDefault();
        focusOptionAt(options.length - 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        close();
        button.focus();
      } else if (e.key === "Tab") {
        close();
      }
    });
    list.appendChild(li);
    return li;
  });

  function focusOptionAt(index) {
    if (index < 0 || index >= options.length) return;
    options.forEach((li) => { li.tabIndex = -1; });
    options[index].tabIndex = 0;
    options[index].focus();
  }
  function moveFocus(delta) {
    const current = options.findIndex((li) => li.tabIndex === 0);
    const base = current === -1 ? 0 : current;
    focusOptionAt(Math.min(options.length - 1, Math.max(0, base + delta)));
  }

  function sync() {
    const selected = select.options[select.selectedIndex];
    label.textContent = selected ? selected.textContent : "";
    options.forEach((li) => {
      const isSelected = li.dataset.value === select.value;
      li.classList.toggle("selected", isSelected);
      li.setAttribute("aria-selected", String(isSelected));
    });
  }
  function open() {
    list.hidden = false;
    button.setAttribute("aria-expanded", "true");
    wrapper.classList.add("open");
    const selectedIndex = options.findIndex((li) => li.dataset.value === select.value);
    focusOptionAt(selectedIndex >= 0 ? selectedIndex : 0);
  }
  function close() {
    list.hidden = true;
    button.setAttribute("aria-expanded", "false");
    wrapper.classList.remove("open");
  }

  button.addEventListener("click", () => (list.hidden ? open() : close()));
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && list.hidden) {
      e.preventDefault();
      open();
    }
  });
  document.addEventListener("click", (e) => {
    if (!wrapper.contains(e.target)) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });

  sync();
  wrapper.appendChild(button);
  wrapper.appendChild(list);
}

function initCustomSelects() {
  document.querySelectorAll("select.filter-select").forEach(enhanceSelect);
}

function initCatalogControls() {
  const grid = document.getElementById("productGrid");
  if (!grid) return;

  const searchInput = document.getElementById("productSearch");
  const filterSelect = document.getElementById("productFilter");
  const sortSelect = document.getElementById("productSort");

  if (searchInput) {
    let searchDebounceTimer = null;
    searchInput.addEventListener("input", () => {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => applyCatalogFilters(true), 180);
    });
  }
  if (filterSelect) filterSelect.addEventListener("change", () => applyCatalogFilters(true));
  if (sortSelect) sortSelect.addEventListener("change", () => applyCatalogFilters(true));

  applyCatalogFilters(true);
}

/* ==========================================================================
   Cart — localStorage-backed
   ========================================================================== */
const CART_KEY = "auraBalloonCart";

function getCart() {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY)) || [];
  } catch (e) {
    return [];
  }
}

function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateCartBadge();
  // js/checkout-rules.js re-works the minimum-notice message on this.
  try { window.dispatchEvent(new Event("aura-cart-changed")); } catch (e) { /* old browser */ }
}

/* Cart line format (localStorage "auraBalloonCart"; orders are built from it):
     { id, name, price, collection, qty,
       variant?: { name, price },          chosen size/option
       addons?:  [{ name, price }, ...],   ticked extras
       colors?:  [{ name, hex }, ...],     chosen balloon colours (js/colours.js)
       colour_note?: "text",               customer's own colour wording
       key? }                              only on lines with options
   `price` is the UNIT price the customer pays: the variant's price (or the
   product's sale-aware price) plus every add-on. The same product with
   different options is a separate line, told apart by `key`; plain lines
   (and every cart saved before options existed) have no key and are
   identified by `id`, exactly as before. */
function cartLineKey(line) {
  return (line && line.key) || (line && line.id);
}

function cartOptionsKey(product) {
  const parts = [];
  if (product.variant && product.variant.name) parts.push("v:" + product.variant.name);
  (Array.isArray(product.addons) ? product.addons : []).map((a) => a.name).sort().forEach((name) => parts.push("a:" + name));
  // Balloon colours (js/colours.js): a different colour set is a different line.
  if (window.AuraColours) AuraColours.keyParts(product).forEach((part) => parts.push(part));
  return parts.length ? `${product.id}::${parts.join("|")}` : null;
}

/* "Large, + Helium top-up" — empty for a plain line. */
function cartLineOptionsText(line) {
  const parts = [];
  if (line.variant && line.variant.name) parts.push(line.variant.name);
  (Array.isArray(line.addons) ? line.addons : []).forEach((a) => { if (a && a.name) parts.push(`+ ${a.name}`); });
  return parts.join(", ");
}

/* Product name plus its options, for order summaries: "Arch [Large, + Helium]".
   Chosen colours are included ("Colours: Blush / Gold") unless withoutColours
   is set (the cart and order summary show them as swatches instead). */
function cartLineLabel(line, withoutColours) {
  const parts = [];
  const opts = cartLineOptionsText(line);
  if (opts) parts.push(opts);
  const colourText = !withoutColours && window.AuraColours ? AuraColours.lineSummaryText(line) : "";
  if (colourText) parts.push(colourText);
  return parts.length ? `${line.name} [${parts.join(", ")}]` : line.name;
}

/* qty and source are optional (the product detail view passes both, e.g.
   3 units from "detail"); a plain card button still adds one. A product
   with options also passes product.variant / product.addons, with
   product.price already including them (resolveProductOptions in
   js/catalog.js). */
function addToCart(product, qty, source) {
  const units = Math.max(1, Math.floor(Number(qty)) || 1);
  const cart = getCart();
  const line = { ...product };
  const key = cartOptionsKey(line);
  if (key) line.key = key;
  else { delete line.key; delete line.variant; delete line.addons; delete line.colors; delete line.colour_note; }
  if (Array.isArray(line.addons) && !line.addons.length) delete line.addons;
  if (Array.isArray(line.colors) && !line.colors.length) delete line.colors;
  if (!line.colour_note) delete line.colour_note;
  const existing = cart.find((l) => cartLineKey(l) === cartLineKey(line));
  if (existing) {
    existing.qty += units;
  } else {
    cart.push({ ...line, qty: units });
  }
  saveCart(cart);
  renderCartDrawer();
  const metadata = { productId: product.id, name: product.name, collection: product.collection };
  if (line.variant) metadata.variant = line.variant.name;
  if (units > 1) metadata.qty = units;
  if (source) metadata.source = source;
  trackEvent("add_to_cart", metadata);
}

/* `key` is cartLineKey(line) — just the product id for a plain line. */
function setQty(key, qty) {
  let cart = getCart();
  if (qty <= 0) {
    cart = cart.filter((line) => cartLineKey(line) !== key);
  } else {
    const line = cart.find((l) => cartLineKey(l) === key);
    if (line) {
      // Limited stock (admin "Stock" field): don't let the cart go past it.
      const item = findItemById(line.id);
      if (item && typeof item.stock === "number" && item.stock > 0 && qty > item.stock) {
        qty = item.stock;
        showToast(`Only ${item.stock} available`);
      }
      line.qty = qty;
    }
  }
  saveCart(cart);
  renderCartDrawer();
}

function removeFromCart(key) {
  const cart = getCart().filter((line) => cartLineKey(line) !== key);
  saveCart(cart);
  renderCartDrawer();
}

function cartTotal(cart) {
  const total = cart.reduce((sum, line) => sum + line.price * line.qty, 0);
  return Math.round(total * 100) / 100;
}

/* Cart totals with the checkout rules applied (delivery fee, tax): the one
   place the cart drawer, the checkout summary and the saved order get their
   numbers. Without js/checkout-rules.js, or with no rules set, it is just
   the items total. See js/pricing.js and docs/checkout-rules.md. */
function cartTotals(cart) {
  if (window.AuraCheckout) {
    try { return window.AuraCheckout.totals(cart); } catch (e) { /* fall back to the plain total */ }
  }
  const sub = cartTotal(cart);
  return { subtotal: sub, deliveryFee: 0, taxAmount: 0, total: sub, taxIncluded: false, taxMode: "none", taxRate: 0, area: null, feeFree: false, taxName: "Tax", feePending: false, hasRules: false };
}

/* The extra lines under the items total: delivery, tax, final total.
   Empty when no rule applies, so an unconfigured shop sees what it always
   did. `pendingText` is what the delivery line says before a postal code. */
function cartTotalsRows(t, pendingText) {
  if (!t.hasRules) return [];
  const money = window.AuraPricing.formatMoney;
  const rows = [];
  if (t.area && (t.feeFree || t.deliveryFee > 0)) {
    rows.push({ label: `Delivery to ${t.area.fsa}`, value: t.feeFree ? "Free" : money(t.deliveryFee) });
  } else if (t.feePending) {
    rows.push({ label: "Delivery", value: pendingText, muted: true });
  }
  if (t.taxMode === "added" && t.taxAmount > 0) rows.push({ label: t.taxName, value: money(t.taxAmount) });
  rows.push({ label: "Total", value: money(t.total), total: true });
  if (t.taxIncluded) rows.push({ label: `Includes ${t.taxName}`, value: money(t.taxAmount), muted: true });
  return rows;
}

function cartCount(cart) {
  return cart.reduce((sum, line) => sum + line.qty, 0);
}

function updateCartBadge() {
  const badge = document.querySelector(".cart-count");
  if (!badge) return;
  const count = cartCount(getCart());
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

function collectionLabel(slug) {
  return (window.COLLECTIONS && window.COLLECTIONS[slug] && window.COLLECTIONS[slug].title) || slug;
}

function renderCartDrawer() {
  const list = document.getElementById("cartItems");
  const subtotalEl = document.getElementById("cartSubtotal");
  if (!list) return;
  const cart = getCart();

  if (cart.length === 0) {
    list.innerHTML = `
      <div class="cart-empty">
        <img src="images/cart-empty-icon.webp" width="154" height="144" alt="" aria-hidden="true" data-edit-key="cart-empty-icon" data-edit-type="block"/>
        <p data-edit-key="cart-empty-heading" data-edit-type="text">Your cart is empty.</p>
        <p style="font-size:0.85rem;" data-edit-key="cart-empty-subtext" data-edit-type="text">Browse a collection and add a few favorites.</p>
      </div>`;
  } else {
    list.innerHTML = cart.map((line) => `
      <div class="cart-line" data-id="${escapeHtml(line.id)}" data-key="${escapeHtml(cartLineKey(line))}">
        <div class="cart-line-art"></div>
        <div class="cart-line-body">
          <h4>${escapeHtml(line.name)}</h4>
          <div class="cart-line-collection">${escapeHtml(collectionLabel(line.collection))}</div>
          ${cartLineOptionsText(line) ? `<div class="cart-line-options">${escapeHtml(cartLineOptionsText(line))}</div>` : ""}
          ${window.AuraColours ? AuraColours.lineColoursHtml(line) : ""}
          <div class="cart-line-row">
            <div class="qty-control">
              <button type="button" class="qty-minus" aria-label="Decrease quantity">${ICONS.minus}</button>
              <span>${line.qty}</span>
              <button type="button" class="qty-plus" aria-label="Increase quantity">${ICONS.plus}</button>
            </div>
            <span class="cart-line-price">${formatPrice(line.price * line.qty)}</span>
          </div>
          <button type="button" class="remove-btn">Remove</button>
        </div>
      </div>
    `).join("");

    // Give each cart line its photo, or the shared "no photo yet" placeholder.
    list.querySelectorAll(".cart-line").forEach((el) => {
      const id = el.dataset.id;
      const key = el.dataset.key;
      const item = findItemById(id);
      const art = el.querySelector(".cart-line-art");
      const src = (item && item.image) || NO_PHOTO_IMAGE;
      art.innerHTML = `<img src="${escapeHtml(src)}" alt=""/>`;

      el.querySelector(".qty-minus").addEventListener("click", () => {
        const line = cart.find((l) => cartLineKey(l) === key);
        if (line) setQty(key, line.qty - 1);
      });
      el.querySelector(".qty-plus").addEventListener("click", () => {
        const line = cart.find((l) => cartLineKey(l) === key);
        if (line) setQty(key, line.qty + 1);
      });
      el.querySelector(".remove-btn").addEventListener("click", () => removeFromCart(key));
    });
  }

  const totals = cartTotals(cart);
  const extraRows = cart.length ? cartTotalsRows(totals, "Added at checkout") : [];
  if (subtotalEl) subtotalEl.textContent = extraRows.length ? window.AuraPricing.formatMoney(totals.subtotal) : formatPrice(cartTotal(cart));
  renderCartTotalsExtra(subtotalEl, extraRows);
  updateCartBadge();
}

/* Delivery / tax / total lines under the drawer's Subtotal. The container
   is created here so the 11 page templates need no change. */
function renderCartTotalsExtra(subtotalEl, rows) {
  const subtotalRow = subtotalEl && subtotalEl.closest(".drawer-subtotal");
  if (!subtotalRow) return;
  let box = document.getElementById("cartTotalsExtra");
  if (!box) {
    box = document.createElement("div");
    box.id = "cartTotalsExtra";
    box.className = "drawer-totals";
    box.setAttribute("aria-live", "polite");
    subtotalRow.insertAdjacentElement("afterend", box);
  }
  box.hidden = !rows.length;
  box.innerHTML = rows.map((r) => `<div class="drawer-totals-row${r.total ? " is-total" : ""}${r.muted ? " is-muted" : ""}"><span>${escapeHtml(r.label)}</span><span>${escapeHtml(r.value)}</span></div>`).join("");
}

/* Cached id -> item lookup, rebuilt whenever window.COLLECTIONS is a
   different object than the one the cache was built from (it gets
   reassigned wholesale after a Supabase/live catalog load — see
   js/catalog.js and js/supabase-catalog.js — so a reference check is
   enough to know the cache is stale, without those files needing to know
   about this cache at all). */
let itemsByIdCache = null;
let itemsByIdCacheSource = null;

function getItemsByIdMap() {
  if (itemsByIdCache && itemsByIdCacheSource === window.COLLECTIONS) return itemsByIdCache;
  const map = new Map();
  if (window.COLLECTIONS) {
    for (const slug in window.COLLECTIONS) {
      for (const item of window.COLLECTIONS[slug].items) map.set(item.id, item);
    }
  }
  itemsByIdCache = map;
  itemsByIdCacheSource = window.COLLECTIONS;
  return map;
}

function findItemById(id) {
  return getItemsByIdMap().get(id) || null;
}

/* ==========================================================================
   Overlay focus management — shared by the cart drawer, checkout modal
   and photo lightbox. Each is opened/closed in its own function below,
   but all three need the same three things: move focus in on open, trap
   Tab/Shift+Tab inside while open (so the page behind it isn't reachable
   by keyboard), and put focus back on whatever opened it when it closes.
   A stack (not a single slot) because the checkout modal can open while
   the cart drawer is still open behind it — closing the modal should
   return focus to the "Checkout" button inside the still-open drawer,
   not wherever focus was before the drawer itself was opened.
   ========================================================================== */
const overlayStack = [];

function getFocusableIn(container) {
  const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll(selector)).filter((el) => el.offsetParent !== null);
}

/* Recomputes aria-hidden over everything that ISN'T the current topmost
   overlay: nav/main/footer, plus any OTHER overlay still in the stack
   beneath the top one — e.g. the cart drawer, left open behind the
   checkout modal once it opens on top of it. Re-run on every push/pop
   (not just the 0-to-1/1-to-0 transition) since a second overlay opening
   needs to additionally hide the first overlay's own container, which
   hiding only nav/main/footer never covered. */
function syncBackgroundHiddenFromAT() {
  const hideLandmarks = overlayStack.length > 0;
  document.querySelectorAll("body > nav, body > main, body > footer").forEach((el) => {
    if (hideLandmarks) el.setAttribute("aria-hidden", "true");
    else el.removeAttribute("aria-hidden");
  });
  overlayStack.forEach((entry, i) => {
    const isTop = i === overlayStack.length - 1;
    if (isTop) entry.container.removeAttribute("aria-hidden");
    else entry.container.setAttribute("aria-hidden", "true");
  });
}

function openOverlay(container, trigger, closeFn) {
  overlayStack.push({ container, trigger: trigger || document.activeElement, close: closeFn });
  syncBackgroundHiddenFromAT();
}
function closeOverlay(container) {
  const index = overlayStack.findIndex((entry) => entry.container === container);
  if (index === -1) return;
  const [entry] = overlayStack.splice(index, 1);
  container.removeAttribute("aria-hidden"); // don't leave a stale aria-hidden if this container reopens later
  syncBackgroundHiddenFromAT();
  if (entry.trigger && typeof entry.trigger.focus === "function" && document.body.contains(entry.trigger)) {
    entry.trigger.focus();
  }
}

/* Single document-level Tab/Escape listener (rather than one per modal)
   that always acts on whichever overlay is topmost on the stack — Tab
   traps focus inside it, Escape closes just that one (e.g. closing the
   checkout modal with Escape leaves the cart drawer open behind it). */
document.addEventListener("keydown", (e) => {
  if (!overlayStack.length) return;
  const top = overlayStack[overlayStack.length - 1];
  if (e.key === "Escape") {
    if (typeof top.close === "function") top.close();
    return;
  }
  if (e.key !== "Tab") return;
  const focusable = getFocusableIn(top.container);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

/* ==========================================================================
   Cart drawer + checkout modal open/close
   ========================================================================== */
function initCartUI() {
  const scrim = document.getElementById("scrim");
  const drawer = document.getElementById("cartDrawer");
  const openBtn = document.querySelector(".cart-btn");
  const closeBtn = document.getElementById("closeCart");
  const checkoutBtn = document.getElementById("checkoutBtn");

  function openCart(trigger) {
    if (window.AuraCheckout) window.AuraCheckout.ensureLoaded(true); // tax / delivery fee rules
    drawer.classList.add("open");
    scrim.classList.add("visible");
    document.body.style.overflow = "hidden";
    openOverlay(drawer, trigger, closeCart);
    if (closeBtn) closeBtn.focus();
  }
  function closeCart() {
    if (!drawer.classList.contains("open")) return;
    drawer.classList.remove("open");
    if (!document.getElementById("checkoutModal").classList.contains("open")) {
      scrim.classList.remove("visible");
      document.body.style.overflow = "";
    }
    closeOverlay(drawer);
  }

  if (openBtn) openBtn.addEventListener("click", () => { renderCartDrawer(); openCart(openBtn); trackEvent("cart_opened"); });
  if (closeBtn) closeBtn.addEventListener("click", closeCart);
  if (scrim) scrim.addEventListener("click", () => {
    closeCart();
    closeCheckoutModal();
  });
  if (checkoutBtn) checkoutBtn.addEventListener("click", () => {
    if (getCart().length === 0) {
      showToast("Add something to your cart first");
      return;
    }
    openCheckoutModal(checkoutBtn);
    trackEvent("checkout_started", { cartItemCount: getCart().length, cartTotal: cartTotal(getCart()) });
  });

  renderCartDrawer();
}

/* ==========================================================================
   Checkout modal
   ========================================================================== */
/* Gives an order the reference shown to the customer and saves it with
   the order (prefixed onto `summary`, which the admin Orders list and CSV
   export already show), so a quoted reference can actually be looked up.
   Random rather than clock-derived: 6 chars from a 32-symbol alphabet is
   ~1 billion values (256 is a multiple of 32, so no modulo bias), where
   the old last-6-digits-of-Date.now() repeated every ~17 minutes. */
function attachOrderRef(payload) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I to misread
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const ref = "AUR-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  payload.summary = `Ref: ${ref}\n${payload.summary || ""}`;
  payload.public_token = newOrderToken();
  return ref;
}

/* ----- Customer order link (order.html?t=<token>) -----
   The browser makes the token and sends it with the order; the database
   only ever hands the order back to whoever holds it (see
   supabase-migrations/100-order-link.sql). Kept in this browser too, so
   the customer can find their order again ("My order" in the footer). */
const ORDER_LINK_STORAGE_KEY = "aura-last-order";
const ORDER_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function newOrderToken() {
  try {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  } catch (e) {
    return "";
  }
}

function orderLinkUrl(token) {
  return new URL(`order.html?t=${encodeURIComponent(token)}`, location.href).href;
}

function storedOrderLink() {
  try {
    const saved = JSON.parse(localStorage.getItem(ORDER_LINK_STORAGE_KEY) || "null");
    return saved && ORDER_TOKEN_RE.test(saved.t || "") ? saved : null;
  } catch (e) {
    return null;
  }
}

/* Success view: adds "Track your order" with the link and a Copy button
   under the order reference, and remembers the link. Does nothing without
   a token (the database didn't have the column, so the order went in
   without one). */
function showOrderLink(token, ref, afterEl) {
  if (!afterEl || !ORDER_TOKEN_RE.test(token || "")) return;
  try { localStorage.setItem(ORDER_LINK_STORAGE_KEY, JSON.stringify({ t: token, ref, at: Date.now() })); } catch (e) { /* private mode */ }
  const url = orderLinkUrl(token);
  let box = afterEl.parentNode.querySelector(".order-link-box");
  if (!box) {
    box = document.createElement("div");
    box.className = "order-link-box";
    afterEl.insertAdjacentElement("afterend", box);
  }
  box.innerHTML = `<p class="order-link-title">Track your order</p>
    <p class="order-link-note">Save this link to check your order status, items and balance any time.</p>
    <a class="order-link-url" href="${escapeHtml(url)}"></a>
    <button type="button" class="btn btn-outline order-link-copy">Copy link</button>`;
  box.querySelector(".order-link-url").textContent = url;
  box.querySelector(".order-link-copy").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    let copied = false;
    try { await navigator.clipboard.writeText(url); copied = true; } catch (err) { /* fall through */ }
    btn.textContent = copied ? "Link copied" : "Press and hold the link to copy it";
  });
  initMyOrderLink();
}

/* Footer "My order" link, only when this browser has placed an order. */
function initMyOrderLink() {
  const saved = storedOrderLink();
  if (!saved || document.querySelector(".footer-my-order")) return;
  const anchor = document.querySelector('.footer-links a[href="about.html"]');
  if (!anchor || !anchor.parentNode || !anchor.parentNode.parentNode) return;
  const li = document.createElement("li");
  li.className = "footer-my-order";
  const a = document.createElement("a");
  a.href = orderLinkUrl(saved.t);
  a.textContent = "My order";
  li.appendChild(a);
  anchor.parentNode.parentNode.appendChild(li);
}

function buildOrderPayload(form) {
  const cart = getCart();
  // Items, then the checkout rules (delivery fee, tax) in that order.
  const totals = cartTotals(cart);
  const ruleLines = cartTotalsRows(totals, "").filter((r) => r.label !== "Delivery").map((r) => `${r.label}: ${r.value}`);
  const summary = cart.map((l) => `${l.qty} x ${cartLineLabel(l)} (${collectionLabel(l.collection)}) - ${formatPrice(l.price * l.qty)}`).concat(ruleLines).join("\n");
  // The postal code has its own field (delivery-area check) but the orders
  // table only has `address` — append it there unless it's already in it.
  const street = form.address.value.trim();
  const postal = form.postal ? form.postal.value.trim().toUpperCase() : "";
  const hasPostal = postal && street.toUpperCase().replace(/\s/g, "").includes(postal.replace(/\s/g, ""));
  const date = form.date.value.trim();
  const payload = {
    kind: "checkout",
    name: form.name.value.trim(),
    phone: form.phone.value.trim(),
    email: form.email.value.trim(),
    address: postal && !hasPostal ? `${street}, ${postal}` : street,
    date,
    notes: form.notes.value.trim(),
    colour_notes: window.AuraColours ? AuraColours.checkoutColourNotes(form) : "",
    summary,
    total: formatPrice(totals.total),
    // Structured copies for the admin Orders tab (orders v2 columns).
    items: orderItemsFromCart(cart),
    total_amount: totals.total,
    event_on: isoDateOrNull(date),
    fulfillment: "delivery"
  };
  // Checkout rules (supabase-migrations/70-checkout-rules.sql): total_amount
  // above stays the FINAL total; these show how it was made up. Only sent
  // when a delivery fee, tax or area applies, so a shop that has not turned
  // the rules on (or run the SQL) never touches the new columns.
  if (totals.deliveryFee > 0 || totals.taxAmount > 0 || (totals.area && totals.area.fee > 0)) {
    payload.subtotal = totals.subtotal;
    payload.delivery_fee = totals.deliveryFee;
    payload.tax_amount = totals.taxAmount;
    payload.delivery_area = totals.area ? totals.area.fsa : null;
  }
  return payload;
}

/* 'YYYY-MM-DD' from a date input, or null for anything else. */
function isoDateOrNull(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").trim()) ? String(value).trim() : null;
}

/* orders.items: each cart line as-is plus the normalized keys the admin
   reads — {product_id, name, qty, unit_price, line_total, variant?,
   addons?: [{name, price}], image_url?}. A line can set unit_price /
   line_total itself (e.g. when add-ons change the price); otherwise they
   come from price x qty. If the lines are unusually large (long
   descriptions etc.) only the normalized keys are kept, so the order
   stays under the database's size cap. */
function orderItemsFromCart(cart) {
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : (isFinite(Number(v)) && v !== "" && v != null ? Number(v) : null));
  const normalized = cart.map((line) => {
    const qty = num(line.qty) || 1;
    const unit = num(line.unit_price) != null ? num(line.unit_price) : (num(line.price) || 0);
    const total = num(line.line_total) != null ? num(line.line_total) : unit * qty;
    const image = line.image_url || line.image || (Array.isArray(line.images) && line.images[0]) || undefined;
    const keys = {
      product_id: line.product_id != null ? line.product_id : line.id,
      name: line.name || "",
      qty,
      unit_price: Math.round(unit * 100) / 100,
      line_total: Math.round(total * 100) / 100
    };
    if (line.variant != null && line.variant !== "") keys.variant = line.variant;
    if (Array.isArray(line.addons) && line.addons.length) keys.addons = line.addons;
    if (Array.isArray(line.colors) && line.colors.length) keys.colors = line.colors;
    if (line.colour_note) keys.colour_note = String(line.colour_note).slice(0, 300);
    if (typeof image === "string" && image) keys.image_url = image;
    return { full: { ...line, ...keys }, keys };
  });
  const full = normalized.map((n) => n.full);
  try {
    if (JSON.stringify(full).length <= 40000) return full;
  } catch (e) { /* fall through to the slim version */ }
  return normalized.map((n) => n.keys);
}

/* Shared by every form's validation (checkout form here, custom-order form
   below) so the email check only lives in one place. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* Shared field-validation loop. `rules` is an array of
   [fieldName, testFn, errorMessage] tuples; for each one, runs testFn
   against the trimmed field value, and on failure sets aria-invalid on the
   input plus fills the textContent of the element at
   `${errorIdPrefix}${fieldName}` — on success clears both. Different forms
   use different error-element id prefixes (checkout uses "error-", the
   custom-order form uses "co-error-"), hence the parameter. Returns true
   only if every rule passed. */
function runFieldValidation(form, rules, errorIdPrefix) {
  let valid = true;
  let firstInvalid = null;
  const formName = errorIdPrefix === "co-error-" ? "custom_order" : "checkout";
  rules.forEach(([field, test, message]) => {
    const input = form[field];
    const errorEl = document.getElementById(`${errorIdPrefix}${field}`);
    const value = input.value.trim();
    if (!test(value)) {
      if (errorEl) errorEl.textContent = message;
      input.setAttribute("aria-invalid", "true");
      valid = false;
      if (!firstInvalid) firstInvalid = input;
      trackEvent(`${formName}_field_error`, { field });
    } else {
      if (errorEl) errorEl.textContent = "";
      input.removeAttribute("aria-invalid");
    }
  });
  // Without this, focus stays on the submit button — on the custom-order
  // page and the phone checkout the errors are scrolled out of view, so
  // pressing submit looks like nothing happened. Focusing the first bad
  // field scrolls it into view and lets a screen reader announce it.
  if (firstInvalid) {
    // Center it rather than relying on focus()'s minimal scroll, which can
    // leave the field tucked under the sticky nav.
    firstInvalid.scrollIntoView({ block: "center" });
    firstInvalid.focus({ preventScroll: true });
  }
  return valid;
}

/* Order guards — business rules that can stop an otherwise-valid order
   (a fully booked date, an address outside the delivery area). Each
   feature lives in its own file (js/availability.js, js/delivery-area.js)
   and registers itself here:

     window.ORDER_GUARDS.push(async ({ form, kind }) => {
       // kind is "checkout" or "custom_order"
       return null;                                  // order may proceed
       return { field: "date", message: "..." };     // block it
     });

   `field` is the form control's name. Its error element
   (`${errorPrefix}${field}`) shows the message if one exists, otherwise
   the form-level error area does. A guard that throws is treated as
   passing — a bug or network failure in a guard must never stop a real
   customer from ordering. */
window.ORDER_GUARDS = window.ORDER_GUARDS || [];

async function runOrderGuards(form, kind, errorPrefix, formErrorId) {
  const formErrorEl = document.getElementById(formErrorId);
  // Run all guards at once: they're independent, and each has its own
  // network timeout, so running them one after another would make a
  // customer on a slow connection wait for every timeout in turn. The
  // first problem in registration order is the one reported.
  const outcomes = await Promise.allSettled(
    // .then() so even a guard that throws synchronously becomes a rejection
    window.ORDER_GUARDS.map((guard) => Promise.resolve().then(() => guard({ form, kind })))
  );
  for (const outcome of outcomes) {
    if (outcome.status === "rejected") {
      console.error("Order guard failed; letting the order through", outcome.reason);
      continue;
    }
    const problem = outcome.value;
    if (!problem) continue;
    const input = problem.field ? form.elements[problem.field] : null;
    const fieldErrorEl = problem.field ? document.getElementById(`${errorPrefix}${problem.field}`) : null;
    if (fieldErrorEl) fieldErrorEl.textContent = problem.message;
    else if (formErrorEl) formErrorEl.textContent = problem.message;
    if (input && typeof input.focus === "function") {
      if (input.setAttribute) input.setAttribute("aria-invalid", "true");
      input.scrollIntoView({ block: "center" });
      input.focus({ preventScroll: true });
    }
    trackEvent(`${kind}_field_error`, { field: problem.field || "order", guard: true });
    return false;
  }
  if (formErrorEl) formErrorEl.textContent = "";
  return true;
}

function validateCheckoutForm(form) {
  const rules = [
    ["name", (v) => v.length > 1, "Please enter your name."],
    ["phone", (v) => v.length >= 7, "Please enter a valid phone number."],
    ["email", (v) => EMAIL_RE.test(v), "Please enter a valid email."],
    ["address", (v) => v.length > 4, "Please enter a delivery/event address."]
  ];
  return runFieldValidation(form, rules, "error-");
}

/* The database's spam limits ("Spam limits" in supabase-setup.sql) reject an order
   with a recognisable message: "rate_limited" when one connection (or the
   whole site) has sent too many orders recently, "order_field_too_long" when
   a field is over its length cap. Both get a friendly explanation; anything
   else (offline, server down) falls back to the caller's generic message. */
function orderSubmitErrorMessage(err, fallback) {
  const message = String((err && err.message) || "");
  if (message.includes("rate_limited")) {
    return "We've received several orders from you in a short time. Please wait a few minutes, or message us on WhatsApp.";
  }
  if (message.includes("order_notice_required")) {
    return "That date is sooner than we can take this order. Please choose a later date, or message us on WhatsApp.";
  }
  if (message.includes("order_field_too_long")) {
    return "Part of your order is longer than we can accept. Please shorten your notes or details and try again, or message us on WhatsApp.";
  }
  return fallback;
}

/* Session traffic source for orders.source: analytics.js's answer when that
   file is on the page (so Analytics lines up), else js/order-source.js. */
function orderTrafficSource() {
  try {
    if (typeof analyticsSessionTrafficSource === "function") return String(analyticsSessionTrafficSource() || "");
    if (window.OrderSource) return String(window.OrderSource.get() || "");
  } catch (e) { /* never block an order */ }
  return "";
}

async function submitOrder(payload) {
  const client = typeof getSupabaseClient === "function" ? getSupabaseClient() : null;
  if (client) {
    const { kind, name, phone, email, address, date, notes, summary, total } = payload;
    const row = {
      kind: kind || "checkout",
      name, phone, email, address,
      event_date: date,
      notes, summary, total
    };
    // Orders v2 columns (supabase-migrations/10-orders-v2.sql). Dropped and
    // the order resent the old way if the database doesn't have them yet.
    const V2_COLUMNS = ["items", "total_amount", "event_on", "event_time", "fulfillment", "source"];
    const v2 = {
      items: Array.isArray(payload.items) ? payload.items : [],
      total_amount: typeof payload.total_amount === "number" && isFinite(payload.total_amount) ? payload.total_amount : null,
      event_on: payload.event_on || null,
      event_time: payload.event_time || "",
      fulfillment: payload.fulfillment === "pickup" ? "pickup" : "delivery",
      source: orderTrafficSource()
    };
    Object.assign(row, v2);
    // Checkout rules columns (supabase-migrations/70-checkout-rules.sql), only
    // present on the payload when a delivery fee or tax applied. Dropped and
    // the order resent without them if the database doesn't have them yet.
    const RULE_COLUMNS = ["subtotal", "delivery_fee", "tax_amount", "delivery_area"];
    RULE_COLUMNS.forEach((c) => { if (payload[c] !== undefined) row[c] = payload[c]; });
    // Inspiration photo paths (js/order-uploads.js). Only sent when there
    // are some, so orders keep working on a database without the column.
    const photos = Array.isArray(payload.attachments) ? payload.attachments : [];
    if (photos.length) row.attachments = photos;
    // Customer's overall colour note (supabase-migrations/120-colours.sql).
    // Only sent when filled in; if the column is missing the note moves into
    // the summary text instead, so it is never lost.
    const colourNotes = String(payload.colour_notes || "").trim().slice(0, 500);
    if (colourNotes) row.colour_notes = colourNotes;
    // Customer order link token (supabase-migrations/100-order-link.sql).
    if (payload.public_token) row.public_token = payload.public_token;
    const isV2ColumnError = (err) => {
      const msg = String((err && err.message) || "");
      return Boolean(err) && (err.code === "PGRST204" || err.code === "42703" || /column/i.test(msg))
        && V2_COLUMNS.some((c) => msg.includes(c));
    };
    let { error } = await client.from("orders").insert(row);
    const isRuleColumnError = (err) => {
      const msg = String((err && err.message) || "");
      return Boolean(err) && (err.code === "PGRST204" || err.code === "42703" || /column/i.test(msg))
        && RULE_COLUMNS.some((c) => msg.includes(c));
    };
    // At most one retry per problem: colour notes, the order link token, the checkout-rules
    // columns, missing v2 columns, then photos.
    for (let attempt = 0; error && attempt < 6; attempt++) {
      if ("colour_notes" in row && /colour_notes/.test(String(error.message || ""))) {
        console.warn("[Balloons by Tea] Database doesn't have orders.colour_notes yet; keeping the colour note in the summary.");
        row.summary = `${row.summary || ""}\nColour notes: ${colourNotes.replace(/\s*\n\s*/g, " ")}`;
        delete row.colour_notes;
      } else if ("public_token" in row && /public_token/.test(error.message || "")) {
        // The link column isn't there yet (or the token clashed): send the
        // order without a link rather than lose it.
        console.warn("[Balloons by Tea] Database doesn't have order links yet; sending the order without one.");
        delete row.public_token;
        payload.public_token = "";
      } else if (RULE_COLUMNS.some((c) => c in row) && isRuleColumnError(error)) {
        console.warn("[Balloons by Tea] Database doesn't have the checkout-rules columns yet; sending the order without the delivery/tax breakdown.");
        RULE_COLUMNS.forEach((c) => { delete row[c]; });
      } else if (V2_COLUMNS.some((c) => c in row) && isV2ColumnError(error)) {
        console.warn("[Balloons by Tea] Database doesn't have the orders v2 columns yet; sending the order the old way.");
        V2_COLUMNS.forEach((c) => { delete row[c]; });
      } else if (row.attachments && /attachments/.test(error.message || "")) {
        // The attachments column is missing (latest SQL not run) or the paths
        // were refused: never lose the order over its photos.
        console.warn("[Balloons by Tea] Couldn't save photos with the order; sending it without them.", error);
        delete row.attachments;
        payload.attachments = [];
        row.notes = `${row.notes || ""}\n\n(The customer attached ${photos.length} inspiration photo${photos.length === 1 ? "" : "s"}, but they couldn't be saved with this order. Ask them to send them on WhatsApp.)`;
      } else {
        break;
      }
      ({ error } = await client.from("orders").insert(row));
    }
    if (error) throw error;
    return;
  }

  if (!isFormConfigured()) {
    console.info("[Balloons by Tea] No Supabase project and no Google Form configured, simulating submission.", payload);
    return new Promise((resolve) => setTimeout(resolve, 700));
  }
  const params = new URLSearchParams();
  const entries = CONFIG.googleForm.entries;
  Object.keys(entries).forEach((key) => {
    if (payload[key] !== undefined) params.append(entries[key], payload[key]);
  });
  return fetch(CONFIG.googleForm.actionUrl, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString()
  });
}

function renderOrderSummary() {
  const el = document.getElementById("orderSummaryRows");
  if (!el) return;
  const cart = getCart();
  const totals = cartTotals(cart);
  const rows = cartTotalsRows(totals, "Enter your postal code below");
  const money = rows.length ? window.AuraPricing.formatMoney : formatPrice;
  const row = (label, value, cls) => `<div class="order-summary-row${cls ? " " + cls : ""}"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
  el.innerHTML = cart.map((l) => `
    <div class="order-summary-row"><span>${l.qty} x ${escapeHtml(cartLineLabel(l, true))}${window.AuraColours ? AuraColours.lineColoursHtml(l) : ""}</span><span>${money(l.price * l.qty)}</span></div>
  `).join("") + (rows.length
    ? row("Subtotal", money(totals.subtotal), "is-subtotal") + rows.map((r) => row(r.label, r.value, r.total ? "total" : (r.muted ? "is-muted" : ""))).join("")
    : `<div class="order-summary-row total"><span>Total</span><span>${formatPrice(cartTotal(cart))}</span></div>`);
}

// Delivery area picked or settings loaded (js/checkout-rules.js): redraw the totals.
window.addEventListener("aura-rules-changed", () => {
  renderCartDrawer();
  renderOrderSummary();
});

function openCheckoutModal(trigger) {
  const modal = document.getElementById("checkoutModal");
  const scrim = document.getElementById("scrim");
  if (window.AuraCheckout) window.AuraCheckout.ensureLoaded(true);
  renderOrderSummary();
  if (window.AuraColours) AuraColours.syncCheckoutField();
  showCheckoutStep("form");
  modal.classList.add("open");
  scrim.classList.add("visible");
  document.body.style.overflow = "hidden";
  openOverlay(modal, trigger, closeCheckoutModal);
  const firstField = modal.querySelector("#name");
  if (firstField) firstField.focus();
}

/* Guards against losing a half-filled order on an accidental scrim click,
   Esc, or the X/Back button — only prompts while there's real typed input
   on the form step (never on the success step, never on an empty form). */
function checkoutFormHasInput() {
  const form = document.getElementById("checkoutForm");
  if (!form) return false;
  return Array.from(form.elements).some((el) => {
    if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") return false;
    return el.value.trim() !== "";
  });
}

function closeCheckoutModal() {
  const modal = document.getElementById("checkoutModal");
  if (!modal || !modal.classList.contains("open")) return;
  const formStep = document.getElementById("checkoutFormStep");
  const onFormStep = formStep && !formStep.hidden;
  if (onFormStep && checkoutFormHasInput()) {
    const confirmed = window.confirm("Discard your order details? What you've entered so far will be lost.");
    if (!confirmed) return;
    const form = document.getElementById("checkoutForm");
    const filledFields = Array.from(form.elements)
      .filter((el) => (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el.value.trim() !== "")
      .map((el) => el.name || el.id);
    trackEvent("checkout_abandoned", { filledFields });
    form.reset();
  }
  modal.classList.remove("open");
  const drawer = document.getElementById("cartDrawer");
  if (!drawer.classList.contains("open")) {
    document.getElementById("scrim").classList.remove("visible");
    document.body.style.overflow = "";
  }
  closeOverlay(modal);
  // After a completed order the cart is empty — dropping the customer back
  // onto an open, empty cart drawer is a dead end. Close it too, so
  // "Continue browsing" actually returns them to the page.
  if (!onFormStep) {
    const drawerEntry = overlayStack.find((entry) => entry.container === drawer);
    if (drawerEntry && typeof drawerEntry.close === "function") drawerEntry.close();
  }
}

function showCheckoutStep(step) {
  const formStep = document.getElementById("checkoutFormStep");
  const successStep = document.getElementById("checkoutSuccessStep");
  if (step === "form") {
    formStep.hidden = false;
    successStep.hidden = true;
  } else {
    formStep.hidden = true;
    successStep.hidden = false;
  }
}

function wireLocationButton(buttonId, inputId) {
  const btn = document.getElementById(buttonId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;

  btn.addEventListener("click", () => {
    if (!navigator.geolocation) {
      showToast("Location isn't available in this browser.");
      return;
    }
    btn.classList.add("is-loading");
    btn.disabled = true;

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude, longitude } = position.coords;
        try {
          const res = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}`,
            { headers: { Accept: "application/json" } }
          );
          if (!res.ok) throw new Error("reverse geocode failed");
          const data = await res.json();
          input.value = data.display_name || `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        } catch (err) {
          input.value = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
          showToast("Found your location, but couldn't look up the address.");
        } finally {
          btn.classList.remove("is-loading");
          btn.disabled = false;
          input.focus();
        }
      },
      () => {
        btn.classList.remove("is-loading");
        btn.disabled = false;
        showToast("Couldn't access your location. Please enter your address manually.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}

function initAddressLocation() {
  wireLocationButton("useMyLocationBtn", "address");
}

function initCheckoutForm() {
  const form = document.getElementById("checkoutForm");
  if (!form) return;
  const submitBtn = document.getElementById("placeOrderBtn");
  const closeButtons = document.querySelectorAll("[data-close-checkout]");

  closeButtons.forEach((btn) => btn.addEventListener("click", closeCheckoutModal));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!validateCheckoutForm(form)) return;

    submitBtn.disabled = true;
    const originalLabel = submitBtn.innerHTML;
    submitBtn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>Sending order...</span>`;

    if (!(await runOrderGuards(form, "checkout", "error-", "checkoutFormError"))) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalLabel;
      return;
    }

    const payload = buildOrderPayload(form);
    const ref = attachOrderRef(payload);

    try {
      await submitOrder(payload);
      document.getElementById("orderRef").textContent = ref;
      showOrderLink(payload.public_token, ref, document.getElementById("orderRef"));
      trackEvent("checkout_submitted", { cartTotal: payload.total });
      saveCart([]);
      renderCartDrawer();
      showCheckoutStep("success");
      form.reset();
    } catch (err) {
      console.error("Order submission failed", err);
      trackEvent("checkout_failed", { message: String(err && err.message || err) });
      const errorEl = document.getElementById("checkoutFormError");
      if (errorEl) errorEl.textContent = orderSubmitErrorMessage(err, "Something went wrong sending your order. Please check your connection and try again, or reach us directly.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalLabel;
    }
  });
}

/* ==========================================================================
   Review carousel (homepage): lives in js/reviews.js. Only real, published
   reviews are ever shown; the section stays hidden when there are none.
   ========================================================================== */

/* ==========================================================================
   Custom order form (custom-order.html) — reuses the same submitOrder()
   target as checkout (same Google Form/Supabase setup), just with a
   different payload shape. Quietly does nothing on pages without this form.
   ========================================================================== */
function initCustomOrderForm() {
  const form = document.getElementById("customOrderForm");
  if (!form) return;
  const submitBtn = document.getElementById("customOrderSubmitBtn");

  // No modal-open moment to hang "started" on here (unlike checkout) —
  // use the form's first real interaction instead, fired once.
  form.addEventListener("focusin", () => trackEvent("custom_order_started"), { once: true });

  function checkedValues(name) {
    return Array.from(form.querySelectorAll(`input[name="${name}"]:checked`)).map((el) => el.value);
  }

  function validate() {
    const rules = [
      ["firstName", (v) => v.length > 1, "Please enter your first name."],
      ["lastName", (v) => v.length > 1, "Please enter your last name."],
      ["phone", (v) => v.length >= 7, "Please enter a valid phone number."],
      ["email", (v) => EMAIL_RE.test(v), "Please enter a valid email."],
      ["eventDate", (v) => v.length > 0, "Please choose an event date."],
      ["eventTime", (v) => v.length > 0, "Please choose an event time."],
      ["details", (v) => v.length > 5, "Please tell us a bit about your vision for the event."]
    ];
    return runFieldValidation(form, rules, "co-error-");
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!validate()) return;

    submitBtn.disabled = true;
    const originalLabel = submitBtn.innerHTML;
    submitBtn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>Sending request...</span>`;

    if (!(await runOrderGuards(form, "custom_order", "co-error-", "customOrderFormError"))) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalLabel;
      return;
    }

    const budget = form.budget.value.trim();
    const service = form.service.value;
    const serviceLabel = { pickup: "Pick-up", delivery: "Delivery", "delivery-setup": "Delivery and set-up" }[service] || service;
    const needsAddress = service !== "pickup";
    const addressParts = [form.address.value.trim(), form.city.value.trim(), form.province.value.trim(), form.postal.value.trim().toUpperCase()].filter(Boolean);
    const address = needsAddress && addressParts.length ? addressParts.join(", ") : (needsAddress ? "Address to be coordinated" : "Pick-up (no delivery)");

    const setupAreaEl = form.querySelector('input[name="setupArea"]:checked');
    const setupArea = setupAreaEl ? setupAreaEl.value : "";
    const venue = checkedValues("venue").join(", ");
    const balloonType = checkedValues("balloonType").join(", ");

    const notesLines = [
      `Service option: ${serviceLabel}`,
      form.recipient.value.trim() ? `Recipient: ${form.recipient.value.trim()}` : null,
      form.occasion.value.trim() ? `Occasion: ${form.occasion.value.trim()}` : null,
      setupArea ? `Setup area: ${setupArea}` : null,
      venue ? `Event venue: ${venue}` : null,
      balloonType ? `Balloon type: ${balloonType}` : null,
      form.colorScheme.value.trim() ? `Color scheme: ${form.colorScheme.value.trim()}` : null,
      "",
      `Vision: ${form.details.value.trim()}`
    ].filter((line) => line !== null);

    const payload = {
      kind: "custom",
      name: `${form.firstName.value.trim()} ${form.lastName.value.trim()}`.trim(),
      phone: form.phone.value.trim(),
      email: form.email.value.trim(),
      address,
      date: `${form.eventDate.value.trim()} ${form.eventTime.value.trim()}`.trim(),
      notes: notesLines.join("\n"),
      summary: "Custom order request",
      total: budget ? `Budget: ${budget}` : "Budget not specified",
      // Orders v2 columns; no items / total_amount until it's quoted.
      event_on: isoDateOrNull(form.eventDate.value),
      event_time: form.eventTime.value.trim(),
      fulfillment: service === "pickup" ? "pickup" : "delivery"
    };

    // Inspiration photos (js/order-uploads.js) upload now, after validation
    // and guards. null = an upload failed and the customer is choosing
    // between retrying and sending without; the form stays filled in.
    if (window.OrderUploads) {
      const attachments = await window.OrderUploads.prepareForSubmit(submitBtn);
      if (!attachments) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalLabel;
        return;
      }
      payload.attachments = attachments;
    }
    const ref = attachOrderRef(payload);

    try {
      await submitOrder(payload);
      document.getElementById("customOrderRef").textContent = ref;
      showOrderLink(payload.public_token, ref, document.getElementById("customOrderRef"));
      trackEvent("custom_order_submitted");
      if (window.OrderUploads) window.OrderUploads.onSubmitted(payload.attachments);
      document.getElementById("customOrderFormWrap").hidden = true;
      document.getElementById("customOrderSuccess").hidden = false;
      form.reset();
    } catch (err) {
      console.error("Custom order submission failed", err);
      trackEvent("custom_order_failed", { message: String(err && err.message || err) });
      const errorEl = document.getElementById("customOrderFormError");
      if (errorEl) errorEl.textContent = orderSubmitErrorMessage(err, "Something went wrong sending your request. Please check your connection and try again, or message us on WhatsApp instead.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalLabel;
    }
  });
}

/* ==========================================================================
   Product photo lightbox — opened by clicking a product-art thumbnail.
   Built once (lazily) and reused for every card; shows prev/next + dots
   only when an item has more than one photo via `images: [...]`.
   ========================================================================== */
let lightboxImages = [];
let lightboxIndex = 0;

function ensureLightbox() {
  let modal = document.getElementById("imageLightbox");
  if (modal) return modal;

  modal = document.createElement("div");
  modal.className = "modal lightbox-modal";
  modal.id = "imageLightbox";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.innerHTML = `
    <div class="modal-scrim" data-close-lightbox></div>
    <div class="lightbox-panel">
      <button type="button" class="icon-btn lightbox-close" data-close-lightbox aria-label="Close">${ICONS.close}</button>
      <div class="lightbox-img-wrap">
        <button type="button" class="carousel-nav lightbox-nav lightbox-prev" aria-label="Previous photo">${ICONS.chevronLeft}</button>
        <img class="lightbox-img" src="" alt=""/>
        <button type="button" class="carousel-nav lightbox-nav lightbox-next" aria-label="Next photo">${ICONS.chevronRight}</button>
      </div>
      <div class="carousel-dots lightbox-dots"></div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.querySelectorAll("[data-close-lightbox]").forEach((el) => el.addEventListener("click", closeLightbox));
  modal.querySelector(".lightbox-prev").addEventListener("click", () => stepLightbox(-1));
  modal.querySelector(".lightbox-next").addEventListener("click", () => stepLightbox(1));

  /* Escape + Tab-trapping are handled generically for every overlay by
     the shared listener near initCartUI; only the arrow-key photo
     stepping is specific to the lightbox. */
  document.addEventListener("keydown", (e) => {
    if (!modal.classList.contains("open")) return;
    if (e.key === "ArrowLeft") stepLightbox(-1);
    if (e.key === "ArrowRight") stepLightbox(1);
  });

  return modal;
}

function renderLightboxFrame() {
  const modal = document.getElementById("imageLightbox");
  if (!modal) return;
  modal.querySelector(".lightbox-img").src = lightboxImages[lightboxIndex];
  const multi = lightboxImages.length > 1;
  modal.querySelector(".lightbox-prev").hidden = !multi;
  modal.querySelector(".lightbox-next").hidden = !multi;

  const dots = modal.querySelector(".lightbox-dots");
  dots.innerHTML = multi
    ? lightboxImages.map((_, i) => `<button type="button" class="carousel-dot${i === lightboxIndex ? " active" : ""}" data-dot-index="${i}" aria-label="Photo ${i + 1}"></button>`).join("")
    : "";
  dots.querySelectorAll("[data-dot-index]").forEach((dot) => {
    dot.addEventListener("click", () => {
      lightboxIndex = Number(dot.dataset.dotIndex);
      renderLightboxFrame();
    });
  });
}

function stepLightbox(delta) {
  if (lightboxImages.length < 2) return;
  lightboxIndex = (lightboxIndex + delta + lightboxImages.length) % lightboxImages.length;
  renderLightboxFrame();
}

function openLightbox(images, name, trigger) {
  const modal = ensureLightbox();
  lightboxImages = images && images.length ? images : [NO_PHOTO_IMAGE];
  lightboxIndex = 0;
  modal.setAttribute("aria-label", `${name} photos`);
  renderLightboxFrame();
  modal.classList.add("open");
  document.body.style.overflow = "hidden";
  openOverlay(modal, trigger, closeLightbox);
  const closeBtn = modal.querySelector(".lightbox-close");
  if (closeBtn) closeBtn.focus();
}

function closeLightbox() {
  const modal = document.getElementById("imageLightbox");
  if (!modal || !modal.classList.contains("open")) return;
  modal.classList.remove("open");
  const cartOpen = document.getElementById("cartDrawer")?.classList.contains("open");
  const checkoutOpen = document.getElementById("checkoutModal")?.classList.contains("open");
  if (!cartOpen && !checkoutOpen) document.body.style.overflow = "";
  closeOverlay(modal);
}

/* ==========================================================================
   Init
   ========================================================================== */
document.addEventListener("DOMContentLoaded", async () => {
  // Catalog loading and the review carousel's fetch are independent (reviews
  // don't depend on catalog data), so kick both off up front and let their
  // network requests overlap instead of running strictly back-to-back. Only
  // the catalog load needs to finish before the catalog-dependent init calls
  // below; the review carousel manages its own DOM once its fetch resolves.
  const catalogLoadPromise = (async () => {
    let liveCatalogLoaded = false;
    if (typeof loadSupabaseCatalog === "function") {
      liveCatalogLoaded = await loadSupabaseCatalog();
    }
    if (!liveCatalogLoaded && typeof loadLiveCatalog === "function") {
      await loadLiveCatalog();
    }
  })();
  const siteContentPromise = typeof loadSiteContent === "function" ? loadSiteContent() : Promise.resolve(false);
  // Saved website changes go on as soon as they arrive, so a replaced photo
  // or headline does not wait for the product list. Applied again below.
  const layoutOverridesPromise = typeof loadLayoutOverrides === "function"
    ? loadLayoutOverrides().then((loaded) => { applyLayoutOverrides(); return loaded; })
    : Promise.resolve(false);
  const reviewCarouselPromise = typeof initReviewCarousel === "function" ? initReviewCarousel(siteContentPromise) : Promise.resolve();

  await catalogLoadPromise;
  await siteContentPromise;
  await layoutOverridesPromise;
  applyThemeColors();
  renderNav();
  initNav();
  renderFooterContactAndCategories();
  initMyOrderLink();
  renderHero();
  renderAboutContent();
  renderShopGrid();
  renderCategoryFilterAndTitle();
  renderFaqItems();
  initCustomSelects();
  initCatalogControls();
  initBestSellers();
  initCartUI();
  initCheckoutForm();
  initAddressLocation();
  initCustomOrderForm();
  if (typeof applyLayoutOverrides === "function") applyLayoutOverrides();
  // Product detail hook (js/product-detail.js): open a ?product= deep link
  // now that the catalog has loaded and the grids are rendered.
  if (typeof initProductDetail === "function") initProductDetail();
  await reviewCarouselPromise;
  updateCartBadge();
  // The admin's page editor waits for this before it reads the page.
  document.documentElement.dataset.siteReady = "1";
});
