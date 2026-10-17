/* Admin "Colours" palette manager (Settings > Colours).

   The palette is the owner's one list of balloon colours:
     [{ name, hex, finish?: 'matte'|'chrome'|'metallic'|'pastel'|'clear', available?: boolean }]
   saved as JSON text in site_settings under the key `balloon_palette`, the
   same table and save path as the rest of Settings (so the audit log and the
   Settings history, via recordContentHistory, cover it). Nothing is saved
   until "Save colours" is pressed.

   Shared helpers (js/colours.js, window.AuraColours) do the colour maths and
   normalising. Other admin scripts use:
     AdminColours.palette()          the saved palette (sync, [] until loaded)
     AdminColours.ready()            Promise that resolves once it has loaded
     AdminColours.reload()           re-read it from the database
     AdminColours.usage()            Map(lowercase name -> [{id, name}]) of the
                                     products that list each colour, or null
     document event "admin-palette-changed" after a load or a save */
(function () {
  "use strict";

  const KEY = "balloon_palette";
  const FINISH_LABELS = { "": "No finish", matte: "Matte", chrome: "Chrome", metallic: "Metallic", pastel: "Pastel", clear: "Clear" };

  /* Neutral starter list, offered only while the palette is empty. */
  const STARTER = [
    ["Pastel pink", "#f9c9d6", "pastel"], ["Blush", "#f4c2c2", "pastel"], ["Coral", "#ff7f6e", "matte"],
    ["Red", "#d62828", "matte"], ["Burgundy", "#7b1e3a", "matte"], ["Orange", "#f77f00", "matte"],
    ["Peach", "#ffcba4", "pastel"], ["Yellow", "#ffd23f", "matte"], ["Mint", "#b8e6cf", "pastel"],
    ["Sage", "#9caf88", "matte"], ["Emerald", "#1b7a52", "matte"], ["Teal", "#1a8a8a", "matte"],
    ["Baby blue", "#b9dcf3", "pastel"], ["Royal blue", "#2a4db5", "matte"], ["Navy", "#1f2a55", "matte"],
    ["Lavender", "#cdb4e6", "pastel"], ["Purple", "#6a3d9a", "matte"], ["White", "#ffffff", "matte"],
    ["Ivory", "#fffff0", "matte"], ["Black", "#111111", "matte"], ["Gold", "#d4af37", "metallic"],
    ["Rose gold", "#e0a99b", "metallic"], ["Silver", "#c0c0c0", "metallic"], ["Chrome gold", "#e6c15a", "chrome"],
    ["Chrome silver", "#d9dce0", "chrome"]
  ];

  let saved = [];            // normalized palette as last loaded / saved
  let draft = [];            // working copy: [{ uid, name, hex, finish, available, orig }]
  let loaded = false;
  let loadError = "";
  let usageMap = null;       // Map(lowercase name -> [{ id, name }]) | null
  let editingUid = null;     // uid being edited, "new" for the add form, or null
  let uidSeq = 0;
  let readyPromise = null;
  let root = null;
  let dragUid = null;
  let busy = false;

  const C = () => window.AuraColours;
  const client = () => (typeof getSupabaseClient === "function" ? getSupabaseClient() : null);
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));

  function toDraft(list) {
    return list.map((c) => ({ uid: ++uidSeq, name: c.name, hex: c.hex, finish: c.finish || "", available: c.available !== false, orig: c.name }));
  }
  function plain(list) {
    return list.map((c) => {
      const out = { name: c.name, hex: c.hex };
      if (c.finish) out.finish = c.finish;
      out.available = c.available !== false;
      return out;
    });
  }
  const signature = (list) => JSON.stringify(plain(list));
  const isDirty = () => loaded && signature(draft) !== signature(saved);

  /* ===== Loading / saving ===== */

  async function fetchPalette() {
    const db = client();
    if (!db) return { list: [], error: "" };
    const { data, error } = await db.from("site_settings").select("key,value").eq("key", KEY);
    if (error) return { list: [], error: error.message || "Couldn't load the colours." };
    const row = (data || []).find((r) => r.key === KEY);
    return { list: row ? C().normalizePalette(row.value) : [], error: "" };
  }

  async function fetchUsage() {
    const db = client();
    if (!db) return null;
    const { data, error } = await db.from("products").select("id,name,colors");
    if (error) return null; // colors column missing (120-colours.sql not run)
    const map = new Map();
    (data || []).forEach((p) => {
      C().normalizeColours(p.colors).forEach((c) => {
        const k = c.name.toLowerCase();
        if (!map.has(k)) map.set(k, []);
        map.get(k).push({ id: p.id, name: p.name });
      });
    });
    return map;
  }

  async function load(force) {
    if (readyPromise && !force) return readyPromise;
    readyPromise = (async () => {
      const res = await fetchPalette();
      loadError = res.error;
      if (!res.error) { saved = res.list; draft = toDraft(saved); loaded = true; }
      document.dispatchEvent(new CustomEvent("admin-palette-changed"));
      return saved;
    })();
    return readyPromise;
  }

  function productsUsing(name) {
    return usageMap ? (usageMap.get(String(name).toLowerCase()) || []) : [];
  }

  /* Updates the products that list a renamed / removed colour. */
  async function syncProducts(renames, removals) {
    const db = client();
    if (!db || !usageMap) return { failed: 0 };
    const { data, error } = await db.from("products").select("id,colors");
    if (error) return { failed: 0 };
    let failed = 0;
    for (const p of data || []) {
      const list = C().normalizeColours(p.colors);
      let changed = false;
      const next = [];
      list.forEach((c) => {
        const k = c.name.toLowerCase();
        if (removals.has(k)) { changed = true; return; }
        const to = renames.get(k);
        if (to) { changed = true; next.push({ name: to.name, hex: to.hex }); return; }
        next.push(c);
      });
      if (!changed) continue;
      const { error: err } = await mustAffect(db.from("products").update({ colors: next }).eq("id", p.id));
      if (err) failed++;
    }
    return { failed };
  }

  async function save() {
    if (busy || !isDirty()) return;
    const db = client();
    if (!db) return;
    busy = true;
    renderSaveBar();
    try {
      const next = C().normalizePalette(plain(draft));
      // Renames and removals of colours that products still list.
      const renames = new Map();
      const removals = new Set();
      const keptOrig = new Set(draft.map((d) => (d.orig || "").toLowerCase()).filter(Boolean));
      draft.forEach((d) => {
        if (d.orig && d.orig.toLowerCase() !== d.name.toLowerCase() && productsUsing(d.orig).length) renames.set(d.orig.toLowerCase(), { name: d.name, hex: d.hex });
      });
      saved.forEach((s) => {
        const k = s.name.toLowerCase();
        if (!keptOrig.has(k) && productsUsing(s.name).length) removals.add(k);
      });
      if (typeof ensureContentHistoryBaseline === "function" && typeof fetchSettingsSnapshot === "function") {
        await ensureContentHistoryBaseline("settings", async () => fetchSettingsSnapshot(db));
      }
      const { error } = await mustAffect(db.from("site_settings").upsert([{ key: KEY, value: JSON.stringify(next) }], { onConflict: "key" }));
      if (error) throw error;
      saved = next;
      draft = toDraft(saved);
      editingUid = null;
      if (typeof recordContentHistory === "function" && typeof fetchSettingsSnapshot === "function") {
        recordContentHistory("settings", async () => fetchSettingsSnapshot(db), "Changed Balloon colours");
      }
      let message = "Colours saved.";
      if (renames.size || removals.size) {
        const res = await syncProducts(renames, removals);
        message = res.failed ? `Colours saved, but ${res.failed} product${res.failed === 1 ? "" : "s"} couldn't be updated. Open them and check their colours.` : "Colours saved and products updated.";
        usageMap = await fetchUsage();
      }
      adminToast(message, { kind: res_kind(message) });
      document.dispatchEvent(new CustomEvent("admin-palette-changed"));
    } catch (err) {
      adminToast("Couldn't save the colours: " + (err && err.message ? err.message : "something went wrong"), { kind: "error" });
    } finally {
      busy = false;
      render();
    }
  }
  const res_kind = (m) => (/couldn't be updated/.test(m) ? "error" : "success");

  /* ===== Rendering ===== */

  function swatchTile(c, i) {
    const n = productsUsing(c.name).length;
    const ink = C().isLight(c.hex) ? "is-ink-dark" : "is-ink-light";
    const stock = c.available
      ? `<span class="a-badge a-badge--success a-badge--xs">In stock</span>`
      : `<span class="a-badge a-badge--neutral a-badge--xs">Out of stock</span>`;
    const used = usageMap ? `<span class="pal-used">${n ? `On ${n} product${n === 1 ? "" : "s"}` : "Not on any product"}</span>` : "";
    return `
      <li class="pal-tile${c.available ? "" : " is-unavailable"}${editingUid === c.uid ? " is-editing" : ""}" data-uid="${c.uid}" draggable="true">
        <div class="pal-swatch ${ink}" data-sw="${esc(c.hex)}">
          <span class="pal-swatch-name">${esc(c.name)}</span>
          <span class="pal-grip" aria-hidden="true" title="Drag to reorder">&#8942;&#8942;</span>
        </div>
        <div class="pal-meta">
          <span class="pal-finish">${esc(FINISH_LABELS[c.finish] || "No finish")}</span>
          <span class="pal-hex">${esc(c.hex)}</span>
          ${stock}
          ${used}
        </div>
        <div class="pal-controls">
          <label class="pal-stock">
            <span class="toggle-switch"><input type="checkbox" data-pal-stock="${c.uid}" aria-label="${esc(c.name)} is in stock" ${c.available ? "checked" : ""}/><span class="toggle-slider"></span></span>
            <span class="pal-stock-label">${c.available ? "In stock" : "Out of stock"}</span>
          </label>
          <span class="pal-moves" role="group" aria-label="Move ${esc(c.name)}">
            <button type="button" class="icon-btn pal-move" data-pal-move="-1" data-uid="${c.uid}" aria-label="Move ${esc(c.name)} earlier" ${i === 0 ? "disabled" : ""}>&larr;</button>
            <button type="button" class="icon-btn pal-move" data-pal-move="1" data-uid="${c.uid}" aria-label="Move ${esc(c.name)} later" ${i === draft.length - 1 ? "disabled" : ""}>&rarr;</button>
          </span>
        </div>
        <div class="pal-actions" role="group" aria-label="${esc(c.name)} actions">
          <button type="button" class="btn btn-outline btn-sm" data-pal-edit="${c.uid}" aria-label="Edit ${esc(c.name)}">Edit</button>
          <button type="button" class="btn btn-ghost btn-sm" data-pal-remove="${c.uid}" aria-label="Remove ${esc(c.name)}">Remove</button>
        </div>
      </li>`;
  }

  function editorHtml() {
    const isNew = editingUid === "new";
    const cur = isNew ? { name: "", hex: "#f4c2c2", finish: "", available: true } : draft.find((d) => d.uid === editingUid);
    if (!cur) return "";
    return `
      <form class="pal-editor" id="palEditor" novalidate aria-label="${isNew ? "Add a colour" : "Edit colour"}">
        <h3 class="a-section-title">${isNew ? "Add a colour" : "Edit " + esc(cur.name)}</h3>
        <div class="pal-editor-grid">
          <div class="field">
            <label for="palName">Name</label>
            <input id="palName" type="text" maxlength="40" autocomplete="off" value="${esc(cur.name)}" aria-describedby="palNameError"/>
            <p class="field-error" id="palNameError"></p>
          </div>
          <div class="field">
            <label for="palHex">Colour</label>
            <div class="pal-color-row">
              <input id="palPicker" type="color" value="${esc(cur.hex)}" aria-label="Pick a colour"/>
              <input id="palHex" type="text" maxlength="7" spellcheck="false" autocomplete="off" value="${esc(cur.hex)}" aria-describedby="palHexError"/>
            </div>
            <p class="field-error" id="palHexError"></p>
          </div>
          <div class="field">
            <label for="palFinish">Finish</label>
            <select id="palFinish">${["", ...C().FINISHES].map((f) => `<option value="${f}"${cur.finish === f ? " selected" : ""}>${FINISH_LABELS[f]}</option>`).join("")}</select>
          </div>
          <div class="field">
            <label class="pf-check" for="palAvail"><input id="palAvail" type="checkbox" ${cur.available ? "checked" : ""}/> In stock</label>
          </div>
        </div>
        <div class="pal-editor-actions">
          <button type="submit" class="btn btn-primary btn-sm">${isNew ? "Add colour" : "Update colour"}</button>
          <button type="button" class="btn btn-outline btn-sm" data-pal-cancel>Cancel</button>
        </div>
      </form>`;
  }

  function render() {
    if (!root) return;
    const body = root.querySelector("#palBody");
    if (!body) return;
    if (!loaded && loadError) {
      body.innerHTML = `<div class="a-panel-error" role="alert"><h3 class="a-panel-error-title">Couldn't load the colours</h3><p class="a-panel-error-text">${esc(loadError)}</p><button type="button" class="btn btn-outline btn-sm" data-pal-retry>Try again</button></div>`;
      return;
    }
    if (!loaded) { body.innerHTML = `<div class="pal-grid-skeleton" aria-hidden="true">${"<span class=\"a-skeleton a-skeleton--block\"></span>".repeat(6)}</div>`; return; }
    const empty = draft.length === 0;
    body.innerHTML = `
      <div class="pal-toolbar">
        <button type="button" class="btn btn-primary btn-sm" data-pal-add>Add colour</button>
        ${empty ? `<button type="button" class="btn btn-outline btn-sm" data-pal-starter>Add common party colours</button>` : ""}
        <span class="pal-count">${draft.length} ${draft.length === 1 ? "colour" : "colours"}</span>
      </div>
      ${editingUid ? editorHtml() : ""}
      ${empty
        ? `<div class="a-empty"><p class="a-empty-title">No colours yet</p><p class="a-empty-text">Add the balloon colours you offer, or start from a common set and edit it. Nothing is saved until you press Save colours.</p></div>`
        : `<ul class="pal-grid" id="palGrid" aria-label="Balloon colours">${draft.map(swatchTile).join("")}</ul>`}
    `;
    // Swatch colours are data: set from JS, not written into the markup.
    body.querySelectorAll("[data-sw]").forEach((el) => el.style.setProperty("--sw", el.dataset.sw));
    renderSaveBar();
    if (editingUid) {
      const input = body.querySelector("#palName");
      if (input && !input.dataset.focused) { input.dataset.focused = "1"; input.focus(); }
    }
  }

  function renderSaveBar() {
    const bar = root && root.querySelector("#palSaveBar");
    if (!bar) return;
    const dirty = isDirty();
    bar.hidden = !dirty && !busy;
    const saveBtn = bar.querySelector("[data-pal-save]");
    if (saveBtn) { saveBtn.disabled = busy; saveBtn.setAttribute("aria-busy", busy ? "true" : "false"); }
    const discard = bar.querySelector("[data-pal-discard]");
    if (discard) discard.disabled = busy;
  }

  /* ===== Editing ===== */

  function validateEditor() {
    const name = C().cleanName(root.querySelector("#palName").value);
    const hexRaw = root.querySelector("#palHex").value;
    const hex = C().normHex(hexRaw);
    const nameErr = root.querySelector("#palNameError");
    const hexErr = root.querySelector("#palHexError");
    const nameInput = root.querySelector("#palName");
    const hexInput = root.querySelector("#palHex");
    let ok = true;
    nameErr.textContent = ""; hexErr.textContent = "";
    nameInput.removeAttribute("aria-invalid"); hexInput.removeAttribute("aria-invalid");
    if (!name) { nameErr.textContent = "Give the colour a name."; ok = false; }
    else if (draft.some((d) => d.uid !== editingUid && d.name.toLowerCase() === name.toLowerCase())) { nameErr.textContent = `You already have a colour called "${name}".`; ok = false; }
    if (!hex) { hexErr.textContent = "Use a hex code like #f4c2c2."; ok = false; }
    if (!name || nameErr.textContent) nameInput.setAttribute("aria-invalid", "true");
    if (!hex) hexInput.setAttribute("aria-invalid", "true");
    return ok ? { name, hex } : null;
  }

  function submitEditor(e) {
    e.preventDefault();
    const v = validateEditor();
    if (!v) { const bad = root.querySelector('#palEditor [aria-invalid="true"]'); if (bad) bad.focus(); return; }
    const finish = root.querySelector("#palFinish").value;
    const available = root.querySelector("#palAvail").checked;
    if (editingUid === "new") {
      draft.push({ uid: ++uidSeq, name: v.name, hex: v.hex, finish, available, orig: "" });
    } else {
      const cur = draft.find((d) => d.uid === editingUid);
      if (cur) Object.assign(cur, { name: v.name, hex: v.hex, finish, available });
    }
    editingUid = null;
    render();
  }

  function moveColour(uid, delta) {
    const i = draft.findIndex((d) => d.uid === uid);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= draft.length) return;
    const [item] = draft.splice(i, 1);
    draft.splice(j, 0, item);
    render();
    const btn = root.querySelector(`[data-pal-move="${delta}"][data-uid="${uid}"]`) || root.querySelector(`[data-uid="${uid}"] [data-pal-move]`);
    if (btn) btn.focus();
  }

  async function removeColour(uid) {
    const c = draft.find((d) => d.uid === uid);
    if (!c) return;
    const n = c.orig ? productsUsing(c.orig).length : 0;
    const message = n
      ? `"${c.name}" is on ${n} product${n === 1 ? "" : "s"}. Removing it also takes it off ${n === 1 ? "that product" : "those products"} when you save the colours.`
      : `Remove "${c.name}" from your colours? You can add it again later.`;
    const sure = await adminConfirm({ title: `Remove ${c.name}?`, message, confirmLabel: "Remove colour", danger: true });
    if (!sure) return;
    draft = draft.filter((d) => d.uid !== uid);
    if (editingUid === uid) editingUid = null;
    render();
  }

  function addStarter() {
    if (draft.length) return;
    draft = toDraft(STARTER.map(([name, hex, finish]) => ({ name, hex, finish, available: true })));
    // They are new, not saved yet: no "orig" so nothing is treated as a rename.
    draft.forEach((d) => { d.orig = ""; });
    render();
    adminToast("Starter colours added. Review them, then press Save colours.", { kind: "info" });
  }

  async function discard() {
    if (!isDirty()) return;
    const sure = await adminConfirm({ title: "Discard changes?", message: "Your unsaved colour changes will be lost.", confirmLabel: "Discard changes", danger: true });
    if (!sure) return;
    draft = toDraft(saved);
    editingUid = null;
    render();
  }

  function wire() {
    root.addEventListener("click", (e) => {
      const t = e.target.closest("button");
      if (!t || !root.contains(t)) return;
      if (t.hasAttribute("data-pal-add")) { editingUid = "new"; render(); return; }
      if (t.hasAttribute("data-pal-starter")) { addStarter(); return; }
      if (t.hasAttribute("data-pal-cancel")) { editingUid = null; render(); return; }
      if (t.hasAttribute("data-pal-retry")) { loadError = ""; loaded = false; render(); load(true).then(render); return; }
      if (t.hasAttribute("data-pal-save")) { save(); return; }
      if (t.hasAttribute("data-pal-discard")) { discard(); return; }
      if (t.dataset.palEdit) { editingUid = Number(t.dataset.palEdit); render(); return; }
      if (t.dataset.palRemove) { removeColour(Number(t.dataset.palRemove)); return; }
      if (t.hasAttribute("data-pal-move")) { moveColour(Number(t.dataset.uid), Number(t.dataset.palMove)); }
    });
    root.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset && t.dataset.palStock) {
        const c = draft.find((d) => d.uid === Number(t.dataset.palStock));
        if (c) { c.available = t.checked; render(); const again = root.querySelector(`[data-pal-stock="${c.uid}"]`); if (again) again.focus(); }
      }
    });
    root.addEventListener("input", (e) => {
      const t = e.target;
      if (t.id === "palPicker") { root.querySelector("#palHex").value = t.value; root.querySelector("#palHexError").textContent = ""; }
      else if (t.id === "palHex") {
        const hex = C().normHex(t.value);
        if (hex) { root.querySelector("#palPicker").value = hex; t.removeAttribute("aria-invalid"); root.querySelector("#palHexError").textContent = ""; }
      } else if (t.id === "palName") { root.querySelector("#palNameError").textContent = ""; t.removeAttribute("aria-invalid"); }
    });
    root.addEventListener("submit", (e) => { if (e.target.id === "palEditor") submitEditor(e); });
    // Drag to reorder (the arrow buttons do the same for touch and keyboard).
    root.addEventListener("dragstart", (e) => {
      const tile = e.target.closest && e.target.closest(".pal-tile");
      if (!tile) return;
      dragUid = Number(tile.dataset.uid);
      tile.classList.add("is-dragging");
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", String(dragUid)); } catch (err) { /* some browsers refuse */ } }
    });
    root.addEventListener("dragover", (e) => {
      const tile = e.target.closest && e.target.closest(".pal-tile");
      if (!tile || dragUid == null) return;
      e.preventDefault();
      root.querySelectorAll(".pal-tile.is-drop").forEach((x) => x.classList.remove("is-drop"));
      if (Number(tile.dataset.uid) !== dragUid) tile.classList.add("is-drop");
    });
    root.addEventListener("drop", (e) => {
      const tile = e.target.closest && e.target.closest(".pal-tile");
      if (!tile || dragUid == null) return;
      e.preventDefault();
      const from = draft.findIndex((d) => d.uid === dragUid);
      const to = draft.findIndex((d) => d.uid === Number(tile.dataset.uid));
      dragUid = null;
      if (from < 0 || to < 0 || from === to) { render(); return; }
      const [item] = draft.splice(from, 1);
      draft.splice(to, 0, item);
      render();
    });
    root.addEventListener("dragend", () => { dragUid = null; root.querySelectorAll(".is-dragging, .is-drop").forEach((x) => x.classList.remove("is-dragging", "is-drop")); });
  }

  /* ===== Setup ===== */

  function build() {
    root = document.createElement("div");
    root.className = "pal-admin";
    root.setAttribute("data-settings-colours", "");
    root.innerHTML = `
      <h2 class="a-panel-title">Balloon colours</h2>
      <p class="field-note pal-intro">Your palette. Choose which colours each product offers on the Products tab, and customers pick from them. Mark a colour Out of stock to show it as unavailable on the site. Nothing changes on the site until you press Save colours.</p>
      <div id="palBody" aria-live="polite"></div>
      <div class="pal-savebar" id="palSaveBar" hidden role="region" aria-label="Unsaved colours">
        <span class="pal-savebar-text">Unsaved colour changes</span>
        <span class="pal-savebar-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-pal-discard>Discard</button>
          <button type="button" class="btn btn-primary btn-sm" data-pal-save>Save colours</button>
        </span>
      </div>`;
    wire();
    render();
    if (typeof window.addSettingsSection === "function") window.addSettingsSection("settings-colours", "Colours", root, { group: "business" });
    // Re-read when the page is shown again (e.g. after a Settings history restore).
    const section = document.getElementById("settings-colours");
    if (section && typeof MutationObserver === "function") {
      let wasHidden = section.classList.contains("is-settings-hidden");
      new MutationObserver(() => {
        const hidden = section.classList.contains("is-settings-hidden");
        if (wasHidden && !hidden && !isDirty() && !busy) refresh();
        wasHidden = hidden;
      }).observe(section, { attributes: true, attributeFilter: ["class"] });
    }
  }

  async function refresh() {
    await load(true);
    usageMap = await fetchUsage();
    if (!isDirty()) render();
  }

  window.AdminColours = {
    palette: () => saved.slice(),
    ready: () => load(false),
    reload: refresh,
    usage: () => usageMap,
    isDirty
  };

  onAdminInit(() => {
    build();
    load(false).then(async () => { usageMap = await fetchUsage(); render(); });
  });
  if (typeof registerAdminDirtyCheck === "function") registerAdminDirtyCheck(isDirty);
})();
