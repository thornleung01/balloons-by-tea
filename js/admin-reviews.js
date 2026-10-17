/* Admin "Reviews" tab (site group). Real customer reviews the owner has
   received; only published ones appear on the public home page
   (js/reviews.js). Table: `reviews` (supabase-migrations/110-reviews.sql).

   Nothing is pre-filled. Until the migration has been run the tab shows a
   "not set up yet" notice and the public site simply hides its reviews
   section.

   Uses from js/admin-core.js / js/admin-ui.js / js/admin-library.js:
   registerAdminTab, escapeHtml, mustAffect, wireUpRowReorder,
   persistSortOrder, registerAdminDirtyCheck, onAdminInit, adminToast,
   adminConfirm, adminSkeletonList/adminEmptyHtml/adminErrorHtml,
   openPhotoLibrary.

   Staff can read this tab but not change anything: write controls carry
   the `rv-write` class and css/admin-safety.css hides them for
   body.role-staff (the database refuses staff writes regardless).

   Exposes window.AdminReviews = { reload, googleReviewUrl } (used by
   js/admin-reviews-settings.js to keep the "Request a review" box fresh). */
(function () {
  const TABLE = "reviews";
  const MIGRATION = "supabase-migrations/110-reviews.sql";
  const NAME_MAX = 120;
  const DETAIL_MAX = 160;
  const BODY_MAX = 1500;
  const EVENT_MAX = 80;
  const BULK_TYPED_CONFIRM_AT = 5;
  const SOURCES = [
    ["manual", "Typed in / told to me"],
    ["google", "Google"],
    ["instagram", "Instagram"],
    ["rednote", "RedNote"],
    ["other", "Other"]
  ];
  const SOURCE_LABEL = { manual: "Direct", google: "Google", instagram: "Instagram", rednote: "RedNote", other: "Other" };
  const EVENT_SUGGESTIONS = ["Birthday", "Baby shower", "Wedding", "Anniversary", "Graduation", "Corporate event", "Custom order"];
  const FILTERS = [["all", "All"], ["published", "Published"], ["draft", "Draft"], ["featured", "Featured"]];

  if (typeof ADMIN_ICONS === "object" && !ADMIN_ICONS.star) {
    ADMIN_ICONS.star = '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>';
  }

  let cache = [];
  let filter = "all";
  let selected = new Set();
  let editingId = null;
  let formPhoto = "";
  let formSnapshot = null;
  let importRows = [];
  let loaded = false;
  let tableMissing = false;
  let googleUrl = "";
  let rendered = false;

  const $ = (id) => document.getElementById(id);

  /* ---------- helpers ---------- */
  function starSvg(filled) {
    return `<svg class="rv-star${filled ? " is-on" : ""}" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M12 2.5l2.9 6.1 6.6.9-4.8 4.7 1.1 6.6L12 17.6l-5.8 3.2 1.1-6.6-4.8-4.7 6.6-.9z" stroke-linejoin="round"/></svg>`;
  }

  function starsHtml(rating) {
    const n = Number(rating);
    if (!(n >= 1 && n <= 5)) return `<span class="rv-stars rv-stars--none">No rating</span>`;
    let stars = "";
    for (let i = 1; i <= 5; i++) stars += starSvg(i <= n);
    return `<span class="rv-stars" role="img" aria-label="${n} out of 5">${stars}</span>`;
  }

  function norm(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function findDuplicate(name, body, exceptId) {
    const n = norm(name);
    const b = norm(body);
    if (!n || !b) return null;
    return cache.find((r) => String(r.id) !== String(exceptId) && norm(r.author_name) === n && norm(r.body) === b) || null;
  }

  function isMissingTable(error) {
    if (!error) return false;
    const code = String(error.code || "");
    const msg = String(error.message || "");
    return code === "42P01" || code === "PGRST205" || /does not exist|schema cache|could not find the table/i.test(msg);
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(String(iso).length <= 10 ? iso + "T12:00:00" : iso);
    return isNaN(d) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function sortRows(rows) {
    return rows.slice().sort((a, b) =>
      (Number(!!b.featured) - Number(!!a.featured)) ||
      ((a.sort_order || 0) - (b.sort_order || 0)) ||
      (String(b.created_at).localeCompare(String(a.created_at))));
  }

  function visibleRows() {
    if (filter === "published") return cache.filter((r) => r.published);
    if (filter === "draft") return cache.filter((r) => !r.published);
    if (filter === "featured") return cache.filter((r) => r.featured);
    return cache;
  }

  function counts() {
    return {
      all: cache.length,
      published: cache.filter((r) => r.published).length,
      draft: cache.filter((r) => !r.published).length,
      featured: cache.filter((r) => r.featured).length
    };
  }

  function setStatus(message, kind) {
    const el = $("rvStatus");
    if (!el) return;
    el.textContent = message || "";
    el.className = `form-status${kind ? " " + kind : ""}`;
  }

  /* ---------- shell ---------- */
  function renderShell() {
    const root = $("reviewsPanel");
    root.innerHTML = `
      <div class="rv-head">
        <div class="rv-head-text">
          <h2>Reviews</h2>
          <p class="panel-subtitle">Reviews you have actually received from customers. Only published ones show on the home page, featured first, then in the order below. If none are published, the whole section stays hidden. Nothing here is made up or pre-filled.</p>
        </div>
        <div class="rv-head-actions">
          <button type="button" class="btn btn-primary btn-sm rv-write" id="rvAddBtn">Add review</button>
          <button type="button" class="btn btn-outline btn-sm rv-write" id="rvImportBtn">Import from paste</button>
          <button type="button" class="btn btn-outline btn-sm" id="rvRequestBtn" aria-expanded="false" aria-controls="rvRequestBox">Request a review</button>
          <a class="btn btn-outline btn-sm" id="rvPreviewLink" href="index.html#reviews" target="_blank" rel="noopener">Preview on site</a>
        </div>
      </div>

      <section class="rv-request" id="rvRequestBox" hidden aria-label="How to request a review">
        <h3>Asking customers for a review</h3>
        <ol class="rv-steps">
          <li>When an order is done, open it in the Orders tab.</li>
          <li>Pick the <strong>Thank you + review request</strong> message. It includes your Google review link.</li>
          <li>Send it by WhatsApp or email, then add the review here once it arrives.</li>
        </ol>
        <div class="rv-link-row">
          <code class="rv-link" id="rvRequestLink"></code>
          <button type="button" class="btn btn-outline btn-sm" id="rvCopyLinkBtn">Copy link</button>
          <button type="button" class="btn btn-ghost btn-sm" id="rvLinkSettingsBtn">Set the link in Settings</button>
        </div>
      </section>

      <div id="rvNotice"></div>

      <section class="rv-importbox" id="rvImportBox" hidden aria-label="Import reviews from pasted text">
        <h3>Import from paste</h3>
        <p class="field-note">Paste one or many reviews. Separate reviews with a blank line. Start each with a line like <code>Sarah M., 5</code> (name, then rating 1 to 5), then the review text. They are added as drafts, so nothing goes live until you publish it.</p>
        <div class="field">
          <label for="rvImportText">Pasted reviews</label>
          <textarea id="rvImportText" rows="8" placeholder="Sarah M., 5&#10;The arch was perfect for our party.&#10;&#10;James T., 4&#10;Great service and on time."></textarea>
        </div>
        <div class="field">
          <label for="rvImportSource">Where are these from?</label>
          <select id="rvImportSource">${SOURCES.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join("")}</select>
        </div>
        <div id="rvImportPreview"></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-outline" id="rvImportCancel">Close</button>
          <button type="button" class="btn btn-outline" id="rvImportPreviewBtn">Preview</button>
          <button type="button" class="btn btn-primary" id="rvImportAddBtn" disabled>Add as drafts</button>
        </div>
      </section>

      <section class="rv-formcard" id="rvFormCard" hidden aria-labelledby="rvFormTitle">
        <h3 id="rvFormTitle">Add a review</h3>
        <form id="rvForm" novalidate>
          <div class="rv-grid">
            <div class="field">
              <label for="rv-name">Customer name</label>
              <input id="rv-name" type="text" maxlength="${NAME_MAX}" required autocomplete="off" placeholder="e.g. Sarah M."/>
              <p class="field-note">First name and initial is fine. Use their name as they gave it.</p>
            </div>
            <div class="field">
              <label for="rv-detail">Detail (optional)</label>
              <input id="rv-detail" type="text" maxlength="${DETAIL_MAX}" autocomplete="off" placeholder="e.g. Birthday party, Scarborough"/>
            </div>
          </div>
          <fieldset class="rv-ratingset">
            <legend>Rating</legend>
            <div class="rv-rating" id="rvRating">
              ${[1, 2, 3, 4, 5].map((n) => `
                <label class="rv-rate-opt" for="rv-rate-${n}">
                  <input type="radio" name="rv-rating" id="rv-rate-${n}" value="${n}"/>
                  <span class="rv-rate-face">${starSvg(true)}<span class="rv-rate-num">${n}</span></span>
                  <span class="visually-hidden">${n} out of 5</span>
                </label>`).join("")}
              <label class="rv-rate-opt rv-rate-none" for="rv-rate-0">
                <input type="radio" name="rv-rating" id="rv-rate-0" value="" checked/>
                <span class="rv-rate-face">No rating</span>
              </label>
            </div>
          </fieldset>
          <div class="field">
            <label for="rv-body">Review</label>
            <textarea id="rv-body" rows="5" maxlength="${BODY_MAX}" required></textarea>
            <p class="field-note"><span id="rvCount">0 / ${BODY_MAX}</span>. Long reviews are shortened to about 300 characters on the home page.</p>
            <p class="field-note is-error" id="rvDupNote" hidden></p>
          </div>
          <div class="rv-grid">
            <div class="field">
              <label for="rv-source">Where it came from</label>
              <select id="rv-source">${SOURCES.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join("")}</select>
            </div>
            <div class="field">
              <label for="rv-url">Link to the original (optional)</label>
              <input id="rv-url" type="url" inputmode="url" maxlength="500" autocomplete="off" placeholder="https://"/>
            </div>
            <div class="field">
              <label for="rv-event">Event type (optional)</label>
              <input id="rv-event" type="text" maxlength="${EVENT_MAX}" list="rvEventOptions" autocomplete="off"/>
              <datalist id="rvEventOptions">${EVENT_SUGGESTIONS.map((e) => `<option value="${escapeHtml(e)}"></option>`).join("")}</datalist>
            </div>
            <div class="field">
              <label for="rv-date">Date received (optional)</label>
              <input id="rv-date" type="date"/>
            </div>
          </div>
          <div class="field">
            <span class="rv-label" id="rvPhotoLabel">Photo (optional)</span>
            <div class="rv-photo" aria-labelledby="rvPhotoLabel">
              <div class="rv-photo-thumb" id="rvPhotoThumb" hidden><img id="rvPhotoImg" src="" alt=""/></div>
              <button type="button" class="btn btn-outline btn-sm" id="rvPhotoPick">Choose from library</button>
              <button type="button" class="btn btn-ghost btn-sm" id="rvPhotoClear" hidden>Remove photo</button>
            </div>
            <p class="field-note">A photo the customer sent you, with their permission.</p>
          </div>
          <div class="rv-checks">
            <label class="rv-check" for="rv-published"><input id="rv-published" type="checkbox"/> <span>Published (show on the home page)</span></label>
            <label class="rv-check" for="rv-featured"><input id="rv-featured" type="checkbox"/> <span>Featured (shown first)</span></label>
          </div>
          <div class="form-status" id="rvFormStatus" role="status" aria-live="polite"></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-outline" id="rvFormCancel">Cancel</button>
            <button type="submit" class="btn btn-primary" id="rvSaveBtn">Save review</button>
          </div>
        </form>
      </section>

      <div class="rv-toolbar" id="rvToolbar">
        <div class="orders-filter rv-filters" id="rvFilters" role="group" aria-label="Filter reviews"></div>
      </div>
      <div class="rv-bulk rv-write" id="rvBulk" hidden role="region" aria-label="Bulk actions">
        <span class="rv-bulk-count" id="rvBulkCount" aria-live="polite"></span>
        <button type="button" class="btn btn-outline btn-sm" id="rvBulkPublish">Publish</button>
        <button type="button" class="btn btn-outline btn-sm" id="rvBulkUnpublish">Unpublish</button>
        <button type="button" class="btn btn-outline btn-sm rv-danger" id="rvBulkDelete">Delete</button>
        <button type="button" class="btn btn-ghost btn-sm" id="rvBulkClear">Clear</button>
      </div>
      <div class="form-status" id="rvStatus" role="status" aria-live="polite"></div>
      <div id="rvList" class="rv-list">${adminSkeletonList(3)}</div>
    `;
    wireShell();
    rendered = true;
  }

  function wireShell() {
    $("rvAddBtn").addEventListener("click", () => openForm(null));
    $("rvImportBtn").addEventListener("click", toggleImport);
    $("rvImportCancel").addEventListener("click", () => { $("rvImportBox").hidden = true; });
    $("rvImportPreviewBtn").addEventListener("click", previewImport);
    $("rvImportAddBtn").addEventListener("click", addImported);
    $("rvImportText").addEventListener("input", () => { importRows = []; $("rvImportPreview").innerHTML = ""; $("rvImportAddBtn").disabled = true; });
    $("rvRequestBtn").addEventListener("click", toggleRequestBox);
    $("rvCopyLinkBtn").addEventListener("click", copyRequestLink);
    $("rvLinkSettingsBtn").addEventListener("click", openReviewSettings);

    $("rvForm").addEventListener("submit", saveForm);
    $("rvFormCancel").addEventListener("click", cancelForm);
    $("rv-body").addEventListener("input", () => { updateCounter(); updateDupNote(); });
    $("rv-name").addEventListener("input", updateDupNote);
    $("rvPhotoPick").addEventListener("click", () => {
      if (typeof openPhotoLibrary !== "function") { adminToast("The photo library isn't available.", { kind: "error" }); return; }
      openPhotoLibrary({
        subtitle: "Pick one photo to show with this review.",
        onAdd: (urls) => { if (urls && urls[0]) { formPhoto = urls[0]; renderFormPhoto(); } }
      });
    });
    $("rvPhotoClear").addEventListener("click", () => { formPhoto = ""; renderFormPhoto(); });

    $("rvFilters").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-filter]");
      if (!btn) return;
      filter = btn.dataset.filter;
      selected.clear();
      renderAll();
    });

    const list = $("rvList");
    list.addEventListener("click", onListClick);
    list.addEventListener("change", onListChange);
    // Rows are only draggable while the handle is held, so text can still be selected.
    list.addEventListener("pointerdown", (e) => {
      const handle = e.target.closest(".drag-handle");
      const row = e.target.closest(".draggable-row");
      if (handle && row) row.setAttribute("draggable", "true");
    });
    const undrag = () => list.querySelectorAll('.draggable-row[draggable="true"]').forEach((r) => r.setAttribute("draggable", "false"));
    list.addEventListener("pointerup", undrag);
    list.addEventListener("dragend", undrag);

    $("rvBulkPublish").addEventListener("click", () => bulkSet({ published: true }, "published"));
    $("rvBulkUnpublish").addEventListener("click", () => bulkSet({ published: false }, "unpublished"));
    $("rvBulkDelete").addEventListener("click", bulkDelete);
    $("rvBulkClear").addEventListener("click", () => { selected.clear(); renderAll(); });
  }

  /* ---------- loading ---------- */
  async function loadGoogleUrl(client) {
    try {
      const { data } = await client.from("site_settings").select("value").eq("key", "review_google_url").maybeSingle();
      googleUrl = data && data.value ? String(data.value).trim() : "";
    } catch (e) { googleUrl = ""; }
    renderRequestLink();
  }

  async function load() {
    if (!rendered) renderShell();
    const client = getSupabaseClient();
    const list = $("rvList");
    if (!loaded) list.innerHTML = adminSkeletonList(3);
    loadGoogleUrl(client);
    const { data, error } = await client.from(TABLE).select("*").order("sort_order", { ascending: true }).order("created_at", { ascending: false });
    if (error) {
      loaded = true;
      if (isMissingTable(error)) {
        tableMissing = true;
        renderNotSetUp();
      } else {
        tableMissing = false;
        showUsable(true);
        list.innerHTML = adminErrorHtml("Couldn't load reviews: " + error.message, "Try again");
        const retry = list.querySelector("[data-retry]");
        if (retry) retry.addEventListener("click", load);
      }
      return;
    }
    loaded = true;
    tableMissing = false;
    cache = sortRows(data || []);
    const ids = new Set(cache.map((r) => String(r.id)));
    selected = new Set([...selected].filter((id) => ids.has(String(id))));
    showUsable(true);
    $("rvNotice").innerHTML = "";
    renderAll();
  }

  function showUsable(on) {
    ["rvToolbar", "rvList"].forEach((id) => { const el = $(id); if (el) el.hidden = !on; });
    ["rvAddBtn", "rvImportBtn"].forEach((id) => { const el = $(id); if (el) el.disabled = !on; });
  }

  function renderNotSetUp() {
    showUsable(false);
    $("rvFormCard").hidden = true;
    $("rvImportBox").hidden = true;
    $("rvBulk").hidden = true;
    $("rvNotice").innerHTML = adminErrorHtml(`Reviews aren't set up yet. Run ${MIGRATION} in your Supabase SQL Editor, then reopen this tab. Until then the home page hides its reviews section.`);
  }

  /* ---------- list ---------- */
  function renderAll() {
    renderFilters();
    renderList();
    renderBulk();
  }

  function renderFilters() {
    const c = counts();
    $("rvFilters").innerHTML = FILTERS.map(([key, label]) =>
      `<button type="button" class="orders-filter-btn${filter === key ? " active" : ""}" data-filter="${key}" aria-pressed="${filter === key}">${label} <span class="orders-filter-count">${c[key]}</span></button>`
    ).join("");
  }

  function renderList() {
    const list = $("rvList");
    const rows = visibleRows();
    if (!cache.length) {
      list.innerHTML = adminEmptyHtml("No reviews yet", "No reviews yet. Add real customer reviews you have received, then publish them.");
      return;
    }
    if (!rows.length) {
      list.innerHTML = adminEmptyHtml("Nothing here", `No ${filter === "featured" ? "featured" : filter} reviews. Pick another filter above.`);
      return;
    }
    const reorderable = filter === "all";
    list.innerHTML = `
      <div class="rv-selectall rv-write">
        <label class="rv-check" for="rvSelectAll"><input type="checkbox" id="rvSelectAll"${rows.length && rows.every((r) => selected.has(String(r.id))) ? " checked" : ""}/> <span>Select all shown</span></label>
      </div>
      ${rows.map((r, i) => rowHtml(r, i, reorderable)).join("")}
    `;
    if (reorderable) wireUpRowReorder(list, ".draggable-row", cache, persistOrder);
  }

  function rowHtml(r, i, reorderable) {
    const id = escapeHtml(r.id);
    const sel = selected.has(String(r.id));
    const name = escapeHtml(r.author_name);
    const meta = [r.author_detail, r.event_type, formatDate(r.reviewed_on)].filter(Boolean).map(escapeHtml).join(" &middot; ");
    const sourceBadge = r.source && r.source !== "manual"
      ? `<span class="a-badge a-badge--info">${escapeHtml(SOURCE_LABEL[r.source] || r.source)}</span>` : "";
    return `
      <div class="admin-item-row rv-row${reorderable ? " draggable-row" : ""}${r.published ? "" : " inactive"}" data-id="${id}" data-index="${i}"${reorderable ? ' draggable="false"' : ""}>
        <label class="rv-selbox rv-write" title="Select this review"><input type="checkbox" class="rv-select" data-id="${id}" aria-label="Select review by ${name}"${sel ? " checked" : ""}/></label>
        ${reorderable ? '<span class="drag-handle rv-write" aria-hidden="true" title="Drag to reorder">&#8942;&#8942;</span>' : ""}
        <div class="admin-item-body rv-body">
          <div class="rv-row-head">
            ${starsHtml(r.rating)}
            <strong class="rv-name">${name}</strong>
            <span class="a-badge ${r.published ? "a-badge--success" : "a-badge--status-hidden"}">${r.published ? "Published" : "Draft"}</span>
            ${r.featured ? '<span class="a-badge a-badge--status-featured">Featured</span>' : ""}
            ${sourceBadge}
          </div>
          <p class="rv-text">${escapeHtml(r.body)}</p>
          ${meta ? `<div class="meta">${meta}</div>` : ""}
        </div>
        <div class="admin-item-actions rv-actions">
          <label class="site-switch rv-switch rv-write" title="Show this review on the home page">
            <span class="toggle-switch"><input type="checkbox" class="rv-publish" data-id="${id}" aria-label="Published: review by ${name}"${r.published ? " checked" : ""}/><span class="toggle-slider"></span></span>
            <span class="site-switch-text">Published</span>
          </label>
          <label class="site-switch rv-switch rv-write" title="Show this review before the others">
            <span class="toggle-switch"><input type="checkbox" class="rv-feature" data-id="${id}" aria-label="Featured: review by ${name}"${r.featured ? " checked" : ""}/><span class="toggle-slider"></span></span>
            <span class="site-switch-text">Featured</span>
          </label>
          <button type="button" class="rv-edit rv-write" data-id="${id}">Edit</button>
          <button type="button" class="danger rv-delete rv-write" data-id="${id}">Delete</button>
        </div>
      </div>`;
  }

  function renderBulk() {
    const bar = $("rvBulk");
    bar.hidden = selected.size === 0;
    $("rvBulkCount").textContent = `${selected.size} selected`;
  }

  /* ---------- list events ---------- */
  function rowById(id) { return cache.find((r) => String(r.id) === String(id)); }

  function onListClick(e) {
    const edit = e.target.closest(".rv-edit");
    if (edit) { const r = rowById(edit.dataset.id); if (r) openForm(r); return; }
    const del = e.target.closest(".rv-delete");
    if (del) deleteOne(del.dataset.id);
  }

  function onListChange(e) {
    const t = e.target;
    if (t.id === "rvSelectAll") {
      visibleRows().forEach((r) => { if (t.checked) selected.add(String(r.id)); else selected.delete(String(r.id)); });
      renderAll();
      return;
    }
    if (t.classList.contains("rv-select")) {
      if (t.checked) selected.add(String(t.dataset.id)); else selected.delete(String(t.dataset.id));
      renderBulk();
      const all = $("rvSelectAll");
      if (all) all.checked = visibleRows().every((r) => selected.has(String(r.id)));
      return;
    }
    if (t.classList.contains("rv-publish")) toggleField(t, "published");
    else if (t.classList.contains("rv-feature")) toggleField(t, "featured");
  }

  async function toggleField(input, field) {
    const client = getSupabaseClient();
    const value = input.checked;
    input.disabled = true;
    const { error } = await mustAffect(client.from(TABLE).update({ [field]: value }).eq("id", input.dataset.id));
    if (error) {
      adminToast("Couldn't update: " + error.message, { kind: "error" });
      input.checked = !value;
      input.disabled = false;
      return;
    }
    await load();
  }

  async function persistOrder(rows) {
    await persistSortOrder(TABLE, rows, load);
  }

  async function deleteOne(id) {
    const r = rowById(id);
    if (!r) return;
    const ok = await adminConfirm({ title: `Delete the review by ${r.author_name}?`, message: "This can't be undone. To keep it but take it off the site, switch Published off instead.", confirmLabel: "Delete review", danger: true });
    if (!ok) return;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).delete().eq("id", id));
    if (error) { adminToast("Couldn't delete: " + error.message, { kind: "error" }); return; }
    if (String(editingId) === String(id)) closeForm();
    selected.delete(String(id));
    adminToast("Review deleted.", { kind: "success" });
    await load();
  }

  async function bulkSet(patch, word) {
    const ids = [...selected];
    if (!ids.length) return;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).update(patch).in("id", ids));
    if (error) { adminToast("Couldn't update: " + error.message, { kind: "error" }); return; }
    adminToast(`${ids.length} review${ids.length === 1 ? "" : "s"} ${word}.`, { kind: "success" });
    selected.clear();
    await load();
  }

  async function bulkDelete() {
    const ids = [...selected];
    if (!ids.length) return;
    const big = ids.length >= BULK_TYPED_CONFIRM_AT;
    const ok = await adminConfirm({
      title: `Delete ${ids.length} review${ids.length === 1 ? "" : "s"}?`,
      message: big ? "This can't be undone. Type delete to confirm." : "This can't be undone.",
      confirmLabel: "Delete reviews",
      danger: true,
      requireText: big ? "delete" : undefined
    });
    if (!ok) return;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).delete().in("id", ids));
    if (error) { adminToast("Couldn't delete: " + error.message, { kind: "error" }); return; }
    adminToast(`${ids.length} review${ids.length === 1 ? "" : "s"} deleted.`, { kind: "success" });
    selected.clear();
    closeForm();
    await load();
  }

  /* ---------- add / edit form ---------- */
  function formValues() {
    const rating = document.querySelector('input[name="rv-rating"]:checked');
    return {
      author_name: $("rv-name").value.trim(),
      author_detail: $("rv-detail").value.trim(),
      rating: rating && rating.value ? Number(rating.value) : null,
      body: $("rv-body").value.trim(),
      source: $("rv-source").value,
      source_url: $("rv-url").value.trim(),
      event_type: $("rv-event").value.trim(),
      photo_url: formPhoto,
      reviewed_on: $("rv-date").value,
      published: $("rv-published").checked,
      featured: $("rv-featured").checked
    };
  }

  function formIsDirty() {
    const card = $("rvFormCard");
    if (!card || card.hidden || formSnapshot === null) return false;
    return JSON.stringify(formValues()) !== formSnapshot;
  }

  function updateCounter() {
    const n = $("rv-body").value.length;
    $("rvCount").textContent = `${n} / ${BODY_MAX}`;
  }

  function updateDupNote() {
    const note = $("rvDupNote");
    const dup = findDuplicate($("rv-name").value, $("rv-body").value, editingId);
    note.hidden = !dup;
    note.textContent = dup ? `You already have a review from ${dup.author_name} with this exact text. Check it isn't a duplicate.` : "";
  }

  function renderFormPhoto() {
    $("rvPhotoThumb").hidden = !formPhoto;
    $("rvPhotoClear").hidden = !formPhoto;
    $("rvPhotoImg").src = formPhoto || "";
    $("rvPhotoPick").textContent = formPhoto ? "Change photo" : "Choose from library";
  }

  async function openForm(row) {
    if (tableMissing) return;
    if (formIsDirty() && (!row || String(editingId) !== String(row.id))
      && !(await adminConfirm({ title: "Discard unsaved changes?", message: "You have unsaved changes in the review form. Discard them and continue?", confirmLabel: "Discard", danger: true }))) return;
    $("rvImportBox").hidden = true;
    editingId = row ? row.id : null;
    $("rvForm").reset();
    $("rv-name").value = row ? row.author_name || "" : "";
    $("rv-detail").value = row ? row.author_detail || "" : "";
    const rate = row && row.rating ? String(row.rating) : "";
    const radio = document.querySelector(`input[name="rv-rating"][value="${rate}"]`);
    if (radio) radio.checked = true;
    $("rv-body").value = row ? row.body || "" : "";
    $("rv-source").value = row ? row.source || "manual" : "manual";
    $("rv-url").value = row ? row.source_url || "" : "";
    $("rv-event").value = row ? row.event_type || "" : "";
    $("rv-date").value = row ? row.reviewed_on || "" : "";
    $("rv-published").checked = row ? !!row.published : false;
    $("rv-featured").checked = row ? !!row.featured : false;
    formPhoto = row ? row.photo_url || "" : "";
    renderFormPhoto();
    updateCounter();
    updateDupNote();
    $("rvFormTitle").textContent = row ? "Edit review" : "Add a review";
    $("rvSaveBtn").textContent = row ? "Save changes" : "Save review";
    $("rvFormStatus").textContent = "";
    $("rvFormStatus").className = "form-status";
    $("rvFormCard").hidden = false;
    formSnapshot = JSON.stringify(formValues());
    $("rvFormCard").scrollIntoView({ behavior: "smooth", block: "start" });
    $("rv-name").focus({ preventScroll: true });
  }

  function closeForm() {
    editingId = null;
    formSnapshot = null;
    $("rvFormCard").hidden = true;
  }

  async function cancelForm() {
    if (formIsDirty() && !(await adminConfirm({ title: "Discard unsaved changes?", message: "Discard your changes to this review?", confirmLabel: "Discard", danger: true }))) return;
    closeForm();
  }

  function formError(message) {
    const el = $("rvFormStatus");
    el.textContent = message;
    el.className = "form-status error";
  }

  async function saveForm(e) {
    e.preventDefault();
    const v = formValues();
    if (!v.author_name) { formError("Enter the customer's name."); $("rv-name").focus(); return; }
    if (!v.body) { formError("Enter the review text."); $("rv-body").focus(); return; }
    if (v.body.length > BODY_MAX) { formError(`The review is over ${BODY_MAX} characters.`); return; }
    if (v.source_url && !/^https?:\/\//i.test(v.source_url)) { formError("The link must start with https://"); $("rv-url").focus(); return; }
    const dup = findDuplicate(v.author_name, v.body, editingId);
    if (dup && !(await adminConfirm({ title: "Possible duplicate", message: `There is already a review from ${dup.author_name} with this exact text. Save it anyway?`, confirmLabel: "Save anyway" }))) return;

    const payload = {
      author_name: v.author_name,
      author_detail: v.author_detail || null,
      rating: v.rating,
      body: v.body,
      source: v.source,
      source_url: v.source_url || null,
      event_type: v.event_type || null,
      photo_url: v.photo_url || null,
      reviewed_on: v.reviewed_on || null,
      published: v.published,
      featured: v.featured
    };
    const btn = $("rvSaveBtn");
    btn.disabled = true;
    $("rvFormStatus").textContent = "Saving...";
    $("rvFormStatus").className = "form-status";
    try {
      const client = getSupabaseClient();
      let error;
      if (editingId) ({ error } = await mustAffect(client.from(TABLE).update(payload).eq("id", editingId)));
      else ({ error } = await client.from(TABLE).insert(payload));
      if (error) throw error;
      const wasEdit = !!editingId;
      closeForm();
      adminToast(wasEdit ? "Review updated." : (payload.published ? "Review added and published." : "Review added as a draft."), { kind: "success" });
      await load();
    } catch (err) {
      formError(err.message || "Something went wrong saving this review.");
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- import from paste ---------- */
  function toggleImport() {
    if (tableMissing) return;
    const box = $("rvImportBox");
    box.hidden = !box.hidden;
    if (!box.hidden) {
      $("rvFormCard").hidden = true;
      editingId = null;
      formSnapshot = null;
      $("rvImportText").focus();
    }
  }

  function parseImport(text) {
    const blocks = String(text || "").replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    return blocks.map((block) => {
      const lines = block.split("\n");
      const first = lines[0].trim();
      let name = first;
      let rating = null;
      const m = first.match(/^(.*?)[,;|\t]\s*([1-5])\s*(?:\/\s*5|stars?|★)*\s*$/i);
      if (m) { name = m[1].trim(); rating = Number(m[2]); }
      const body = lines.slice(1).join(" ").replace(/\s+/g, " ").trim();
      let problem = "";
      if (!name) problem = "No name";
      else if (name.length > NAME_MAX) problem = "Name too long";
      else if (!body) problem = "No review text";
      else if (body.length > BODY_MAX) problem = "Text too long";
      const dup = !problem && (findDuplicate(name, body, null) ? true : false);
      return { name, rating, body, problem, dup };
    });
  }

  function previewImport() {
    importRows = parseImport($("rvImportText").value);
    const box = $("rvImportPreview");
    if (!importRows.length) {
      box.innerHTML = `<p class="field-note">Nothing to import yet. Paste at least one review.</p>`;
      $("rvImportAddBtn").disabled = true;
      return;
    }
    const seen = new Set();
    importRows.forEach((r) => {
      const key = norm(r.name) + "|" + norm(r.body);
      if (!r.problem && seen.has(key)) r.dup = true;
      seen.add(key);
      r.include = !r.problem && !r.dup;
    });
    box.innerHTML = `<div class="rv-import-list">${importRows.map((r, i) => `
      <label class="rv-import-row${r.problem ? " is-bad" : ""}" for="rvImp${i}">
        <input type="checkbox" id="rvImp${i}" data-imp="${i}"${r.include ? " checked" : ""}${r.problem ? " disabled" : ""}/>
        <span class="rv-import-main">
          <span class="rv-row-head">${starsHtml(r.rating)} <strong class="rv-name">${escapeHtml(r.name || "(no name)")}</strong>
            ${r.problem ? `<span class="a-badge a-badge--danger">${escapeHtml(r.problem)}</span>` : r.dup ? '<span class="a-badge a-badge--warning">Possible duplicate</span>' : '<span class="a-badge a-badge--success">Ready</span>'}
          </span>
          <span class="rv-text">${escapeHtml(r.body)}</span>
        </span>
      </label>`).join("")}</div>`;
    box.querySelectorAll("[data-imp]").forEach((cb) => cb.addEventListener("change", () => {
      importRows[Number(cb.dataset.imp)].include = cb.checked;
      updateImportButton();
    }));
    updateImportButton();
  }

  function updateImportButton() {
    const n = importRows.filter((r) => r.include).length;
    const btn = $("rvImportAddBtn");
    btn.disabled = n === 0;
    btn.textContent = n ? `Add ${n} as draft${n === 1 ? "" : "s"}` : "Add as drafts";
  }

  async function addImported() {
    const rows = importRows.filter((r) => r.include).map((r) => ({
      author_name: r.name,
      rating: r.rating,
      body: r.body,
      source: $("rvImportSource").value,
      published: false,
      featured: false
    }));
    if (!rows.length) return;
    const btn = $("rvImportAddBtn");
    btn.disabled = true;
    const { error } = await getSupabaseClient().from(TABLE).insert(rows);
    if (error) {
      adminToast("Couldn't import: " + error.message, { kind: "error" });
      btn.disabled = false;
      return;
    }
    adminToast(`${rows.length} review${rows.length === 1 ? "" : "s"} added as drafts. Publish the ones you want shown.`, { kind: "success" });
    $("rvImportText").value = "";
    $("rvImportPreview").innerHTML = "";
    importRows = [];
    $("rvImportBox").hidden = true;
    filter = "draft";
    await load();
  }

  /* ---------- request a review ---------- */
  function renderRequestLink() {
    const code = $("rvRequestLink");
    if (!code) return;
    code.textContent = googleUrl || "No Google review link saved yet.";
    code.classList.toggle("is-empty", !googleUrl);
    $("rvCopyLinkBtn").hidden = !googleUrl;
  }

  function toggleRequestBox() {
    const box = $("rvRequestBox");
    box.hidden = !box.hidden;
    $("rvRequestBtn").setAttribute("aria-expanded", String(!box.hidden));
  }

  async function copyRequestLink() {
    if (!googleUrl) return;
    try {
      await navigator.clipboard.writeText(googleUrl);
      adminToast("Review link copied.", { kind: "success" });
    } catch (err) {
      adminToast("Couldn't copy. Select the link and copy it by hand.", { kind: "error" });
    }
  }

  function openReviewSettings() {
    if (typeof adminNavigate === "function") adminNavigate("business");
    if (typeof showSettingsSection === "function") showSettingsSection("reviews-settings", { scroll: false });
  }

  /* ---------- registration ---------- */
  registerAdminTab("reviews", { btnId: "tabReviewsBtn", panelId: "reviewsPanel", label: "Reviews", group: "site", icon: "star", order: 15, onEnter: load });
  registerAdminDirtyCheck(formIsDirty);

  window.AdminReviews = {
    reload: () => (rendered ? load() : Promise.resolve()),
    googleReviewUrl: () => googleUrl,
    setGoogleReviewUrl: (url) => { googleUrl = String(url || "").trim(); renderRequestLink(); }
  };
})();
