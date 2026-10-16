/* Settings, "Payments" page: where e-transfers go, the wording of the
   payment-instructions message, the deposit shortcut percentage and how long
   to wait before a quote shows up as needing a follow-up.

   Stored in site_settings (keys payment_etransfer_email, payment_instructions,
   payment_deposit_percent, quote_followup_days). site_settings is publicly
   readable, so only put in it what customers are told anyway. Saves with its
   own button (like the Notifications card), independent of the Settings form.

   Uses helpers from js/admin-core.js (onAdminInit, mustAffect,
   registerAdminDirtyCheck) and the Settings sub-nav from
   js/admin-content-ui.js. */
(function () {
  const KEYS = ["payment_etransfer_email", "payment_instructions", "payment_deposit_percent", "quote_followup_days"];
  const DEFAULTS = { payment_deposit_percent: "50", quote_followup_days: "3" };
  const PLACEHOLDERS = [
    { key: "name", hint: "Customer's first name" },
    { key: "reference", hint: "Payment reference like BT-7K3Q9" },
    { key: "amount", hint: "Amount to pay now" },
    { key: "etransfer_email", hint: "Your e-transfer email" },
    { key: "date", hint: "Event date" },
    { key: "total", hint: "Order total" }
  ];
  const DEFAULT_INSTRUCTIONS_HINT = "Leave empty to use the built-in wording.";

  let baseline = null; // key -> saved string
  let ready = false;

  const $ = (id) => document.getElementById(id);

  function setStatus(text, kind) {
    const el = $("paySettingsStatus");
    if (!el) return;
    el.textContent = text;
    el.className = "form-status" + (kind ? " " + kind : "");
  }

  function values() {
    return {
      payment_etransfer_email: $("pay-etransfer-email").value.trim(),
      payment_instructions: $("pay-instructions").value.trim(),
      payment_deposit_percent: $("pay-deposit-percent").value.trim(),
      quote_followup_days: $("pay-followup-days").value.trim()
    };
  }

  function isDirty() {
    if (!baseline || !ready) return false;
    const now = values();
    return KEYS.some((k) => now[k] !== (baseline[k] || ""));
  }

  function validate(v) {
    const errors = {};
    if (v.payment_etransfer_email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(v.payment_etransfer_email)) errors["pay-etransfer-email"] = "Enter an email address like payments@example.com.";
    if (v.payment_deposit_percent) {
      const n = Number(v.payment_deposit_percent);
      if (!Number.isInteger(n) || n < 1 || n > 100) errors["pay-deposit-percent"] = "Use a whole number from 1 to 100.";
    }
    if (v.quote_followup_days) {
      const n = Number(v.quote_followup_days);
      if (!Number.isInteger(n) || n < 1 || n > 60) errors["pay-followup-days"] = "Use a whole number of days from 1 to 60.";
    }
    return errors;
  }

  function showErrors(errors) {
    ["pay-etransfer-email", "pay-deposit-percent", "pay-followup-days"].forEach((id) => {
      const input = $(id);
      const note = $(`${id}-error`);
      input.setAttribute("aria-invalid", errors[id] ? "true" : "false");
      note.textContent = errors[id] || "";
      note.hidden = !errors[id];
    });
  }

  function renderPreview() {
    const out = $("pay-instructions-preview");
    if (!out || !window.AdminOrderMessages) return;
    const v = values();
    const text = v.payment_instructions || "";
    if (!text) { out.textContent = DEFAULT_INSTRUCTIONS_HINT; return; }
    const sample = { name: "Jamie Rivera", payment_reference: "BT-7K3Q9", total_amount: 240, amount_paid: 0, deposit_amount: 120, status: "quoted", items: [] };
    const filled = text
      .replace(/\{etransfer_email\}/g, v.payment_etransfer_email || "payments@example.com");
    out.textContent = window.AdminOrderMessages.fillTemplate(filled, sample);
  }

  function build(root) {
    root.innerHTML = `
      <h2>Payments</h2>
      <p class="panel-subtitle">Where customers send e-transfers, the message that tells them how to pay, and when to chase quotes. These are stored with your site settings, which anyone can technically read, so only put in what customers are told anyway.</p>
      <div class="field">
        <label for="pay-etransfer-email">E-transfer email</label>
        <input type="email" id="pay-etransfer-email" maxlength="200" autocomplete="off" placeholder="payments@example.com" aria-describedby="pay-etransfer-email-error"/>
        <p class="field-note">Used in the "Payment instructions" message.</p>
        <p class="a-inline-error" id="pay-etransfer-email-error" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="pay-instructions">Payment instructions message</label>
        <div class="msgtpl-chips" role="group" aria-label="Insert a placeholder into the payment instructions">
          ${PLACEHOLDERS.map((p) => `<button type="button" class="msgtpl-chip" data-pay-insert="{${p.key}}" title="${p.hint}">{${p.key}}</button>`).join("")}
        </div>
        <textarea id="pay-instructions" rows="6" maxlength="2000" placeholder="Hi {name}! Please send {amount} by e-transfer to {etransfer_email}. Put {reference} in the message."></textarea>
        <p class="field-note">${DEFAULT_INSTRUCTIONS_HINT} You can still edit the wording for one customer before you send it. If you have written different wording in the "Payment instructions" box under Orders, Message templates, that one is used instead.</p>
        <div class="msgtpl-preview">
          <span class="msgtpl-preview-label">Preview with a sample order</span>
          <div class="msgtpl-preview-text" id="pay-instructions-preview" aria-live="off"></div>
        </div>
      </div>
      <div class="field">
        <label for="pay-deposit-percent">Deposit shortcut (%)</label>
        <input type="number" id="pay-deposit-percent" min="1" max="100" step="1" inputmode="numeric" placeholder="${DEFAULTS.payment_deposit_percent}" aria-describedby="pay-deposit-percent-error"/>
        <p class="field-note">The "Deposit" button when you record a payment fills in this share of the order total. Empty means ${DEFAULTS.payment_deposit_percent}%.</p>
        <p class="a-inline-error" id="pay-deposit-percent-error" role="alert" hidden></p>
      </div>
      <div class="field">
        <label for="pay-followup-days">Follow up on quotes after (days)</label>
        <input type="number" id="pay-followup-days" min="1" max="60" step="1" inputmode="numeric" placeholder="${DEFAULTS.quote_followup_days}" aria-describedby="pay-followup-days-error"/>
        <p class="field-note">A quoted order with no reply shows on the Overview after this many days. Empty means ${DEFAULTS.quote_followup_days}.</p>
        <p class="a-inline-error" id="pay-followup-days-error" role="alert" hidden></p>
      </div>
      <div class="order-drawer-actions">
        <button type="button" class="btn btn-primary" id="paySettingsSave">Save payment settings</button>
        <span class="form-status" id="paySettingsStatus" role="status" aria-live="polite"></span>
      </div>`;

    const field = (id) => root.querySelector(`#${id}`);
    root.querySelectorAll("[data-pay-insert]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const el = field("pay-instructions");
        const start = el.selectionStart == null ? el.value.length : el.selectionStart;
        const end = el.selectionEnd == null ? start : el.selectionEnd;
        el.setRangeText(chip.dataset.payInsert, start, end, "end");
        el.focus();
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });
    ["pay-instructions", "pay-etransfer-email"].forEach((id) => field(id).addEventListener("input", renderPreview));
    field("paySettingsSave").addEventListener("click", save);
  }

  async function load() {
    setStatus("Loading...", "");
    const { data, error } = await getSupabaseClient().from("site_settings").select("key,value").in("key", KEYS);
    if (error) { setStatus("Couldn't load these settings: " + error.message, "error"); return; }
    const map = {};
    (data || []).forEach((r) => { map[r.key] = r.value == null ? "" : String(r.value); });
    KEYS.forEach((k) => { map[k] = map[k] || ""; });
    baseline = map;
    $("pay-etransfer-email").value = map.payment_etransfer_email;
    $("pay-instructions").value = map.payment_instructions;
    $("pay-deposit-percent").value = map.payment_deposit_percent;
    $("pay-followup-days").value = map.quote_followup_days;
    ready = true;
    setStatus("", "");
    renderPreview();
  }

  async function save() {
    const v = values();
    const errors = validate(v);
    showErrors(errors);
    const firstBad = Object.keys(errors)[0];
    if (firstBad) { setStatus("Fix the highlighted field first.", "error"); $(firstBad).focus(); return; }
    const rows = KEYS.filter((k) => v[k] !== (baseline[k] || "")).map((k) => ({ key: k, value: v[k] }));
    if (!rows.length) { setStatus("No changes to save.", ""); return; }
    const btn = $("paySettingsSave");
    btn.disabled = true;
    setStatus("Saving...", "");
    const { error } = await mustAffect(getSupabaseClient().from("site_settings").upsert(rows, { onConflict: "key" }));
    btn.disabled = false;
    if (error) { setStatus("Couldn't save: " + error.message, "error"); return; }
    rows.forEach((r) => { baseline[r.key] = r.value; });
    setStatus("Saved", "success");
    // The message templates and the payment panel keep their own copy.
    if (window.AdminOrderMessages && window.AdminOrderMessages.loadSettings) window.AdminOrderMessages.loadSettings(true);
    if (window.AdminPayments) window.AdminPayments.loadSettings(true);
    if (window.AdminQuotes && window.AdminQuotes.resetSettings) window.AdminQuotes.resetSettings();
    if (typeof adminToast === "function") adminToast("Payment settings saved.", { kind: "success" });
  }

  onAdminInit(() => {
    const panel = $("settingsPanel");
    if (!panel) return;
    const root = document.createElement("div");
    root.className = "pay-settings";
    build(root);
    if (typeof window.addSettingsSection === "function") {
      window.addSettingsSection("paymentsAdmin", "Payments", root);
    } else {
      const section = document.createElement("section");
      section.id = "paymentsAdmin";
      section.className = "settings-extra";
      section.dataset.settingsTitle = "Payments";
      section.appendChild(root);
      const backup = $("backupAdmin");
      if (backup && backup.parentNode === panel) panel.insertBefore(section, backup);
      else panel.appendChild(section);
    }
    // site_settings is publicly readable, so this works before login too.
    load();
  });

  registerAdminDirtyCheck(isDirty);
})();
