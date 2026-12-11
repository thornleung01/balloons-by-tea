/* "Edit website": the public page is shown in a frame inside the admin and
   edited from here. Words, photos, and hide / show; anything that comes from
   a list says which list. Only admin.html loads this file, so visitors get no
   editing code. js/layout-editor.js (on the public page) shows what is saved.

   Every change writes its history row first and is saved only if that worked,
   so there is always something to undo. Uses js/admin-core.js and
   js/admin-website.js. */
(function () {
  const PAGE_CHOICES = [
    ["index.html", "Home"], ["all-products.html", "All products"], ["anniversary.html", "Anniversary"],
    ["birthday.html", "Birthday"], ["kids.html", "Kids"], ["other-occasions.html", "Other occasions"],
    ["custom-order.html", "Custom order"], ["gallery.html", "Gallery"], ["about.html", "About"],
    ["faq.html", "FAQ"], ["order.html", "Order status"], ["404.html", "Page not found"]
  ];
  const LIST_NAMES = {
    contact: "Contact details", faq: "Questions and answers", gallery: "Gallery", categories: "Categories",
    menu: "Menu", reviews: "Customer reviews", products: "Products"
  };
  /* Added inside the framed page only; takes effect while editing. */
  const FRAME_CSS = `
    html[data-pe-on] [data-pe="text"], html[data-pe-on] [data-pe="image"] { outline: 2px dashed rgba(179,72,72,.65) !important; outline-offset: 2px; cursor: pointer !important; }
    html[data-pe-on] img[data-pe="image"] { pointer-events: auto !important; }
    html[data-pe-on] [data-pe="list"] { outline: 2px dotted rgba(80,70,66,.45) !important; outline-offset: 2px; cursor: pointer !important; }
    html[data-pe-on] [data-pe="section"]:hover { outline: 2px solid rgba(179,72,72,.4); outline-offset: -2px; }
    html[data-pe-on] [data-pe-selected] { outline: 3px solid #B34848 !important; }
    html[data-pe-on] [data-pe-hidden] { opacity: .35 !important; }`;
  const SELECTABLE = '[data-edit-type="text"], [data-edit-type="image"]';

  let editing = true;
  let ready = false;      // the framed page has finished drawing itself
  let loads = 0;
  let page = "";          // the framed page's name in layout_overrides
  let rows = [];          // saved changes for "*" and this page
  let box = null;         // { el, dirty() } while a box is open
  let reopen = null;      // what to show again after a reload

  const el = (id) => document.getElementById(id);
  const frame = () => el("peFrame");
  const frameWindow = () => frame().contentWindow;
  const frameDoc = () => frame().contentDocument;
  const isOpen = () => !el("pageEditor").hidden;
  const isDirty = () => !!box && box.dirty();

  /* ----- opening and closing ----- */

  function pageChoices() {
    const added = (typeof collectionsCache !== "undefined" ? collectionsCache : [])
      .filter((c) => !c.is_legacy)
      .map((c) => [`category.html?slug=${encodeURIComponent(c.slug)}`, c.title]);
    return PAGE_CHOICES.concat(added);
  }

  function open() {
    if (adminIsStaff()) return;
    el("pePage").innerHTML = pageChoices().map(([file, name]) => `<option value="${escapeHtml(file)}">${escapeHtml(name)}</option>`).join("");
    el("pageEditor").hidden = false;
    document.body.classList.add("pe-open");
    setEditing(true);
    frame().src = "index.html";
  }

  async function close() {
    if (!(await leaveBox())) return false;
    ready = false;
    reopen = null;
    loads++;
    frame().src = "about:blank";
    el("pageEditor").hidden = true;
    document.body.classList.remove("pe-open");
    return true;
  }

  function setEditing(on) {
    editing = on;
    el("peDone").textContent = on ? "Done" : "Edit";
    el("peHint").textContent = on ? "Click words or a photo to change it." : "This is what visitors see.";
    const doc = frameDoc();
    if (!doc || !doc.body) return;
    doc.documentElement.toggleAttribute("data-pe-on", on);
    // Hidden parts show faded while editing, and not at all otherwise.
    doc.querySelectorAll("[data-pe-hidden]").forEach((node) => { node.style.display = on ? "" : "none"; });
  }

  /* ----- the framed page ----- */

  async function whenReady(doc) {
    for (let i = 0; i < 100; i++) {
      if (doc.documentElement.dataset.siteReady) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function onFrameLoad() {
    const token = ++loads;
    ready = false;
    closeBox();
    const win = frameWindow();
    const doc = frameDoc();
    if (!isOpen() || !doc || !doc.body || win.location.href === "about:blank") return;

    // Links and buttons do nothing while editing, from the first moment.
    win.addEventListener("click", onClick, true);
    win.addEventListener("submit", (e) => { if (editing) { e.preventDefault(); e.stopPropagation(); } }, true);
    win.addEventListener("scroll", place, true);
    win.addEventListener("resize", place);

    await whenReady(doc);
    if (token !== loads) return;
    page = win.currentLayoutPage();
    const { data, error } = await getSupabaseClient().from("layout_overrides").select("*").in("page", ["*", page]);
    if (token !== loads) return;
    if (error) adminToast("Couldn't load the saved changes: " + error.message, { kind: "error" });
    rows = data || [];

    syncPicker(win);
    markPage(doc);
    ready = true;

    const again = reopen;
    reopen = null;
    if (!again) return;
    win.scrollTo({ top: again.y, behavior: "instant" });
    const node = doc.querySelector(`[data-edit-key="${win.CSS.escape(again.key)}"]`);
    if (node && editing) openBox({ kind: node.dataset.editType, el: node }, again.message);
  }

  function syncPicker(win) {
    const file = win.location.pathname.split("/").pop() || "index.html";
    const value = file === "category.html" ? file + win.location.search : file;
    const picker = el("pePage");
    if ([...picker.options].some((o) => o.value === value)) picker.value = value;
    const name = picker.selectedOptions[0] ? picker.selectedOptions[0].textContent : file;
    el("peTitle").textContent = `Editing: ${name} page`;
  }

  function markPage(doc) {
    const style = doc.createElement("style");
    style.textContent = FRAME_CSS;
    doc.head.appendChild(style);
    const free = (node) => !node.closest("[data-edit-list], [data-edit-fixed]");
    doc.querySelectorAll(SELECTABLE).forEach((node) => { if (free(node)) node.dataset.pe = node.dataset.editType; });
    doc.querySelectorAll('[data-edit-type="section"]').forEach((node) => { if (free(node)) node.dataset.pe = "section"; });
    doc.querySelectorAll("[data-edit-list]").forEach((node) => { node.dataset.pe = "list"; });
    const saved = frameWindow().mergeLayoutRows(rows);
    doc.querySelectorAll("[data-pe][data-edit-key]").forEach((node) => {
      const own = saved[node.dataset.editKey];
      if (own && own.hidden === "true") node.setAttribute("data-pe-hidden", "");
    });
    setEditing(editing);
  }

  /* What a click means. Lists and fixed parts win over everything inside
     them; then words or a photo; then a photo behind other things; then the
     section. */
  function targetFor(e) {
    const clicked = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    const list = clicked.closest("[data-edit-list]");
    if (list) return { kind: "list", el: list, clicked };
    if (clicked.closest("[data-edit-fixed]")) return null;
    const own = clicked.closest(SELECTABLE);
    if (own) return { kind: own.dataset.editType, el: own };
    const behind = frameDoc().elementsFromPoint(e.clientX, e.clientY)
      .find((node) => node.matches('img[data-edit-type="image"]') && !node.closest("[data-edit-list], [data-edit-fixed]"));
    if (behind) return { kind: "image", el: behind };
    const section = clicked.closest('[data-edit-type="section"]');
    return section ? { kind: "section", el: section } : null;
  }

  async function onClick(e) {
    if (!editing) return;
    e.preventDefault();
    e.stopPropagation();
    if (!ready) return;
    const target = targetFor(e);
    if (box && target && box.el === target.el && target.kind !== "list") return;
    if (!(await leaveBox())) return;
    if (!target) return;
    const rect = target.el.getBoundingClientRect();
    target.at = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    openBox(target);
  }

  /* ----- the box ----- */

  function closeBox() {
    const doc = frameDoc();
    if (doc) doc.querySelectorAll("[data-pe-selected]").forEach((node) => node.removeAttribute("data-pe-selected"));
    el("peBox").hidden = true;
    el("peBox").innerHTML = "";
    box = null;
  }

  async function leaveBox() {
    if (isDirty() && !(await confirmDiscard())) return false;
    closeBox();
    return true;
  }

  function place() {
    if (!box) return;
    const panel = el("peBox");
    const frameRect = frame().getBoundingClientRect();
    let rect = box.el.getBoundingClientRect();
    // Something big (the home photo, a section): open beside the click.
    if (box.at && rect.height > frameRect.height / 2) {
      rect = { left: rect.left + box.at.x, top: rect.top + box.at.y, bottom: rect.top + box.at.y };
    }
    const height = panel.offsetHeight;
    let top = frameRect.top + rect.bottom + 8;
    if (top + height > window.innerHeight - 8) top = frameRect.top + rect.top - height - 8;
    top = Math.max(frameRect.top + 8, Math.min(top, window.innerHeight - height - 8));
    const left = Math.max(8, Math.min(frameRect.left + rect.left, window.innerWidth - panel.offsetWidth - 8));
    panel.style.top = top + "px";
    panel.style.left = left + "px";
  }

  /* On a phone the box covers the bottom of the screen: move the page so the
     thing being changed stays above it. */
  function keepInView(node) {
    if (window.innerWidth >= 700) return;
    const rect = node.getBoundingClientRect();
    const free = frame().getBoundingClientRect().height - el("peBox").offsetHeight;
    if (rect.bottom > free) frameWindow().scrollBy({ top: rect.top - 90, behavior: "instant" });
  }

  function status(message, kind) {
    setListStatus("peStatus", message, kind);
  }

  const button = (act, label, extra = "") => `<button type="button" class="btn btn-sm ${extra}" data-act="${act}">${label}</button>`;

  function openBox(target, message) {
    const panel = el("peBox");
    const node = target.el;

    if (target.kind === "list") {
      const list = node.dataset.editList;
      const words = target.clicked.textContent.replace(/\s+/g, " ").trim();
      const what = words && words.length <= 60 ? `"${words}"` : "This";
      panel.innerHTML = `<p>${escapeHtml(what)} comes from your <strong>${LIST_NAMES[list] || list}</strong> list.</p>
        <div class="form-actions">${button("open-list", "Open " + (LIST_NAMES[list] || list), "btn-primary")}${button("cancel", "Close")}</div>`;
      box = { el: node, list, dirty: () => false };
      panel.hidden = false;
      place();
      return;
    }

    const key = node.dataset.editKey;
    const shared = node.hasAttribute("data-edit-shared");
    const hidden = node.hasAttribute("data-pe-hidden");
    const saved = frameWindow().mergeLayoutRows(rows)[key] || {};
    box = { el: node, key, shared, kind: target.kind, target: shared ? "*" : page, dirty: () => false };
    node.setAttribute("data-pe-selected", "");

    let body = "";
    if (target.kind === "text") {
      const words = saved.text != null ? saved.text : node.textContent.replace(/\s+/g, " ").trim();
      body = `<label for="peText"><strong>Change these words</strong></label>
        <textarea id="peText" rows="3">${escapeHtml(words)}</textarea>
        <div class="form-actions">${button("save-text", "Save", "btn-primary")}${button("cancel", "Cancel")}${button(hidden ? "show" : "hide", hidden ? "Show again" : "Hide this")}</div>`;
    } else if (target.kind === "image") {
      const section = node.closest('[data-edit-type="section"]');
      const fills = section && node.offsetWidth * node.offsetHeight > 0.8 * section.offsetWidth * section.offsetHeight;
      body = `<p><strong>Change this photo</strong></p>
        <img class="pe-thumb" src="${escapeHtml(node.src)}" alt=""/>
        <label for="peFile">New photo</label><input id="peFile" type="file" accept="image/*"/>
        <label for="peAlt">Describe this photo (optional)</label><input id="peAlt" type="text" maxlength="200"/>
        <div class="form-actions">${button("save-photo", "Save", "btn-primary")}${button("cancel", "Cancel")}${button(hidden ? "show" : "hide", hidden ? "Show again" : "Hide this")}</div>
        ${fills ? `<p><button type="button" class="link" data-act="whole-section">Hide or show the whole section</button></p>` : ""}`;
      box.section = section;
    } else {
      body = `<p><strong>This section</strong></p>
        <div class="form-actions">${button(hidden ? "show" : "hide", hidden ? "Show again" : "Hide section", "btn-primary")}${button("cancel", "Cancel")}</div>`;
    }
    panel.innerHTML = `${body}
      <p class="muted pe-scope">${shared ? "Changes every page." : "Shows on this page only."}
        <button type="button" class="link" data-act="undo" hidden>Undo last change</button>
        <button type="button" class="link" data-act="reset-look" hidden>Back to original look</button></p>
      <div class="form-status" id="peStatus" role="status" aria-live="polite"></div>`;
    panel.hidden = false;

    if (target.kind === "text") {
      const field = el("peText");
      const start = field.value;
      box.dirty = () => field.value !== start;
      field.focus({ preventScroll: true });
    } else if (target.kind === "image") {
      const file = el("peFile");
      const alt = el("peAlt");
      let start = "";
      box.dirty = () => file.files.length > 0 || alt.value !== start;
      const opened = box;
      getSupabaseClient().from("photo_meta").select("alt").eq("url", node.getAttribute("src")).maybeSingle().then(({ data }) => {
        if (box !== opened || alt.value) return;
        start = (data && data.alt) || "";
        alt.value = start;
      });
    }
    if (message) status(message, "success");
    box.at = target.at;
    keepInView(node);
    place();
    offerHistory(box);
  }

  /* "Undo last change" and "Back to original look" only when there is something to do. */
  async function offerHistory(opened) {
    const client = getSupabaseClient();
    const [history, look] = await Promise.all([
      client.from("layout_overrides_history").select("page").eq("element_key", opened.key).in("page", [page, "*"]),
      client.from("layout_overrides").select("page").eq("element_key", opened.key).in("property", WEBSITE_LOOK_PROPERTIES)
    ]);
    if (box !== opened) return;
    const offer = (act, rowsFound) => { if (rowsFound.length) el("peBox").querySelector(`[data-act="${act}"]`).hidden = false; };
    offer("undo", history.data || []);
    offer("reset-look", (look.data || []).filter((r) => opened.shared || r.page === page || r.page === "*"));
    place();
  }

  /* ----- saving ----- */

  /* changes: [{ page, key, property, value }], value null to remove. History
     first; nothing is saved without it. */
  async function commit(changes) {
    const client = getSupabaseClient();
    const now = await client.from("layout_overrides").select("*").in("element_key", changes.map((c) => c.key));
    if (now.error) throw now.error;
    const stored = (c) => now.data.find((r) => r.page === c.page && r.element_key === c.key && r.property === c.property);
    const real = changes.filter((c) => {
      const row = stored(c);
      return c.value === null ? !!row : !row || row.value !== c.value;
    });
    if (!real.length) return false;

    const changed_at = new Date().toISOString();
    const history = await client.from("layout_overrides_history").insert(real.map((c) => ({
      page: c.page, element_key: c.key, property: c.property,
      old_value: stored(c) ? stored(c).value : null, new_value: c.value, changed_at
    })));
    if (history.error) throw history.error;

    const writes = real.filter((c) => c.value !== null);
    if (writes.length) {
      const { error } = await mustAffect(client.from("layout_overrides").upsert(
        writes.map((c) => ({ page: c.page, element_key: c.key, property: c.property, value: c.value })),
        { onConflict: "page,element_key,property" }));
      if (error) throw error;
    }
    const removals = real.filter((c) => c.value === null);
    if (removals.length) {
      const { error } = await mustAffect(client.from("layout_overrides").delete().in("id", removals.map((c) => stored(c).id)));
      if (error) throw error;
    }
    return true;
  }

  /* Runs one change, then reloads the page so it shows what visitors see. A
     failure keeps the box, and what was typed, and says why. */
  async function apply(work, message) {
    const opened = box;
    const buttons = el("peBox").querySelectorAll("button");
    buttons.forEach((b) => { b.disabled = true; });
    status("Saving...");
    try {
      const changed = await work();
      const stillOpen = box === opened;
      if (changed === false) {
        if (stillOpen) status("Nothing has changed.");
        return;
      }
      try { sessionStorage.removeItem("photoAltMap:v1"); } catch (e) { /* storage unavailable */ }
      // The change is saved even if the box was closed meanwhile (another page
      // picked, say): the page behind must still show it.
      reopen = stillOpen ? { key: opened.key, message, y: frameWindow().scrollY } : null;
      ready = false;
      if (stillOpen) closeBox();
      frameWindow().location.reload();
    } catch (err) {
      if (box === opened) status("Couldn't save: " + (err.message || err), "error");
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
    }
  }

  const change = (property, value) => ({ page: box.target, key: box.key, property, value });

  function saveText() {
    const words = el("peText").value.trim();
    if (!words) return status('The words can\'t be empty. Use "Hide this" instead.', "error");
    apply(() => commit([change("text", words)]), "Saved. Visitors can see it now.");
  }

  function savePhoto() {
    const file = el("peFile").files[0];
    const alt = el("peAlt").value.trim();
    if (!file && !box.dirty()) return status("Choose a new photo first.");
    const node = box.el;
    apply(async () => {
      const client = getSupabaseClient();
      let url = node.getAttribute("src");
      if (file) {
        url = await uploadSiteImage(client, file);
        await commit([change("image", url)]);
      }
      const { error } = await client.from("photo_meta").upsert([{ url, alt: alt || null }], { onConflict: "url" });
      if (error) {
        if (!file) throw error;
        adminToast("The photo was saved, but its description was not: " + error.message, { kind: "error" });
      }
      return true;
    }, "Saved. Visitors can see it now.");
  }

  function undo() {
    const { key, shared } = box;
    apply(async () => {
      const { data, error } = await getSupabaseClient().from("layout_overrides_history")
        .select("*").eq("element_key", key).order("changed_at", { ascending: false }).limit(200);
      if (error) throw error;
      const last = data.find((r) => r.page === page || r.page === "*");
      if (!last) return false;
      const group = data.filter((r) => r.changed_at === last.changed_at && (shared || r.page === last.page));
      return commit(group.map((r) => ({ page: r.page, key, property: r.property, value: r.old_value })));
    }, "Undone. Press Undo again to bring it back.");
  }

  function resetLook() {
    const { key, shared } = box;
    apply(async () => {
      const { data, error } = await getSupabaseClient().from("layout_overrides")
        .select("*").eq("element_key", key).in("property", WEBSITE_LOOK_PROPERTIES);
      if (error) throw error;
      const mine = data.filter((r) => shared || r.page === page || r.page === "*");
      return commit(mine.map((r) => ({ page: r.page, key, property: r.property, value: null })));
    }, "The original look is back.");
  }

  async function onBoxClick(e) {
    const pressed = e.target.closest("[data-act]");
    if (!pressed || !box) return;
    const act = pressed.dataset.act;
    if (act === "cancel") return closeBox();
    if (act === "save-text") return saveText();
    if (act === "save-photo") return savePhoto();
    if (act === "hide") return apply(() => commit([change("hidden", "true")]), "Hidden. Visitors no longer see it.");
    if (act === "show") return apply(() => commit([change("hidden", "false")]), "Showing again.");
    if (act === "undo") return undo();
    if (act === "reset-look") return resetLook();
    if (act === "whole-section") {
      const section = box.section;
      if (await leaveBox()) openBox({ kind: "section", el: section });
      return;
    }
    if (act === "open-list") {
      const list = box.list;
      if (await close()) openWebsiteList(list);
    }
  }

  /* ----- wiring ----- */

  registerAdminDirtyCheck(isDirty);

  onAdminInit(() => {
    el("editWebsiteBtn").addEventListener("click", open);
    el("peBack").addEventListener("click", close);
    el("peDone").addEventListener("click", async () => {
      if (await leaveBox()) setEditing(!editing);
    });
    el("pePage").addEventListener("change", async (e) => {
      if (!(await leaveBox())) return syncPicker(frameWindow());
      ready = false;
      frame().src = e.target.value;
    });
    el("peBox").addEventListener("click", onBoxClick);
    frame().addEventListener("load", onFrameLoad);
    window.addEventListener("resize", place);
    // Signing out (or being signed out) leaves no editor behind.
    new MutationObserver(() => {
      if (el("dashboardView").hidden && isOpen()) { closeBox(); close(); }
    }).observe(el("dashboardView"), { attributes: true, attributeFilter: ["hidden"] });
  });
})();
