/* Admin "Products" screen: one table (photo, name, category, price, on
   site) with a search box, and a form to add or edit one product. Uses
   helpers from js/admin-core.js. */

/* Categories (collections table): the form's dropdown, and the names shown
   in the list and suggested in the gallery. They are not edited here. */
let collectionsCache = [];

async function loadCollectionsCache() {
  const { data, error } = await getSupabaseClient().from("collections").select("*").order("sort_order", { ascending: true });
  if (error) return;
  collectionsCache = data || [];
  const select = document.getElementById("f-collection");
  if (!select || !collectionsCache.length) return;
  const prev = select.value;
  select.innerHTML = collectionsCache.map((c) => `<option value="${escapeHtml(c.slug)}">${escapeHtml(c.title)}</option>`).join("");
  if ([...select.options].some((o) => o.value === prev)) select.value = prev;
}

function collectionTitle(slug) {
  const live = collectionsCache.find((c) => c.slug === slug);
  if (live) return live.title;
  return (window.COLLECTIONS && window.COLLECTIONS[slug] && window.COLLECTIONS[slug].title) || slug;
}

let currentEditId = null;

/* Each entry is { type: "url", value: string } for an already-uploaded
   photo being kept, or { type: "file", value: File } for a newly chosen
   one not uploaded yet. Order in this array is the order shown on the
   site; entries[0] becomes the card thumbnail (image_url). */
let currentPhotoEntries = [];

function setFormStatus(message, kind) {
  const el = document.getElementById("formStatus");
  el.textContent = message || "";
  el.className = "form-status" + (kind ? " " + kind : "");
}

/* ----- List ----- */

let productsCache = [];

let productsLoadedOnce = false;

let itemSearchQuery = "";

/* Whether supabase-migrations/40-products.sql has been run (the products
   rows carry its columns). null = unknown yet (no rows to look at), in
   which case saves try the new columns and fall back if they're missing. */
let productExtrasAvailable = null;

/* Same idea for the minimum-notice column (supabase-migrations/70-checkout-rules.sql):
   null = not known yet, true/false once a product list has loaded. */
let productNoticeAvailable = null;

/* Columns added by supabase-migrations/40-products.sql. */
const PRODUCT_EXTRA_COLUMNS = [
  "sku", "sale_price", "stock", "tags", "sort_order", "featured", "variants", "addons",
  "available_from", "available_until", "seo_title", "seo_description", "deleted_at"
];

/* PostgREST PGRST204 ("Could not find the 'sku' column of 'products' in
   the schema cache") on writes, Postgres 42703 (undefined column) on
   filters — i.e. the migration hasn't been run yet. */
function isMissingProductColumnError(error) {
  if (!error) return false;
  if (error.code === "PGRST204" || error.code === "42703") return true;
  return /could not find the '.*' column|column .* does not exist/i.test(error.message || "");
}

/* Columns added by supabase-migrations/120-colours.sql. Stripped on their
   own first, so a database that has 40-products.sql but not the colours
   migration still saves everything else. */
const PRODUCT_COLOUR_COLUMNS = ["colors", "colors_required", "max_colors", "allow_custom_colors"];

let productColoursAvailable = null; // null = unknown yet

function stripProductColours(payload) {
  const copy = { ...payload };
  PRODUCT_COLOUR_COLUMNS.forEach((key) => { delete copy[key]; });
  return copy;
}

function stripProductExtras(payload) {
  const copy = { ...payload };
  PRODUCT_EXTRA_COLUMNS.forEach((key) => { delete copy[key]; });
  PRODUCT_COLOUR_COLUMNS.forEach((key) => { delete copy[key]; });
  return copy;
}

/* Insert (id null) or update one product. If the new columns don't exist
   yet, retries without them so the basics still save; `extrasDropped`
   tells the caller to mention the migration. */
async function saveProductPayload(client, payload, id) {
  const run = (body) => (id
    ? mustAffect(client.from("products").update(body).eq("id", id))
    : client.from("products").insert(body).select());
  let body = productExtrasAvailable === false ? stripProductExtras(payload) : payload;
  let coloursDropped = false;
  if (productColoursAvailable === false) { body = stripProductColours(body); coloursDropped = true; }
  let { data, error } = await run(body);
  let extrasDropped = productExtrasAvailable === false;
  // Retry while the only problem is a missing optional column (minimum notice from
  // 70-checkout-rules.sql, colours from 120-colours.sql), dropping just that one so
  // the other extras still save. Either can be missing, in any order.
  for (let attempt = 0; error && isMissingProductColumnError(error) && attempt < 3; attempt++) {
    const msg = String(error.message || "");
    if ("min_notice_days" in body && /min_notice_days/.test(msg)) {
      productNoticeAvailable = false;
      body = { ...body };
      delete body.min_notice_days;
    } else if (!coloursDropped && /colors|colours|max_colors|allow_custom/i.test(msg)) {
      productColoursAvailable = false;
      body = stripProductColours(body);
      coloursDropped = true;
    } else {
      break;
    }
    ({ data, error } = await run(body));
  }
  if (error && isMissingProductColumnError(error)) {
    productExtrasAvailable = false;
    body = stripProductExtras(payload);
    extrasDropped = true;
    coloursDropped = true;
    ({ data, error } = await run(body));
  }
  return { data, error, extrasDropped, coloursDropped };
}

const PRODUCT_MIGRATION_HINT = "Run supabase-migrations/40-products.sql in Supabase to turn on sale prices, stock, sizes, dates and tags.";

async function refreshItemList() {
  const client = getSupabaseClient();
  const listEl = document.getElementById("itemList");
  // First load only: skeleton rows shaped like the final list. Later reloads
  // (after a save, toggle, drag) keep the current rows on screen.
  if (!productsLoadedOnce) listEl.innerHTML = `<p role="status">Loading products...</p>`;
  const { data, error } = await client
    .from("products")
    .select("*")
    .order("collection", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    listEl.innerHTML = `
      <div class="a-inline-error product-load-error" role="alert">
        <span>Couldn't load products: ${escapeHtml(error.message)}</span>
        <button type="button" class="btn" id="retryProductsBtn">Try again</button>
      </div>`;
    document.getElementById("retryProductsBtn").addEventListener("click", refreshItemList);
    return;
  }
  productsLoadedOnce = true;

  const rows = data || [];
  if (rows.length) {
    productExtrasAvailable = "deleted_at" in rows[0];
    productNoticeAvailable = "min_notice_days" in rows[0];
    productColoursAvailable = "colors" in rows[0];
  }
  productsCache = rows.filter((row) => !row.deleted_at);
  renderProductList();
  productReloadHooks.forEach((fn) => fn());
}

/* Run after every product reload (the Trash tab count, the form's tag
   suggestions and migration notice — js/admin-products-*.js). */
const productReloadHooks = [];

function onProductListReloaded(fn) { productReloadHooks.push(fn); }

/* Search box: name, SKU or tag. */

function productMatchesSearch(item, query) {
  if (String(item.name || "").toLowerCase().includes(query)) return true;
  if (item.sku && String(item.sku).toLowerCase().includes(query)) return true;
  return Array.isArray(item.tags) && item.tags.some((t) => String(t).toLowerCase().includes(query));
}

function productPriceText(item) {
  const sale = toNumberOrNull(item.sale_price);
  const price = formatCatalogMoney(Number(item.price) || 0);
  return sale !== null && sale < Number(item.price) ? `<s>${price}</s> ${formatCatalogMoney(sale)}` : price;
}

/* What a shopper wouldn't otherwise guess from the row. */
function productNote(item) {
  const state = productAvailabilityState(item.available_from, item.available_until);
  const stock = toNumberOrNull(item.stock);
  return [state === "scheduled" ? "Not showing yet" : "", state === "expired" ? "No longer showing" : "", stock === 0 ? "Sold out" : ""].filter(Boolean).join(", ");
}

function renderProductList() {
  const listEl = document.getElementById("itemList");
  if (!productsCache.length) {
    listEl.innerHTML = `<p class="empty">No products yet. Use "Add product" to add your first one.</p>`;
    return;
  }
  const query = itemSearchQuery.trim().toLowerCase();
  const items = productsCache.filter((item) => !query || productMatchesSearch(item, query))
    .sort((a, b) => collectionTitle(a.collection).localeCompare(collectionTitle(b.collection)) || String(a.name).localeCompare(String(b.name)));
  if (!items.length) {
    listEl.innerHTML = `<p class="empty">No products match that search.</p>`;
    return;
  }
  listEl.innerHTML = `<table class="list products-table">
    <thead><tr><th><span class="a-visually-hidden">Photo</span></th><th>Name</th><th>Category</th><th>Price</th><th>On site</th><th><span class="a-visually-hidden">Actions</span></th></tr></thead>
    <tbody>${items.map((item) => {
      const id = escapeHtml(String(item.id));
      const name = escapeHtml(item.name);
      const note = productNote(item);
      return `<tr data-id="${id}">
        <td class="c-photo"><div class="admin-item-thumb">${item.image_url ? `<img src="${escapeHtml(item.image_url)}" alt=""/>` : ""}</div></td>
        <td class="c-name">${name}${note ? `<div class="muted">${escapeHtml(note)}</div>` : ""}</td>
        <td class="c-category">${escapeHtml(collectionTitle(item.collection))}</td>
        <td class="c-price">${productPriceText(item)}</td>
        <td class="c-on"><label class="check"><input type="checkbox" class="active-toggle" data-id="${id}" aria-label="Show ${name} on site" ${item.active !== false ? "checked" : ""}/> ${item.active === false ? "Hidden" : "Shown"}</label></td>
        <td class="c-actions"><button type="button" class="btn btn-sm edit-btn" data-id="${id}" aria-label="Edit ${name}">Edit</button> <button type="button" class="btn btn-sm danger delete-btn" data-id="${id}" aria-label="Delete ${name}">Delete</button></td>
      </tr>`;
    }).join("")}</tbody>
  </table>`;

  listEl.querySelectorAll(".edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = productsCache.find((d) => String(d.id) === btn.dataset.id);
      if (item) startEdit(item);
    });
  });
  listEl.querySelectorAll(".delete-btn").forEach((btn) => {
    btn.addEventListener("click", () => handleDelete(btn.dataset.id, productsCache));
  });
  listEl.querySelectorAll(".active-toggle").forEach((toggle) => {
    toggle.addEventListener("change", () => handleToggleActive(toggle.dataset.id, toggle.checked, toggle));
  });
}

/* Delete sets deleted_at, so the row is still in the database if it was a
   mistake. Before supabase-migrations/40-products.sql there is no such
   column, so it falls back to a permanent delete. Returns true if anything
   was removed. */

async function deleteOrTrashProducts(ids, label) {
  const client = getSupabaseClient();
  if (productExtrasAvailable !== false) {
    if (!(await adminConfirm({ title: `Delete ${label}?`, message: "It comes off the website and out of this list.", confirmLabel: "Delete", danger: true }))) return false;
    const { error } = await mustAffect(client.from("products").update({ deleted_at: new Date().toISOString() }).in("id", ids));
    if (!error) return true;
    if (!isMissingProductColumnError(error)) {
      adminToast("Couldn't delete: " + error.message, { kind: "error" });
      return false;
    }
    productExtrasAvailable = false;
  }
  if (!(await adminConfirm({ title: `Delete ${label}?`, message: `This can't be undone.\n\n(${PRODUCT_MIGRATION_HINT})`, confirmLabel: "Delete permanently", danger: true, requireText: ids.length >= 5 ? "DELETE" : undefined }))) return false;
  const { error } = await mustAffect(client.from("products").delete().in("id", ids));
  if (error) {
    adminToast("Couldn't delete: " + error.message, { kind: "error" });
    return false;
  }
  return true;
}

async function handleToggleActive(id, active, toggleEl) {
  const client = getSupabaseClient();
  toggleEl.disabled = true;
  const { error } = await mustAffect(client.from("products").update({ active }).eq("id", id));
  if (error) {
    adminToast("Couldn't update: " + error.message, { kind: "error" });
    toggleEl.checked = !active;
    toggleEl.disabled = false;
    return;
  }
  await refreshItemList();
}

/* ----- Form (add / edit) ----- */

function showProductForm(open) {
  document.getElementById("productListView").hidden = open;
  document.getElementById("productFormView").hidden = !open;
  window.scrollTo(0, 0);
}

/* Unsaved-changes tracking for the item form. A snapshot of the form is
   taken whenever it's in a known-clean state (just loaded for editing,
   just reset, just saved); anything different from that snapshot counts
   as unsaved work. Without this, clicking Edit on another item silently
   replaced whatever had been typed. */
let itemFormSnapshot = null;

function itemFormState() {
  const v = (id) => document.getElementById(id).value;
  return JSON.stringify({
    id: currentEditId,
    collection: v("f-collection"), name: v("f-name"), price: v("f-price"),
    description: v("f-description"), style: v("f-style"),
    active: document.getElementById("f-active").checked,
    photos: currentPhotoEntries.map((e) => (e.type === "url" ? e.value : `file:${e.value.name}:${e.value.size}`)),
    // Sale price, stock, options, visibility, tags, SEO (js/admin-products-form.js).
    extras: typeof productExtrasFormState === "function" ? productExtrasFormState() : null
  });
}

function markItemFormClean() { itemFormSnapshot = itemFormState(); updateItemFormDirtyUI(); }

function itemFormIsDirty() { return itemFormSnapshot !== null && itemFormState() !== itemFormSnapshot; }

/* "Unsaved changes" marker beside the Save button. */

function updateItemFormDirtyUI() {
  const el = document.getElementById("pfDirty");
  if (el) el.hidden = !itemFormIsDirty();
}

/* Resolves true when it's safe to replace the form's contents. */
async function confirmDiscardItemEdits() {
  return !itemFormIsDirty() || adminConfirm({ title: "Discard unsaved changes?", message: "You have unsaved changes to this item. Discard them?", confirmLabel: "Discard changes", danger: true });
}

async function startEdit(item) {
  if (!(await confirmDiscardItemEdits())) return;
  currentEditId = item.id;
  document.getElementById("f-collection").value = item.collection;
  document.getElementById("f-name").value = item.name || "";
  document.getElementById("f-price").value = item.price || 0;
  document.getElementById("f-description").value = item.description || "";
  document.getElementById("f-style").value = item.style || "";
  document.getElementById("f-active").checked = item.active !== false;
  document.getElementById("f-photo").value = "";

  const existingUrls = Array.isArray(item.images) && item.images.length
    ? item.images
    : (item.image_url ? [item.image_url] : []);
  currentPhotoEntries = existingUrls.map((url) => ({ type: "url", value: url }));
  if (typeof loadProductExtrasIntoForm === "function") loadProductExtrasIntoForm(item);
  renderPhotoGallery();

  setPhotoDropError("");
  document.getElementById("formTitle").textContent = "Edit product";
  document.getElementById("saveBtn").textContent = "Save product";
  setFormStatus("", null);
  markItemFormClean();
  showProductForm(true);
}

function resetForm() {
  currentEditId = null;
  currentPhotoEntries = [];
  document.getElementById("itemForm").reset();
  if (typeof loadProductExtrasIntoForm === "function") loadProductExtrasIntoForm(null);
  renderPhotoGallery();
  setPhotoDropError("");
  document.getElementById("formTitle").textContent = "Add product";
  document.getElementById("saveBtn").textContent = "Add product";
  setFormStatus("", null);
  markItemFormClean();
}

function setPhotoDropError(message) {
  const el = document.getElementById("photoDropError");
  const zone = document.getElementById("photoDropzone");
  if (el) { el.textContent = message || ""; el.hidden = !message; }
  if (zone) zone.classList.toggle("is-error", !!message);
}

function addPhotoFiles(fileList) {
  const all = Array.from(fileList || []);
  const images = all.filter((file) => /^image\//.test(file.type));
  setPhotoDropError(images.length < all.length ? `${all.length - images.length} file${all.length - images.length === 1 ? " wasn't an image and was" : "s weren't images and were"} skipped. Use PNG or JPG.` : "");
  images.forEach((file) => currentPhotoEntries.push({ type: "file", value: file }));
  renderPhotoGallery();
}

function handlePhotoChange(e) {
  addPhotoFiles(e.target.files);
  e.target.value = "";
}

/* Drag files onto the dropzone (the click-to-pick path is unchanged). */
function wirePhotoDropzone() {
  const zone = document.getElementById("photoDropzone");
  if (!zone) return;
  zone.addEventListener("dragover", (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
    e.preventDefault();
    zone.classList.add("is-dragover");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("is-dragover"));
  zone.addEventListener("drop", (e) => {
    zone.classList.remove("is-dragover");
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    addPhotoFiles(e.dataTransfer.files);
  });
}

function photoEntryPreviewUrl(entry) {
  return entry.type === "url" ? entry.value : URL.createObjectURL(entry.value);
}

function renderPhotoGallery() {
  const gallery = document.getElementById("photoGallery");
  if (!gallery) return;
  gallery.innerHTML = currentPhotoEntries.map((entry, i) => `
    <div class="photo-gallery-item ${i === 0 ? "is-primary" : ""}" data-index="${i}" draggable="true">
      <img src="${photoEntryPreviewUrl(entry)}" alt="" data-preview="${i}" tabindex="0" role="button" aria-label="Preview photo ${i + 1} of ${currentPhotoEntries.length}"/>
      ${i === 0 ? '<span class="photo-gallery-primary-tag">Cover</span>' : ""}
      <button type="button" class="photo-gallery-move move-left" data-move="-1" data-index="${i}" ${i === 0 ? "disabled" : ""} aria-label="Move photo ${i + 1} earlier"><span aria-hidden="true">&lsaquo;</span></button>
      <button type="button" class="photo-gallery-move move-right" data-move="1" data-index="${i}" ${i === currentPhotoEntries.length - 1 ? "disabled" : ""} aria-label="Move photo ${i + 1} later"><span aria-hidden="true">&rsaquo;</span></button>
      <button type="button" class="photo-gallery-remove" data-remove="${i}" aria-label="Remove photo ${i + 1}"><span aria-hidden="true">&times;</span></button>
    </div>
  `).join("");

  gallery.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      currentPhotoEntries.splice(Number(btn.dataset.remove), 1);
      renderPhotoGallery();
    });
  });
  gallery.querySelectorAll("[data-move]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const i = Number(btn.dataset.index);
      const j = i + Number(btn.dataset.move);
      if (j < 0 || j >= currentPhotoEntries.length) return;
      [currentPhotoEntries[i], currentPhotoEntries[j]] = [currentPhotoEntries[j], currentPhotoEntries[i]];
      renderPhotoGallery();
    });
  });
  gallery.querySelectorAll("[data-preview]").forEach((img) => {
    img.addEventListener("click", () => openPhotoPreview(Number(img.dataset.preview), img));
    img.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPhotoPreview(Number(img.dataset.preview), img); }
    });
  });

  wireUpRowReorder(gallery, ".photo-gallery-item", currentPhotoEntries, () => renderPhotoGallery());
  updateItemFormDirtyUI();
}

/* Opens the shared lightbox (js/admin-core.js) on the item form's photos.
   Focus moves into the lightbox and goes back to the photo that opened it. */
function openPhotoPreview(index, opener) {
  previewUrls = currentPhotoEntries.map(photoEntryPreviewUrl);
  previewIndex = index;
  const modal = ensurePhotoPreviewModal();
  renderPhotoPreviewFrame();
  modal.classList.add("open");
  const origin = opener || document.activeElement;
  const target = modal.querySelector("button, [tabindex]");
  if (target) target.focus({ preventScroll: true });
  if (origin && origin !== document.body) {
    const watcher = new MutationObserver(() => {
      if (modal.classList.contains("open")) return;
      watcher.disconnect();
      if (document.contains(origin)) origin.focus({ preventScroll: true });
    });
    watcher.observe(modal, { attributes: true, attributeFilter: ["class"] });
  }
}

async function handleSaveItem(e) {
  e.preventDefault();
  const client = getSupabaseClient();
  const saveBtn = document.getElementById("saveBtn");

  const payload = {
    collection: document.getElementById("f-collection").value,
    name: document.getElementById("f-name").value.trim(),
    price: parseFloat(document.getElementById("f-price").value) || 0,
    description: document.getElementById("f-description").value.trim(),
    style: document.getElementById("f-style").value || null,
    active: document.getElementById("f-active").checked
  };

  if (!payload.name) {
    setFormStatus("Name is required.", "error");
    return;
  }

  // Sale price, stock, options, visibility window, tags, SEO.
  if (typeof collectProductExtrasPayload === "function") {
    const extras = collectProductExtrasPayload(payload);
    if (extras.error) {
      setFormStatus(extras.error, "error");
      return;
    }
    Object.assign(payload, extras.values);
  }
  // A new product goes to the end of its category's manual order.
  if (!currentEditId && productExtrasAvailable !== false) {
    const inCollection = productsCache.filter((p) => p.collection === payload.collection);
    payload.sort_order = inCollection.reduce((max, p) => Math.max(max, Number(p.sort_order) || 0), -1) + 1;
  }

  saveBtn.disabled = true;
  setFormStatus("Saving...", null);

  try {
    const finalUrls = [];
    const newPhotoCount = currentPhotoEntries.filter((e) => e.type === "file").length;
    let uploadedCount = 0;
    setPhotoUploadProgress(newPhotoCount ? 0 : null);
    for (const entry of currentPhotoEntries) {
      if (entry.type === "url") {
        finalUrls.push(entry.value);
      } else {
        setFormStatus(`Uploading photo ${uploadedCount + 1} of ${newPhotoCount}...`, null);
        const compressed = await compressImageFile(entry.value);
        const safeName = compressed.name.replace(/[^a-zA-Z0-9.-]/g, "_");
        const path = `${Date.now()}-${safeName}`;
        const { error: uploadError } = await client.storage
          .from("product-photos")
          .upload(path, compressed, { upsert: true });
        if (uploadError) throw new Error("Photo upload failed: " + uploadError.message);
        const { data: pub } = client.storage.from("product-photos").getPublicUrl(path);
        finalUrls.push(pub.publicUrl);
        uploadedCount++;
        setPhotoUploadProgress(Math.round((uploadedCount / newPhotoCount) * 100));
      }
    }
    setPhotoUploadProgress(null);
    payload.images = finalUrls;
    payload.image_url = finalUrls[0] || null;

    const { error, extrasDropped, coloursDropped } = await saveProductPayload(client, payload, currentEditId);
    if (error) throw error;

    let message = currentEditId ? "Product saved." : "Product added.";
    const usedExtras = typeof productExtrasInUse === "function" && productExtrasInUse(payload);
    if (extrasDropped && usedExtras) message += " The fields under More options weren't saved yet. " + PRODUCT_MIGRATION_HINT;
    const coloursLost = coloursDropped && window.ProductColours && ProductColours.inUse(payload);
    if (coloursLost) message += " The colour choices weren't saved yet. Run supabase-migrations/120-colours.sql in Supabase first.";
    resetForm();
    showProductForm(false);
    adminToast(message, { kind: (extrasDropped && usedExtras) || coloursLost ? "error" : "success" });
    await refreshItemList();
  } catch (err) {
    setPhotoUploadProgress(null);
    if (/^Photo upload failed/.test(err.message || "")) setPhotoDropError(err.message);
    setFormStatus(err.message || "Something went wrong saving this product.", "error");
  } finally {
    saveBtn.disabled = false;
  }
}

/* Progress bar in the save bar while new photos upload. null hides it. */
function setPhotoUploadProgress(percent) {
  const bar = document.getElementById("pfUploadProgress");
  const fill = document.getElementById("pfUploadProgressBar");
  if (!bar || !fill) return;
  bar.hidden = percent === null;
  if (percent === null) return;
  bar.setAttribute("aria-valuenow", String(percent));
  fill.style.width = percent + "%";
}

async function handleDelete(id, allItems) {
  const item = allItems.find((d) => String(d.id) === String(id));
  const label = item ? `"${item.name}"` : "this product";
  if (!(await deleteOrTrashProducts([id], label))) return;
  if (String(currentEditId) === String(id)) resetForm(); // number (DB) vs string (data-id)
  await refreshItemList();
}

registerAdminTab("products", {
  panelId: "productsPanel",
  onEnter: () => {
    if (!itemFormIsDirty()) showProductForm(false);
    renderProductList();
  }
});

registerAdminDirtyCheck(itemFormIsDirty);

onAdminInit(() => {
  document.getElementById("itemForm").addEventListener("submit", handleSaveItem);
  document.getElementById("f-photo").addEventListener("change", handlePhotoChange);
  wirePhotoDropzone();
  ["input", "change"].forEach((type) => document.getElementById("itemForm").addEventListener(type, updateItemFormDirtyUI));

  const leaveForm = async () => {
    if (!(await confirmDiscardItemEdits())) return;
    resetForm();
    showProductForm(false);
  };
  document.getElementById("cancelEditBtn").addEventListener("click", leaveForm);
  document.getElementById("productBackBtn").addEventListener("click", leaveForm);
  document.getElementById("addProductBtn").addEventListener("click", async () => {
    if (!(await confirmDiscardItemEdits())) return;
    resetForm();
    showProductForm(true);
    document.getElementById("f-name").focus();
  });

  let itemSearchDebounce = null;
  document.getElementById("itemSearch").addEventListener("input", (e) => {
    clearTimeout(itemSearchDebounce);
    itemSearchDebounce = setTimeout(() => {
      itemSearchQuery = e.target.value;
      renderProductList();
    }, 180);
  });

  wireClickableThumbList("itemList", (id) => {
    const item = productsCache.find((d) => String(d.id) === String(id));
    if (!item) return null;
    const urls = Array.isArray(item.images) && item.images.length ? item.images : (item.image_url ? [item.image_url] : []);
    return { urls, index: 0 };
  });
});
