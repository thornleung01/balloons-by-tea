/* The FAQ block on the Website screen (faq_items table). Uses helpers from
   js/admin-core.js and js/admin-website.js. */

/* ===== FAQ items ===== */

const faqCovering = (id) => coveringEdits(`faq-q:${id}`, "faq").concat(coveringEdits(`faq-a:${id}`, "faq"));

async function copyFaqFromWebsite() {
  await loadWebsiteEdits();
  const doc = await readBuiltInPage("faq.html");
  const words = (el) => el.textContent.replace(/\s+/g, " ").trim();
  const built = [];
  doc.querySelectorAll(".faq-list .faq-item").forEach((item) => {
    const q = item.querySelector("summary");
    const a = item.querySelector(".faq-answer");
    const shown = (el) => savedPageValue("faq", el.dataset.editKey, "hidden") !== "true";
    if (!shown(q) || !shown(a)) return;
    item.querySelectorAll("strong").forEach((el) => { el.textContent = `**${el.textContent}**`; });
    const savedQ = savedPageValue("faq", q.dataset.editKey, "text");
    const savedA = savedPageValue("faq", a.dataset.editKey, "text");
    built.push({
      keys: [q.dataset.editKey, a.dataset.editKey],
      row: {
        question: (savedQ != null ? savedQ : words(q)).trim(),
        answer: (savedA != null ? savedA : Array.from(a.querySelectorAll("p")).map(words).join("\n\n")).trim(),
        is_open_default: item.hasAttribute("open")
      }
    });
  });
  // Saved sizes and colours move with each copied question.
  const added = await insertIntoEmptyList("faq_items", built.map((b, i) => Object.assign({ sort_order: i }, b.row)));
  const look = [];
  added.forEach((row, i) => {
    built[i].keys.forEach((oldKey, part) => {
      const newKey = `${part ? "faq-a" : "faq-q"}:${row.id}`;
      websiteEdits
        .filter((r) => (r.page === "faq" || r.page === "*") && r.element_key === oldKey && WEBSITE_LOOK_PROPERTIES.includes(r.property))
        .forEach((r) => look.push({ page: r.page, element_key: newKey, property: r.property, value: r.value }));
    });
  });
  if (look.length) {
    const { error } = await getSupabaseClient().from("layout_overrides").upsert(look, { onConflict: "page,element_key,property" });
    if (error) adminToast("The questions were copied, but their saved sizes and colours were not: " + error.message, { kind: "error" });
  }
  await refreshFaqList();
}

let faqCache = [];
let currentFaqEditId = null;
/* The form's values when it was last loaded/reset — compared against for
   the unsaved-changes check. */
let faqFormSnapshot = null;

function faqFormValues() {
  return JSON.stringify([
    document.getElementById("fq-question").value,
    document.getElementById("fq-answer").value,
    document.getElementById("fq-sort").value,
    document.getElementById("fq-open").checked
  ]);
}

function markFaqFormClean() {
  faqFormSnapshot = faqFormValues();
}

function faqFormIsDirty() {
  if (faqFormSnapshot === null) return false;
  return faqFormValues() !== faqFormSnapshot;
}

async function refreshFaqList() {
  const client = getSupabaseClient();
  const listEl = document.getElementById("faqList");
  if (!listEl.children.length) listEl.innerHTML = adminSkeletonList(3);
  const [{ data, error }] = await Promise.all([client.from("faq_items").select("*").order("sort_order", { ascending: true }), loadWebsiteEdits()]);
  if (faqFormSnapshot === null) markFaqFormClean();
  if (error) {
    listEl.innerHTML = adminErrorHtml("Couldn't load the questions: " + error.message, "Try again");
    listEl.querySelector("[data-retry]").addEventListener("click", refreshFaqList);
    return;
  }
  faqCache = data || [];
  if (!faqCache.length) {
    listEl.innerHTML = adminEmptyHtml("No questions in this list yet", "The website is showing its built-in questions.");
    offerWebsiteCopy(listEl, copyFaqFromWebsite);
    return;
  }

  listEl.innerHTML = faqCache.map((f, i) => `
    <div class="admin-item-row draggable-row" data-id="${f.id}" data-index="${i}" draggable="${!isRowLocked("faq", f.id)}">
      <div class="row-ctl">
        ${lockHandleMarkup("faq", f.id)}
        <span class="drag-handle" aria-hidden="true" title="Drag to reorder">&#8942;&#8942;</span>
      </div>
      <div class="admin-item-body">
        <div class="site-row-name">${escapeHtml(f.question)}${f.is_open_default ? ' <span class="a-badge a-badge--info">Open by default</span>' : ""}</div>
        <div class="site-row-preview">${escapeHtml(String(f.answer || "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim())}</div>
        ${coveringNoteHtml(faqCovering(f.id))}
      </div>
      <div class="admin-item-actions">
        <button type="button" class="btn btn-sm edit-btn" data-id="${f.id}">Edit</button>
        <button type="button" class="btn btn-sm danger delete-btn" data-id="${f.id}">Delete</button>
      </div>
    </div>
  `).join("");

  listEl.querySelectorAll(".edit-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const row = faqCache.find((f) => String(f.id) === btn.dataset.id);
      if (!row) return;
      if (String(currentFaqEditId) !== String(row.id) && faqFormIsDirty() && !(await adminConfirm({ title: "Discard unsaved changes?", message: "You have unsaved changes in the FAQ form. Discard them and edit this item instead?", confirmLabel: "Discard and edit", danger: true }))) return;
      startFaqEdit(row);
    });
  });
  listEl.querySelectorAll(".delete-btn").forEach((btn) => {
    btn.addEventListener("click", () => handleDeleteFaq(btn.dataset.id));
  });
  wireUpRowReorder(listEl, ".draggable-row", faqCache, persistFaqOrder);
  wireUpLockToggles(listEl, refreshFaqList);
}

async function persistFaqOrder(cache) {
  await persistSortOrder("faq_items", cache, refreshFaqList);
}

function startFaqEdit(row) {
  currentFaqEditId = row.id;
  document.getElementById("fq-question").value = row.question || "";
  document.getElementById("fq-answer").value = row.answer || "";
  document.getElementById("fq-sort").value = row.sort_order || 0;
  document.getElementById("fq-open").checked = !!row.is_open_default;
  document.getElementById("faqFormTitle").textContent = "Edit question";
  document.getElementById("saveFaqBtn").textContent = "Save question";
  show(document.getElementById("cancelFaqEditBtn"));
  markFaqFormClean();
  document.getElementById("faqForm").scrollIntoView({ block: "nearest" });
  document.getElementById("fq-question").focus({ preventScroll: true });
}

function resetFaqForm() {
  currentFaqEditId = null;
  document.getElementById("faqForm").reset();
  document.getElementById("faqFormTitle").textContent = "Add question";
  document.getElementById("saveFaqBtn").textContent = "Add question";
  hide(document.getElementById("cancelFaqEditBtn"));
  document.getElementById("faqFormStatus").textContent = "";
  markFaqFormClean();
}

async function handleSaveFaq(e) {
  e.preventDefault();
  const client = getSupabaseClient();
  const saveBtn = document.getElementById("saveFaqBtn");
  const statusEl = document.getElementById("faqFormStatus");
  if (saveBtn.disabled) return; // a save is already running (e.g. Ctrl+S twice)

  const question = document.getElementById("fq-question").value.trim();
  const answer = document.getElementById("fq-answer").value.trim();
  if (!question || !answer) { statusEl.textContent = "Question and answer are both required."; statusEl.className = "form-status error"; return; }

  const payload = {
    question,
    answer,
    sort_order: Math.max(0, parseInt(document.getElementById("fq-sort").value, 10) || 0),
    is_open_default: document.getElementById("fq-open").checked
  };

  saveBtn.disabled = true;
  statusEl.textContent = "Saving...";
  statusEl.className = "form-status";

  try {
    let error;
    if (currentFaqEditId) {
      ({ error } = await mustAffect(client.from("faq_items").update(payload).eq("id", currentFaqEditId)));
    } else {
      ({ error } = await client.from("faq_items").insert(payload));
    }
    if (error) throw error;

    const coverError = currentFaqEditId ? await removeWebsiteEdits(faqCovering(currentFaqEditId)) : null;
    if (coverError) throw new Error("Saved, but the older words on the page are still on top: " + coverError.message);
    const message = currentFaqEditId ? "Question saved." : "Question added.";
    resetFaqForm();
    statusEl.textContent = message;
    statusEl.className = "form-status success";
    await refreshFaqList();
  } catch (err) {
    statusEl.textContent = err.message || "Something went wrong saving this FAQ item.";
    statusEl.className = "form-status error";
  } finally {
    saveBtn.disabled = false;
  }
}

async function handleDeleteFaq(id) {
  const row = faqCache.find((f) => String(f.id) === String(id));
  const questionLabel = row ? `"${String(row.question).slice(0, 80)}"` : "this FAQ item";
  if (!(await adminConfirm({ title: `Delete ${questionLabel}?`, message: "It comes off the FAQ page. This can't be undone.", confirmLabel: "Delete question", danger: true }))) return;
  const client = getSupabaseClient();
  const { error } = await mustAffect(client.from("faq_items").delete().eq("id", id));
  if (error) { adminToast("Couldn't delete: " + error.message, { kind: "error" }); return; }
  if (String(currentFaqEditId) === String(id)) resetFaqForm(); // number (DB) vs string (data-id)
  await refreshFaqList();
}

registerAdminDirtyCheck(faqFormIsDirty);

onAdminInit(() => {
  document.getElementById("faqForm").addEventListener("submit", handleSaveFaq);
  document.getElementById("cancelFaqEditBtn").addEventListener("click", async () => {
    if (faqFormIsDirty() && !(await adminConfirm({ title: "Discard unsaved changes?", message: "Discard your changes to this FAQ item?", confirmLabel: "Discard", danger: true }))) return;
    resetFaqForm();
  });

});
