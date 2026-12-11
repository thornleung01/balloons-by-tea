/* Product form: everything under "More options" (sale price, stock, sizes
   and add-ons, dates, minimum notice, tags, search text). The fields are added
   to #pfMoreBody from here at init; js/admin-products-colours.js adds the
   colour choices.

   Hooks used by js/admin-products.js (all looked up with typeof, so the
   form still works without this file):
     loadProductExtrasIntoForm(row | null)   fill / clear the fields
     productExtrasFormState()                for the unsaved-changes check
     collectProductExtrasPayload(payload)    -> { error } | { values }
     productExtrasInUse(values)              any extra actually set?

   Option helpers (normalizeProductOptions, parseTagList, ...) come from
   js/catalog.js, the same code the public site uses. */

let pfVariantRows = [];  // [{ name, price }] — price kept as the raw input string
let pfAddonRows = [];

function pfEl(id) { return document.getElementById(id); }

function pfSectionsMarkup() {
  return `
    <p class="pf-migration-note" id="pfMigrationNote" hidden></p>
    <div class="inline-fields">
      <label>SKU / product code<input id="f-sku" type="text" maxlength="64" autocomplete="off"/></label>
      <label>Stock<input id="f-stock" type="number" min="0" step="1" placeholder="Unlimited" inputmode="numeric"/></label>
    </div>
    <p class="muted">Blank stock means made to order. 0 shows "Sold out". Stock doesn't go down by itself when an order comes in.</p>
    <h3>Sizes</h3>
    <p class="muted">Customers pick one. Leave a price blank to use the product's price.</p>
    <div id="pfVariantRows"></div>
    <p><button type="button" class="btn" id="pfAddVariantBtn">Add size</button></p>
    <h3>Add-ons</h3>
    <p class="muted">Optional extras. Their price is added on top.</p>
    <div id="pfAddonRows"></div>
    <p><button type="button" class="btn" id="pfAddAddonBtn">Add add-on</button></p>
    <div id="pfVisibility">
      <h3>When it shows</h3>
      <label class="check"><input id="f-featured" type="checkbox"/> Featured (shown first on the site)</label>
      <div class="inline-fields">
        <label>Available from<input id="f-available-from" type="datetime-local"/></label>
        <label>Available until<input id="f-available-until" type="datetime-local"/></label>
        <label>Minimum notice (days)<input id="f-min-notice" type="number" min="0" max="365" step="1" inputmode="numeric" placeholder="Site default"/></label>
      </div>
      <p class="muted" id="pfNoticeNote">Leave dates blank to show it all the time. Blank notice uses the site's setting.</p>
    </div>
    <h3>Tags and search text</h3>
    <label>Tags, separated by commas<input id="f-tags" type="text" maxlength="400" autocomplete="off"/></label>
    <label>Title in Google<input id="f-seo-title" type="text" maxlength="120" autocomplete="off"/></label>
    <label>Description in Google<textarea id="f-seo-description" maxlength="320" rows="3"></textarea></label>`;
}

/* "On sale" sits right under Price: a tick that reveals the sale price box.
   The box's value is what gets saved; ticking it off clears it. */
function pfSaleMarkup() {
  return `
    <div class="field" id="pfSaleField">
      <label for="f-on-sale" class="check"><input id="f-on-sale" type="checkbox"/> On sale</label>
      <div id="pfSaleBox" hidden>
        <label for="f-sale-price">Sale price ($)</label>
        <input id="f-sale-price" type="number" min="0" step="0.01" inputmode="decimal"/>
        <p class="muted">Customers see the regular price crossed out and this price next to it. It has to be lower than the price above.</p>
      </div>
    </div>`;
}

function pfShowSaleBox(on, focus) {
  pfEl("f-on-sale").checked = on;
  pfEl("pfSaleBox").hidden = !on;
  if (!on) pfEl("f-sale-price").value = "";
  else if (focus) pfEl("f-sale-price").focus();
}

function injectProductExtrasSections() {
  const body = pfEl("pfMoreBody");
  if (!body || pfEl("f-sale-price")) return;
  const priceField = pfEl("f-price") && pfEl("f-price").closest(".field");
  if (priceField) {
    priceField.insertAdjacentHTML("afterend", pfSaleMarkup());
    pfEl("f-on-sale").addEventListener("change", (e) => pfShowSaleBox(e.target.checked, true));
  }
  body.insertAdjacentHTML("beforeend", pfSectionsMarkup());
  if (window.ProductColours) ProductColours.inject();
}

/* ----- Size and add-on rows ----- */

function pfRenderOptionRows(kind) {
  const rows = kind === "variant" ? pfVariantRows : pfAddonRows;
  const box = pfEl(kind === "variant" ? "pfVariantRows" : "pfAddonRows");
  const namePlaceholder = kind === "variant" ? "e.g. Large (6 ft)" : "e.g. Helium top-up";
  const pricePlaceholder = kind === "variant" ? "Product price" : "0";
  const noun = kind === "variant" ? "Option" : "Add-on";
  box.innerHTML = rows.length ? rows.map((row, i) => `
    <div class="pf-option-row" data-index="${i}">
      <input type="text" class="pf-opt-name" maxlength="80" value="${escapeHtml(row.name)}" placeholder="${namePlaceholder}" aria-label="${noun} ${i + 1} name"/>
      <div class="pf-opt-price-wrap"><span aria-hidden="true">${kind === "variant" ? "$" : "+$"}</span><input type="number" class="pf-opt-price" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(row.price)}" placeholder="${pricePlaceholder}" aria-label="${noun} ${i + 1} price"/></div>
      <button type="button" class="pf-opt-move" data-move="-1" ${i === 0 ? "disabled" : ""} aria-label="Move ${noun.toLowerCase()} ${i + 1} up" title="Move up"><span aria-hidden="true">&uarr;</span></button>
      <button type="button" class="pf-opt-remove" aria-label="Remove ${noun.toLowerCase()} ${i + 1}" title="Remove"><span aria-hidden="true">&times;</span></button>
    </div>`).join("")
    : `<p class="pf-empty-hint">${kind === "variant" ? "No sizes yet. Shoppers see the product price only." : "No add-ons yet."}</p>`;
}

function pfWireOptionEditor(kind) {
  const box = pfEl(kind === "variant" ? "pfVariantRows" : "pfAddonRows");
  const rowsOf = () => (kind === "variant" ? pfVariantRows : pfAddonRows);
  box.addEventListener("input", (e) => {
    const rowEl = e.target.closest(".pf-option-row");
    if (!rowEl) return;
    const row = rowsOf()[Number(rowEl.dataset.index)];
    if (!row) return;
    if (e.target.classList.contains("pf-opt-name")) row.name = e.target.value;
    if (e.target.classList.contains("pf-opt-price")) row.price = e.target.value;
  });
  box.addEventListener("click", (e) => {
    const rowEl = e.target.closest(".pf-option-row");
    if (!rowEl) return;
    const rows = rowsOf();
    const i = Number(rowEl.dataset.index);
    if (e.target.closest(".pf-opt-remove")) {
      rows.splice(i, 1);
    } else if (e.target.closest(".pf-opt-move") && i > 0) {
      [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
    } else {
      return;
    }
    pfRenderOptionRows(kind);
    updateItemFormDirtyUI();
  });
  pfEl(kind === "variant" ? "pfAddVariantBtn" : "pfAddAddonBtn").addEventListener("click", () => {
    rowsOf().push({ name: "", price: "" });
    pfRenderOptionRows(kind);
    const inputs = box.querySelectorAll(".pf-opt-name");
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
}

/* ----- Reading and writing the fields ----- */

function pfToLocalInput(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pfFromLocalInput(value) {
  if (!value) return null;
  const d = new Date(value); // "YYYY-MM-DDTHH:mm" is local time
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/* Reads the sections. `errors` lists everything that would block a save;
   `values` is the database-shaped extras (snake_case columns). */
function pfReadExtras(basePrice) {
  const errors = [];
  const v = (id) => pfEl(id).value.trim();

  const saleRaw = v("f-sale-price");
  let salePrice = null;
  if (pfEl("f-on-sale").checked && saleRaw === "") {
    errors.push("Enter the sale price, or untick On sale.");
  } else if (saleRaw !== "") {
    salePrice = toNumberOrNull(saleRaw);
    if (salePrice === null || salePrice < 0) errors.push("Sale price must be a number (0 or more), or blank.");
    else if (salePrice >= basePrice) errors.push("The sale price must be lower than the regular price (or leave it blank).");
    else salePrice = roundMoney(salePrice);
  }

  const stockRaw = v("f-stock");
  let stock = null;
  if (stockRaw !== "") {
    stock = Number(stockRaw);
    if (!Number.isInteger(stock) || stock < 0) errors.push("Stock must be a whole number (0 or more), or blank for unlimited.");
  }

  const readRows = (rows, label, priceRequired) => {
    const out = [];
    const seen = new Set();
    rows.forEach((row) => {
      const name = String(row.name || "").trim();
      const priceRaw = String(row.price == null ? "" : row.price).trim();
      if (!name && !priceRaw) return; // empty row: ignore
      if (!name) { errors.push(`Give every ${label} a name (or remove the empty row).`); return; }
      if (seen.has(name.toLowerCase())) { errors.push(`Two ${label}s are both called "${name}".`); return; }
      seen.add(name.toLowerCase());
      let price = null;
      if (priceRaw !== "") {
        price = toNumberOrNull(priceRaw);
        if (price === null || price < 0) { errors.push(`The price for "${name}" must be a number (0 or more).`); return; }
        price = roundMoney(price);
      } else if (priceRequired) {
        price = 0;
      }
      out.push({ name: name.slice(0, 80), price });
    });
    return out;
  };
  const variants = readRows(pfVariantRows, "size/option", false);
  const addons = readRows(pfAddonRows, "add-on", true);

  const from = pfFromLocalInput(pfEl("f-available-from").value);
  const until = pfFromLocalInput(pfEl("f-available-until").value);
  if (from === undefined || until === undefined) errors.push("One of the availability dates isn't a valid date.");
  if (from && until && Date.parse(until) <= Date.parse(from)) errors.push('"Available until" has to be after "Available from".');

  const tags = parseTagList(pfEl("f-tags").value);
  if (tags.some((t) => t.length > 40)) errors.push("Keep each tag under 40 characters.");

  // Minimum notice (supabase-migrations/70-checkout-rules.sql). Only sent
  // when set, or when the products table is known to have the column, so a
  // database without the migration never sees the key.
  const noticeRaw = v("f-min-notice");
  let minNotice = null;
  if (noticeRaw !== "") {
    minNotice = Number(noticeRaw);
    if (!Number.isInteger(minNotice) || minNotice < 0 || minNotice > 365) {
      errors.push("Minimum notice must be a whole number of days from 0 to 365, or blank to use the site default.");
      minNotice = null;
    }
  }
  const noticeValues = minNotice !== null || productNoticeAvailable === true ? { min_notice_days: minNotice } : {};

  return {
    errors,
    values: {
      ...noticeValues,
      sku: v("f-sku") || null,
      sale_price: salePrice,
      stock,
      tags,
      featured: pfEl("f-featured").checked,
      variants,
      addons,
      available_from: from || null,
      available_until: until || null,
      seo_title: v("f-seo-title") || null,
      seo_description: v("f-seo-description") || null
    }
  };
}

function collectProductExtrasPayload(payload) {
  const { errors, values } = pfReadExtras(Number(payload.price) || 0);
  if (errors.length) return { error: errors[0] };
  if (window.ProductColours) {
    const colours = ProductColours.read();
    if (colours.error) return { error: colours.error };
    Object.assign(values, colours.values);
  }
  return { values };
}

function productExtrasInUse(values) {
  return !!(values.sku || values.sale_price !== null && values.sale_price !== undefined ||
    values.stock !== null && values.stock !== undefined || (values.tags && values.tags.length) ||
    values.featured || values.min_notice_days || (values.variants && values.variants.length) || (values.addons && values.addons.length) ||
    values.available_from || values.available_until || values.seo_title || values.seo_description);
}

/* Raw field values, for the unsaved-changes snapshot. */
function productExtrasFormState() {
  if (!pfEl("f-sale-price")) return null;
  const v = (id) => pfEl(id).value;
  return {
    sale: v("f-sale-price"), onSale: pfEl("f-on-sale").checked, sku: v("f-sku"), stock: v("f-stock"),
    featured: pfEl("f-featured").checked, from: v("f-available-from"), until: v("f-available-until"), notice: v("f-min-notice"),
    tags: v("f-tags"), seoTitle: v("f-seo-title"), seoDescription: v("f-seo-description"),
    variants: pfVariantRows.map((r) => [r.name, r.price]), addons: pfAddonRows.map((r) => [r.name, r.price]),
    colours: window.ProductColours ? ProductColours.state() : null
  };
}

function loadProductExtrasIntoForm(row) {
  if (!pfEl("f-sale-price")) return;
  const r = row || {};
  const set = (id, value) => { pfEl(id).value = value == null ? "" : value; };
  set("f-sale-price", r.sale_price);
  pfShowSaleBox(r.sale_price != null && r.sale_price !== "", false);
  set("f-sku", r.sku);
  set("f-stock", r.stock);
  pfEl("f-featured").checked = r.featured === true;
  set("f-available-from", pfToLocalInput(r.available_from));
  set("f-available-until", pfToLocalInput(r.available_until));
  set("f-min-notice", r.min_notice_days);
  set("f-tags", parseTagList(r.tags).join(", "));
  set("f-seo-title", r.seo_title);
  set("f-seo-description", r.seo_description);
  pfVariantRows = normalizeProductOptions(r.variants).map((o) => ({ name: o.name, price: o.price === null ? "" : String(o.price) }));
  pfAddonRows = normalizeProductOptions(r.addons).map((o) => ({ name: o.name, price: o.price === null ? "" : String(o.price) }));
  pfRenderOptionRows("variant");
  pfRenderOptionRows("addon");
  if (window.ProductColours) ProductColours.load(r);
  pfEl("pfMore").open = false;
  pfUpdateNotes();
}

/* Warnings for things the database can't take yet. */
function pfUpdateNotes() {
  const note = pfEl("pfMigrationNote");
  if (note) {
    note.hidden = productExtrasAvailable !== false;
    note.textContent = "Sizes, dates, featured, tags, search text, sale price, SKU and stock won't save until the database is updated. " + PRODUCT_MIGRATION_HINT;
  }
  const notice = pfEl("f-min-notice");
  if (notice) {
    notice.disabled = productNoticeAvailable === false;
    if (notice.disabled) pfEl("pfNoticeNote").textContent = "Minimum notice needs supabase-migrations/70-checkout-rules.sql in Supabase.";
  }
}

onAdminInit(() => {
  injectProductExtrasSections();
  pfWireOptionEditor("variant");
  pfWireOptionEditor("addon");
  pfRenderOptionRows("variant");
  pfRenderOptionRows("addon");
});

onProductListReloaded(pfUpdateNotes);
