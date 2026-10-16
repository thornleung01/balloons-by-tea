/* Delivery-area check (admin side). Renders into #deliveryAreaAdmin on the
   admin "Delivery" tab; js/admin-core.js calls window.refreshDeliveryAreaAdmin()
   whenever that tab is opened. Uses escapeHtml() / getSupabaseClient()
   from js/admin-core.js and js/supabase-config.js.

   Rows live in `delivery_areas` (see supabase-setup.sql): one per FSA,
   the first 3 characters of a postal code ("M5V"). Empty list = the
   customer-side check is off and every address is accepted.

   Delivery fees (supabase-migrations/70-checkout-rules.sql) add two columns
   to each area: `fee` (0 = no charge) and `free_over` (items subtotal at or
   above which delivery is free; blank = never free). Until that migration
   is run the fee tools are hidden and a notice names the file. */
(function () {
  const FSA_RE = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]$/;
  const MAX_FEE = 10000;
  const MAX_FREE_OVER = 100000;
  let areasCache = [];
  let rendered = false;
  let feeSupported = true;   // false once a read/write shows the fee columns are missing
  let editingFsa = null;

  /* "M5V, m4w m6g\nM5V 3L9" -> { valid: ["M5V","M4W","M6G"], invalid: [...], repeated: [...] }
     A full postal code ("M5V 3L9" / "M5V3L9") counts as its first 3 chars. */
  function parseAreaList(text) {
    const collapsed = String(text || "").toUpperCase()
      .replace(/\b([A-Z]\d[A-Z])[\s-]?(\d[A-Z]\d)\b/g, "$1");
    const tokens = collapsed.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
    const valid = [];
    const invalid = [];
    const repeated = [];
    tokens.forEach((t) => {
      if (!FSA_RE.test(t)) { if (!invalid.includes(t)) invalid.push(t); return; }
      if (valid.includes(t)) { if (!repeated.includes(t)) repeated.push(t); return; }
      valid.push(t);
    });
    return { valid, invalid, repeated };
  }

  function isFeeColumnError(error) {
    if (!error) return false;
    const msg = error.message || "";
    if (/\b(fee|free_over)\b/.test(msg) && (error.code === "PGRST204" || error.code === "42703" || /column/i.test(msg))) return true;
    return false;
  }

  /* "" -> null; "15" / "15.5" / "$15" -> number; anything else -> NaN. Whole
     cents only. */
  function parseMoneyInput(text) {
    const t = String(text == null ? "" : text).trim().replace(/^\$/, "").replace(/,/g, "");
    if (!t) return null;
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return NaN;
    return Number(t);
  }

  /* Validates the fee / free-over pair. Returns { fee, freeOver } or { error }. */
  function readFeePair(feeText, freeOverText) {
    const fee = parseMoneyInput(feeText);
    const freeOver = parseMoneyInput(freeOverText);
    if (Number.isNaN(fee)) return { error: "Enter the fee as dollars, like 15 or 12.50." };
    if (fee !== null && fee > MAX_FEE) return { error: `The fee can be at most $${MAX_FEE}.` };
    if (Number.isNaN(freeOver)) return { error: "Enter \"free over\" as dollars, like 100, or leave it blank." };
    if (freeOver !== null && freeOver <= 0) return { error: "\"Free over\" must be more than $0, or blank for never free." };
    if (freeOver !== null && freeOver > MAX_FREE_OVER) return { error: `"Free over" can be at most $${MAX_FREE_OVER}.` };
    return { fee: fee === null ? 0 : fee, freeOver };
  }

  function money(n) {
    const v = Number(n) || 0;
    return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
  }

  function feeBadgeText(a) {
    const fee = Number(a.fee) || 0;
    if (!fee) return "No fee";
    const freeOver = a.free_over != null && a.free_over !== "" ? Number(a.free_over) : null;
    return freeOver ? `${money(fee)}, free over ${money(freeOver)}` : money(fee);
  }

  function renderShell(root) {
    root.innerHTML = `
      <h2>Delivery areas</h2>
      <p class="delivery-area-intro">Customers enter their postal code at checkout and on custom delivery orders, and we check its first three characters (e.g. <strong>M5V</strong>) against this list. While the list is empty, every address is accepted. Pick-up orders are never checked.</p>
      <div id="deliveryFeeNotice"></div>
      <form id="deliveryAreaForm" novalidate>
        <div class="field">
          <label for="da-areas">Postal areas to add</label>
          <textarea id="da-areas" name="areas" rows="3" placeholder="M5V, M4W, M6G" autocapitalize="characters" spellcheck="false"></textarea>
        </div>
        <div class="field">
          <label for="da-label">Label (optional)</label>
          <input id="da-label" name="label" type="text" maxlength="60" placeholder="e.g. Downtown"/>
        </div>
        <div class="delivery-fee-fields" data-fee-fields>
          <div class="field">
            <label for="da-fee">Delivery fee (optional)</label>
            <input id="da-fee" name="fee" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 15"/>
          </div>
          <div class="field">
            <label for="da-freeover">Free over (optional)</label>
            <input id="da-freeover" name="freeOver" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 100"/>
          </div>
        </div>
        <p class="field-note" data-fee-fields>Applied to the areas you add. Delivery is free when the items total reaches "free over". Leave the fee blank for no charge.</p>
        <div class="form-status" id="deliveryAreaFormStatus" role="status"></div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary btn-block" id="addDeliveryAreasBtn">Add areas</button>
        </div>
      </form>
      <h3 class="delivery-area-list-title">Current areas <span id="deliveryAreaCount"></span></h3>
      <p class="field-note" id="deliveryFeeSummary"></p>
      <div id="deliveryAreaEditor"></div>
      <div id="deliveryAreaList">${adminSkeletonList(2)}</div>
      <div class="delivery-area-section" id="deliveryBulkFee" data-fee-fields hidden>
        <h3 class="a-section-title">Set the fee for all areas</h3>
        <form id="deliveryBulkForm" novalidate>
          <div class="delivery-fee-fields">
            <div class="field">
              <label for="da-bulk-fee">Delivery fee</label>
              <input id="da-bulk-fee" name="fee" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 15"/>
            </div>
            <div class="field">
              <label for="da-bulk-freeover">Free over (optional)</label>
              <input id="da-bulk-freeover" name="freeOver" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 100"/>
            </div>
          </div>
          <div class="form-status" id="deliveryBulkStatus" role="status"></div>
          <button type="submit" class="btn btn-outline btn-block" id="deliveryBulkBtn">Set for all areas</button>
        </form>
      </div>
    `;
    root.querySelector("#deliveryAreaForm").addEventListener("submit", handleAdd);
    root.querySelector("#deliveryBulkForm").addEventListener("submit", handleBulk);
    rendered = true;
  }

  function setStatus(message, kind) {
    const el = document.getElementById("deliveryAreaFormStatus");
    if (!el) return;
    el.textContent = message;
    el.className = `form-status${kind ? " " + kind : ""}`;
  }

  function applyFeeSupport() {
    document.querySelectorAll("#deliveryAreaAdmin [data-fee-fields]").forEach((el) => {
      // The bulk section also needs areas to exist.
      el.hidden = !feeSupported || (el.id === "deliveryBulkFee" && !areasCache.length);
    });
    const notice = document.getElementById("deliveryFeeNotice");
    if (notice) {
      notice.innerHTML = feeSupported ? "" : `<p class="a-inline-note delivery-fee-notice" role="status">Delivery fees by area need supabase-migrations/70-checkout-rules.sql. Run it once in your Supabase SQL Editor (Dashboard, SQL Editor, paste, Run) and the fee fields appear here. Until then delivery is free for every area.</p>`;
    }
  }

  function renderSummary() {
    const el = document.getElementById("deliveryFeeSummary");
    if (!el) return;
    if (!feeSupported || !areasCache.length) { el.textContent = ""; return; }
    const withFee = areasCache.filter((a) => Number(a.fee) > 0).length;
    el.textContent = withFee
      ? `${withFee} of ${areasCache.length} area${areasCache.length === 1 ? "" : "s"} charge a delivery fee. Select a fee to change it.`
      : "No area charges a delivery fee yet. Select \"No fee\" on an area to set one, or set a fee for all areas below.";
  }

  function renderEditor() {
    const box = document.getElementById("deliveryAreaEditor");
    if (!box) return;
    const area = editingFsa && areasCache.find((a) => a.fsa === editingFsa);
    if (!area || !feeSupported) { box.innerHTML = ""; editingFsa = null; return; }
    box.innerHTML = `
      <form class="delivery-fee-editor" id="deliveryFeeEditor" novalidate aria-label="Delivery fee for ${escapeHtml(area.fsa)}">
        <h4 class="a-section-title">Delivery fee for ${escapeHtml(area.fsa)}${area.label ? ` <span class="fsa-chip-label">${escapeHtml(area.label)}</span>` : ""}</h4>
        <div class="delivery-fee-fields">
          <div class="field">
            <label for="da-edit-fee">Delivery fee</label>
            <input id="da-edit-fee" type="text" inputmode="decimal" autocomplete="off" value="${Number(area.fee) > 0 ? escapeHtml(String(Number(area.fee))) : ""}" placeholder="0"/>
          </div>
          <div class="field">
            <label for="da-edit-freeover">Free over (optional)</label>
            <input id="da-edit-freeover" type="text" inputmode="decimal" autocomplete="off" value="${area.free_over != null && area.free_over !== "" ? escapeHtml(String(Number(area.free_over))) : ""}" placeholder="Never free"/>
          </div>
        </div>
        <p class="field-error" id="deliveryEditError" role="alert"></p>
        <div class="delivery-fee-editor-actions">
          <button type="submit" class="btn btn-primary btn-sm">Save fee</button>
          <button type="button" class="btn btn-ghost btn-sm" id="deliveryEditCancel">Cancel</button>
        </div>
      </form>`;
    const form = box.querySelector("form");
    form.addEventListener("submit", (e) => { e.preventDefault(); saveEditor(area.fsa); });
    box.querySelector("#deliveryEditCancel").addEventListener("click", () => { editingFsa = null; renderEditor(); });
    const first = box.querySelector("#da-edit-fee");
    if (first) first.focus();
  }

  async function saveEditor(fsa) {
    const errEl = document.getElementById("deliveryEditError");
    const pair = readFeePair(document.getElementById("da-edit-fee").value, document.getElementById("da-edit-freeover").value);
    if (pair.error) {
      errEl.textContent = pair.error;
      document.getElementById("da-edit-fee").setAttribute("aria-invalid", "true");
      return;
    }
    errEl.textContent = "";
    const btn = document.querySelector("#deliveryFeeEditor button[type=submit]");
    if (btn) btn.disabled = true;
    const { error } = await mustAffect(getSupabaseClient().from("delivery_areas").update({ fee: pair.fee, free_over: pair.freeOver }).eq("fsa", fsa));
    if (btn) btn.disabled = false;
    if (error) {
      if (isFeeColumnError(error)) { feeSupported = false; applyFeeSupport(); renderEditor(); renderList(); return; }
      errEl.textContent = "Couldn't save: " + error.message;
      return;
    }
    editingFsa = null;
    setStatus(pair.fee > 0 ? `${fsa} fee set to ${money(pair.fee)}${pair.freeOver ? `, free over ${money(pair.freeOver)}` : ""}.` : `${fsa} has no delivery fee.`, "success");
    await loadList();
  }

  function renderList() {
    const listEl = document.getElementById("deliveryAreaList");
    const countEl = document.getElementById("deliveryAreaCount");
    if (!listEl) return;
    if (countEl) countEl.textContent = areasCache.length ? `(${areasCache.length})` : "";
    renderSummary();
    applyFeeSupport();
    if (!areasCache.length) {
      listEl.innerHTML = adminEmptyHtml("No delivery areas yet", "Type postal areas like M5V above and press Add areas. While the list is empty, the delivery check is off and every address is accepted.");
      return;
    }
    listEl.innerHTML = `<div class="fsa-chips">${areasCache.map((a) => `
      <span class="fsa-chip" data-fsa="${escapeHtml(a.fsa)}">${escapeHtml(a.fsa)}${a.label ? ` <span class="fsa-chip-label">${escapeHtml(a.label)}</span>` : ""}${feeSupported ? `<button type="button" class="fsa-chip-fee a-badge ${Number(a.fee) > 0 ? "a-badge--accent" : "a-badge--neutral"}" data-fsa="${escapeHtml(a.fsa)}" aria-label="Delivery fee for ${escapeHtml(a.fsa)}: ${escapeHtml(feeBadgeText(a))}. Change">${escapeHtml(feeBadgeText(a))}</button>` : ""}<button type="button" class="delivery-area-remove" data-fsa="${escapeHtml(a.fsa)}" aria-label="Remove ${escapeHtml(a.fsa)}">&times;</button></span>
    `).join("")}</div>`;
    listEl.querySelectorAll(".delivery-area-remove").forEach((btn) => {
      btn.addEventListener("click", () => handleRemove(btn.dataset.fsa, btn));
    });
    listEl.querySelectorAll(".fsa-chip-fee").forEach((btn) => {
      btn.addEventListener("click", () => { editingFsa = btn.dataset.fsa; renderEditor(); });
    });
  }

  function showLoadError(error) {
    const listEl = document.getElementById("deliveryAreaList");
    const form = document.getElementById("deliveryAreaForm");
    const missing = isMissingTableError(error, "delivery_areas");
    if (form) form.hidden = missing;
    if (listEl) {
      listEl.innerHTML = `<p class="a-inline-error" role="alert">${missing
        ? "The delivery_areas table doesn't exist yet. Run the latest supabase-setup.sql in your Supabase SQL Editor to turn on the delivery-area check. Until then, every address is accepted."
        : "Couldn't load delivery areas: " + escapeHtml(error.message || String(error))}</p>`;
    }
  }

  async function loadList() {
    const client = getSupabaseClient();
    if (!client) {
      showLoadError({ message: "Supabase isn't configured." });
      return false;
    }
    let { data, error } = await client.from("delivery_areas").select("fsa,label,fee,free_over,created_at").order("fsa", { ascending: true });
    if (error && isFeeColumnError(error)) {
      feeSupported = false;
      ({ data, error } = await client.from("delivery_areas").select("fsa,label,created_at").order("fsa", { ascending: true }));
    } else if (!error) {
      feeSupported = true;
    }
    if (error) {
      showLoadError(error);
      return false;
    }
    const form = document.getElementById("deliveryAreaForm");
    if (form) form.hidden = false;
    areasCache = data || [];
    renderList();
    renderEditor();
    return true;
  }

  async function handleAdd(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = document.getElementById("addDeliveryAreasBtn");
    const { valid, invalid, repeated } = parseAreaList(form.areas.value);
    const label = form.label.value.trim();
    const existing = new Set(areasCache.map((a) => a.fsa));
    const already = valid.filter((f) => existing.has(f));
    const toAdd = valid.filter((f) => !existing.has(f));

    const notes = [];
    if (already.length) notes.push(`already listed: ${already.join(", ")}`);
    if (invalid.length) notes.push(`not a valid area (use letter-number-letter, like M5V): ${invalid.join(", ")}`);
    const notesText = notes.length ? ` Skipped: ${notes.join("; ")}.` : "";

    if (!toAdd.length) {
      setStatus(valid.length || invalid.length
        ? `Nothing new to add.${notesText}`
        : "Enter one or more postal areas, like M5V, M4W.", "error");
      form.areas.focus();
      return;
    }

    let pair = { fee: 0, freeOver: null };
    if (feeSupported) {
      pair = readFeePair(form.fee.value, form.freeOver.value);
      if (pair.error) {
        setStatus(pair.error, "error");
        form.fee.focus();
        return;
      }
    }

    btn.disabled = true;
    setStatus("Saving...", "");
    const client = getSupabaseClient();
    const buildRows = (withFee) => toAdd.map((fsa) => (withFee ? { fsa, label, fee: pair.fee, free_over: pair.freeOver } : { fsa, label }));
    let { error } = await client
      .from("delivery_areas")
      .upsert(buildRows(feeSupported), { onConflict: "fsa", ignoreDuplicates: true });
    if (error && feeSupported && isFeeColumnError(error)) {
      feeSupported = false;
      ({ error } = await client.from("delivery_areas").upsert(buildRows(false), { onConflict: "fsa", ignoreDuplicates: true }));
    }
    btn.disabled = false;

    if (error) {
      setStatus(isMissingTableError(error, "delivery_areas")
        ? "The delivery_areas table doesn't exist yet. Run the latest supabase-setup.sql first."
        : `Couldn't add areas: ${error.message}`, "error");
      return;
    }
    // Leave the invalid ones in the box so they can be fixed and re-added.
    form.areas.value = invalid.join(", ");
    if (!invalid.length) { form.label.value = ""; form.fee.value = ""; form.freeOver.value = ""; }
    setStatus(`Added ${toAdd.join(", ")}.${notesText}`, "success");
    await loadList();
  }

  async function handleBulk(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const statusEl = document.getElementById("deliveryBulkStatus");
    const say = (text, kind) => { statusEl.textContent = text; statusEl.className = `form-status${kind ? " " + kind : ""}`; };
    if (!areasCache.length) return say("Add a delivery area first.", "error");
    if (!String(form.fee.value).trim()) return say("Enter a fee. Use 0 to remove the fee from every area.", "error");
    const pair = readFeePair(form.fee.value, form.freeOver.value);
    if (pair.error) return say(pair.error, "error");
    const count = areasCache.length;
    const what = pair.fee > 0 ? `a ${money(pair.fee)} delivery fee${pair.freeOver ? `, free over ${money(pair.freeOver)},` : ""}` : "no delivery fee";
    if (!(await adminConfirm({ title: `Set the fee for all ${count} areas?`, message: `Every area will get ${what}. Fees you set on individual areas will be replaced.`, confirmLabel: "Set for all areas" }))) return;
    const btn = document.getElementById("deliveryBulkBtn");
    btn.disabled = true;
    say("Saving...", "");
    const { error } = await mustAffect(getSupabaseClient().from("delivery_areas").update({ fee: pair.fee, free_over: pair.freeOver }).neq("fsa", ""));
    btn.disabled = false;
    if (error) {
      if (isFeeColumnError(error)) { feeSupported = false; applyFeeSupport(); renderList(); return; }
      return say("Couldn't save: " + error.message, "error");
    }
    form.reset();
    say(`Updated ${count} area${count === 1 ? "" : "s"}.`, "success");
    await loadList();
  }

  async function handleRemove(fsa, btn) {
    if (!fsa) return;
    if (!(await adminConfirm({ title: `Remove ${fsa}?`, message: `Remove ${fsa} from your delivery areas?`, confirmLabel: "Remove area", danger: true }))) return;
    btn.disabled = true;
    const client = getSupabaseClient();
    const { error } = await mustAffect(client.from("delivery_areas").delete().eq("fsa", fsa));
    if (error) {
      btn.disabled = false;
      setStatus(`Couldn't remove ${fsa}: ${error.message}`, "error");
      return;
    }
    if (editingFsa === fsa) editingFsa = null;
    setStatus(areasCache.length === 1
      ? `Removed ${fsa}. The list is now empty, so the delivery check is off.`
      : `Removed ${fsa}.`, "success");
    await loadList();
  }

  window.refreshDeliveryAreaAdmin = async function () {
    const root = document.getElementById("deliveryAreaAdmin");
    if (!root) return;
    if (!rendered) renderShell(root);
    try {
      await loadList();
    } catch (err) {
      showLoadError(err || { message: "Unknown error" });
    }
  };

  // For tests.
  window.parseDeliveryAreaList = parseAreaList;
  window.readDeliveryFeePair = readFeePair;
})();
