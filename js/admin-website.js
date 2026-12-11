/* Shared by the lists on the Website screen.

   - Older page edits can sit on top of a list value. The list says so, and
     saving the item removes them, so the list becomes the one source.
   - "Copy what is on the website now" fills an empty list with what visitors
     see, so adding the first item doesn't replace everything built in.

   Loaded after js/admin-core.js and before the list scripts. */

/* ===== Saved page edits ===== */

/* Size, colour, font and position, saved by the earlier design tools. */
const WEBSITE_LOOK_PROPERTIES = ["padding-bottom", "font-size", "font-family", "text-color", "bg-color", "order", "translate-x", "translate-y", "scale"];

let websiteEdits = [];

async function loadWebsiteEdits() {
  const { data, error } = await getSupabaseClient().from("layout_overrides").select("*").limit(5000);
  websiteEdits = error ? [] : (data || []);
}

/* Saved page words (or "hidden") on top of one element. A "*" row covers
   every page; leave `page` out to look on all of them. */
function coveringEdits(elementKey, page) {
  return websiteEdits.filter((r) => r.element_key === elementKey
    && (!page || r.page === page || r.page === "*")
    && (r.property === "text" || (r.property === "hidden" && r.value === "true")));
}

/* What the page loader would apply: "*" beats the page's own row. */
function savedPageValue(page, elementKey, property) {
  const find = (p) => websiteEdits.find((r) => r.page === p && r.element_key === elementKey && r.property === property);
  const row = find("*") || find(page);
  return row ? row.value : null;
}

const WEBSITE_PAGE_NAMES = {
  "home": "Home", "about": "About", "faq": "FAQ", "gallery": "Gallery", "custom-order": "Custom order",
  "all": "All products", "anniversary": "Anniversary", "birthday": "Birthday", "kids": "Kids",
  "other-occasions": "Other occasions", "not-found": "Page not found", "*": "every page"
};
function websitePageName(page) {
  if (String(page).startsWith("category:")) return page.slice("category:".length) + " category";
  return WEBSITE_PAGE_NAMES[page] || page;
}

function coveringNoteHtml(rows) {
  if (!rows.length) return "";
  const pages = (list) => Array.from(new Set(list.map((r) => websitePageName(r.page)))).join(", ");
  const words = rows.filter((r) => r.property === "text");
  const hidden = rows.filter((r) => r.property === "hidden");
  const parts = [];
  if (words.length) {
    const first = String(words[0].value || "").replace(/\s+/g, " ").trim();
    parts.push(`The website currently shows different words: "${first.length > 80 ? first.slice(0, 80) + "…" : first}" (${pages(words)}). Saving here replaces them.`);
  }
  if (hidden.length) parts.push(`Hidden on the page (${pages(hidden)}).`);
  const show = hidden.length ? ` <button type="button" class="link" data-show-edits="${hidden.map((r) => escapeHtml(r.id)).join(",")}">Show</button>` : "";
  return `<p class="covering-note">${escapeHtml(parts.join(" "))}${show}</p>`;
}

/* Deletes page-edit rows, recording them in the history first. Returns an
   error, or null. */
async function removeWebsiteEdits(rows) {
  if (!rows.length) return null;
  const client = getSupabaseClient();
  const history = await client.from("layout_overrides_history").insert(rows.map((r) => ({
    page: r.page, element_key: r.element_key, property: r.property, old_value: r.value, new_value: null
  })));
  if (history.error) return history.error;
  const ids = rows.map((r) => r.id);
  const { error } = await mustAffect(client.from("layout_overrides").delete().in("id", ids));
  if (!error) websiteEdits = websiteEdits.filter((r) => !ids.includes(r.id));
  return error;
}

/* ===== Copy what is on the website now ===== */

async function readBuiltInPage(file) {
  const response = await fetch(file, { cache: "no-store" });
  if (!response.ok) throw new Error(`Couldn't read ${file}`);
  return new DOMParser().parseFromString(await response.text(), "text/html");
}

/* Adds the button under an empty list. */
function offerWebsiteCopy(listEl, copy) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn copy-website-btn";
  button.textContent = "Copy what is on the website now";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await copy();
    } catch (err) {
      adminToast("Couldn't copy: " + (err.message || err), { kind: "error" });
      button.disabled = false;
    }
  });
  listEl.appendChild(button);
}

/* One write, and only into a list that is still empty. Returns the new rows. */
async function insertIntoEmptyList(table, rows) {
  const client = getSupabaseClient();
  const existing = await client.from(table).select("id");
  if (existing.error) throw existing.error;
  if (existing.data.length) return [];
  const { data, error } = await client.from(table).insert(rows).select();
  if (error) throw error;
  return data || [];
}

/* ===== Forms ===== */

/* Unsaved-changes tracking for one list form: call clean() after filling it. */
function trackForm(formId) {
  const values = () => JSON.stringify(Array.from(document.getElementById(formId).elements).map((el) => {
    if (el.type === "checkbox") return el.checked;
    if (el.type === "file") return el.files[0] ? el.files[0].name + el.files[0].size : "";
    return el.value;
  }));
  let snapshot = null;
  const tracker = {
    clean() { snapshot = values(); },
    dirty() { return snapshot !== null && values() !== snapshot; }
  };
  registerAdminDirtyCheck(tracker.dirty);
  return tracker;
}

function confirmDiscard() {
  return adminConfirm({ title: "Discard unsaved changes?", message: "What you typed in this form has not been saved.", confirmLabel: "Discard", danger: true });
}

function setListStatus(id, message, kind) {
  const el = document.getElementById(id);
  el.textContent = message || "";
  el.className = "form-status" + (kind ? " " + kind : "");
}

function nextSortOrder(rows) {
  return rows.reduce((max, row) => Math.max(max, Number(row.sort_order) || 0), -1) + 1;
}

/* Opens one list: used by the page editor's "This comes from your X list". */
function openWebsiteList(name) {
  if (name === "products") return switchTab("products");
  switchTab("website");
  const section = document.getElementById("web-" + name);
  if (!section) return;
  section.open = true;
  section.scrollIntoView({ block: "start" });
}

onAdminInit(() => {
  // "Show" beside a "Hidden on the page" note.
  document.getElementById("websitePanel").addEventListener("click", async (e) => {
    const button = e.target.closest("[data-show-edits]");
    if (!button) return;
    const ids = button.dataset.showEdits.split(",");
    const error = await removeWebsiteEdits(websiteEdits.filter((r) => ids.includes(String(r.id))));
    if (error) adminToast("Couldn't show it: " + error.message, { kind: "error" });
    else button.closest(".covering-note").remove();
  });
});
