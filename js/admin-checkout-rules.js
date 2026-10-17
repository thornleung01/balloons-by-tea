/* Settings > Orders (admin side): the shop-wide checkout rules.
     - Minimum notice: site_settings 'min_notice_days_default' (calendar
       days; 0 or blank = off). A product can ask for more in its own form.
     - Tax: 'tax_mode' (none | included | added), 'tax_rate' (percent),
       'tax_label' (e.g. HST) and 'tax_number' (shown on printed receipts).
     - Delivery fees live per area on the Delivery tab; this page links there.

   The math lives in js/pricing.js (window.AuraPricing), shared with the
   public cart and the order screens, so the worked example below is the
   same calculation customers get. Renders a page in the Settings sub-nav
   through window.addSettingsSection() (js/admin-content-ui.js).

   Nothing here needs the 70-checkout-rules.sql migration to save: the
   settings are plain site_settings rows. The migration adds the product
   field, the fee columns, the order breakdown columns and the server-side
   notice check, so a notice names it when it has not been run. */
(function () {
  const KEY_NOTICE = "min_notice_days_default";
  const KEY_MODE = "tax_mode";
  const KEY_RATE = "tax_rate";
  const KEY_LABEL = "tax_label";
  const KEY_NUMBER = "tax_number";
  const ALL_KEYS = [KEY_NOTICE, KEY_MODE, KEY_RATE, KEY_LABEL, KEY_NUMBER];
  const SECTION_ID = "checkoutRulesAdmin";
  const MIGRATION = "supabase-migrations/70-checkout-rules.sql";

  let baseline = null;   // saved values: { notice, mode, rate, label, number }
  let built = false;
  let loading = null;

  const P = () => window.AuraPricing;
  const $ = (id) => document.getElementById(id);

  function todayIso() { return P().localIso(new Date()); }
  function friendly(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return iso || "";
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const opts = { weekday: "short", month: "short", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString("en-US", opts);
  }

  function buildHtml() {
    return `
      <h2>Orders</h2>
      <p class="panel-subtitle">Rules for the cart and checkout. Nothing changes for customers until you set them here. Settings take effect on the website right after you save.</p>
      <div id="crMigrationNotice"></div>
      <form id="checkoutRulesForm" class="checkout-rules-form" novalidate>
        <section class="checkout-rules-block" aria-labelledby="crNoticeTitle">
          <h3 class="a-section-title" id="crNoticeTitle">Minimum notice</h3>
          <div class="field">
            <label for="cr-notice">Minimum notice (days)</label>
            <input id="cr-notice" name="notice" type="number" min="0" max="365" step="1" inputmode="numeric" placeholder="0 (off)"/>
            <p class="field-note">Customers cannot choose an event date sooner than this many calendar days from today. Weekends count. Leave blank or 0 to turn it off. A product can ask for a longer notice in its own form, and the longest one in the cart applies. Custom orders use this number only.</p>
            <p class="field-error" id="cr-error-notice" role="alert"></p>
          </div>
          <p class="a-inline-note checkout-rules-preview" id="crNoticePreview" aria-live="polite"></p>
        </section>

        <section class="checkout-rules-block" aria-labelledby="crTaxTitle">
          <h3 class="a-section-title" id="crTaxTitle">Tax</h3>
          <p class="field-note">You decide whether and how tax is charged. Check the rules for your business before turning this on.</p>
          <fieldset class="checkout-rules-modes">
            <legend class="a-visually-hidden">How tax works</legend>
            <label class="checkout-rules-mode"><input type="radio" name="taxMode" value="none"/><span class="checkout-rules-mode-body"><strong>No tax</strong><span>No tax lines anywhere. The total is items plus delivery.</span></span></label>
            <label class="checkout-rules-mode"><input type="radio" name="taxMode" value="included"/><span class="checkout-rules-mode-body"><strong>Prices include tax</strong><span>Your prices already contain the tax. Orders show how much of the total is tax. The total does not change.</span></span></label>
            <label class="checkout-rules-mode"><input type="radio" name="taxMode" value="added"/><span class="checkout-rules-mode-body"><strong>Add tax at checkout</strong><span>Tax is worked out on items plus delivery and added on top. Customers see it as its own line.</span></span></label>
          </fieldset>
          <div class="checkout-rules-taxfields" id="crTaxFields">
            <div class="field">
              <label for="cr-rate">Tax rate (%)</label>
              <input id="cr-rate" name="rate" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 13"/>
              <p class="field-error" id="cr-error-rate" role="alert"></p>
            </div>
            <div class="field">
              <label for="cr-label">Tax name</label>
              <input id="cr-label" name="label" type="text" maxlength="20" autocomplete="off" placeholder="e.g. HST"/>
              <p class="field-note">Shown next to the amount. Blank shows "Tax".</p>
            </div>
            <div class="field">
              <label for="cr-number">Business tax number (optional)</label>
              <input id="cr-number" name="number" type="text" maxlength="40" autocomplete="off" placeholder="e.g. 123456789 RT0001"/>
              <p class="field-note">Printed on work orders and receipts.</p>
            </div>
          </div>
          <p class="a-inline-note checkout-rules-example" id="crTaxExample" aria-live="polite"></p>
        </section>

        <section class="checkout-rules-block" aria-labelledby="crDeliveryTitle">
          <h3 class="a-section-title" id="crDeliveryTitle">Delivery fees</h3>
          <p class="field-note" id="crDeliverySummary">Delivery fees are set for each area on the Delivery tab.</p>
          <button type="button" class="btn btn-outline btn-sm" id="crOpenDelivery">Open the Delivery tab</button>
        </section>

        <p class="field-note">Order of the maths: item prices (sale price, size and add-ons already included), then the delivery fee, then tax, then the total.</p>
        <div class="form-status" id="crStatus" role="status"></div>
        <button type="submit" class="btn btn-primary" id="crSaveBtn">Save order rules</button>
      </form>`;
  }

  function currentValues() {
    const form = $("checkoutRulesForm");
    const mode = (form.querySelector('input[name="taxMode"]:checked') || {}).value || "none";
    return {
      notice: form.notice.value.trim(),
      mode,
      rate: form.rate.value.trim(),
      label: form.label.value.trim(),
      number: form.number.value.trim()
    };
  }

  function isDirty() {
    if (!built || !baseline || !$("checkoutRulesForm")) return false;
    const now = currentValues();
    return Object.keys(baseline).some((k) => String(now[k]) !== String(baseline[k]));
  }

  function setStatus(text, kind) {
    const el = $("crStatus");
    if (!el) return;
    el.textContent = text;
    el.className = `form-status${kind ? " " + kind : ""}`;
  }

  function parseRate(text) {
    const t = String(text || "").trim().replace(/%$/, "").trim();
    if (!t) return null;
    if (!/^\d{1,3}(\.\d{1,3})?$/.test(t)) return NaN;
    return Number(t);
  }

  function updatePreview() {
    if (!built) return;
    const v = currentValues();
    const days = P().normalizeNoticeDays(v.notice);
    const pv = $("crNoticePreview");
    if (days > 0) {
      pv.textContent = `Earliest date for a new order today: ${friendly(P().earliestDate(todayIso(), days))}`;
    } else {
      pv.textContent = "Notice is off: customers can order for any date from today.";
    }

    $("crTaxFields").hidden = v.mode === "none";
    const rate = parseRate(v.rate);
    const ex = $("crTaxExample");
    const m = P().formatMoney;
    const base = P().computeTotals({ lines: [{ price: 100, qty: 1 }], deliveryFee: 15, taxMode: "none" });
    if (v.mode === "none") {
      ex.textContent = `Example: ${m(100)} of items + ${m(15)} delivery = ${m(base.total)}. No tax line.`;
    } else if (rate === null || Number.isNaN(rate) || rate <= 0) {
      ex.textContent = "Enter a tax rate to see a worked example.";
    } else {
      const t = P().computeTotals({ lines: [{ price: 100, qty: 1 }], deliveryFee: 15, taxMode: v.mode, taxRate: rate });
      const name = P().taxLabelText(v.label, rate);
      ex.textContent = v.mode === "added"
        ? `Example: ${m(100)} of items + ${m(15)} delivery, ${name} added = ${m(t.total)} (tax ${m(t.taxAmount)}).`
        : `Example: ${m(100)} of items + ${m(15)} delivery = ${m(t.total)}, which includes ${m(t.taxAmount)} ${name}.`;
    }
  }

  function fill(values) {
    const form = $("checkoutRulesForm");
    form.notice.value = values.notice;
    form.querySelectorAll('input[name="taxMode"]').forEach((r) => { r.checked = r.value === values.mode; });
    form.rate.value = values.rate;
    form.label.value = values.label;
    form.number.value = values.number;
    updatePreview();
  }

  function clearErrors() {
    ["notice", "rate"].forEach((k) => {
      const err = $(`cr-error-${k}`);
      if (err) err.textContent = "";
    });
    $("checkoutRulesForm").querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
  }

  function fail(inputId, errId, message) {
    $(errId).textContent = message;
    const input = $(inputId);
    input.setAttribute("aria-invalid", "true");
    input.focus();
    return false;
  }

  function validate(v) {
    clearErrors();
    if (v.notice && !/^\d{1,3}$/.test(v.notice)) return fail("cr-notice", "cr-error-notice", "Enter a whole number of days, like 3, or leave it blank.");
    if (v.notice && Number(v.notice) > 365) return fail("cr-notice", "cr-error-notice", "Notice can be at most 365 days.");
    if (v.mode !== "none") {
      const rate = parseRate(v.rate);
      if (rate === null || Number.isNaN(rate)) return fail("cr-rate", "cr-error-rate", "Enter the tax rate as a percent, like 13 or 9.975.");
      if (rate <= 0 || rate > 100) return fail("cr-rate", "cr-error-rate", "The tax rate must be more than 0 and at most 100.");
    } else if (v.rate && Number.isNaN(parseRate(v.rate))) {
      return fail("cr-rate", "cr-error-rate", "Enter the tax rate as a percent, like 13, or clear it.");
    }
    return true;
  }

  async function load() {
    const client = getSupabaseClient();
    if (!client || !built) return;
    if (loading) return loading;
    loading = (async () => {
      const { data, error } = await client.from("site_settings").select("key,value").in("key", ALL_KEYS);
      if (error) {
        setStatus("Couldn't load the saved rules: " + error.message, "error");
        if (!baseline) { baseline = { notice: "", mode: "none", rate: "", label: "", number: "" }; fill(baseline); }
        return;
      }
      const map = {};
      (data || []).forEach((r) => { map[r.key] = r.value == null ? "" : String(r.value); });
      const notice = String(P().normalizeNoticeDays(map[KEY_NOTICE]) || "");
      const values = {
        notice,
        mode: P().normalizeMode(map[KEY_MODE]),
        rate: (map[KEY_RATE] || "").trim(),
        label: (map[KEY_LABEL] || "").trim(),
        number: (map[KEY_NUMBER] || "").trim()
      };
      if (!isDirty()) { baseline = { ...values }; fill(values); }
      else baseline = { ...values };
      setStatus("", "");
      await loadDeliverySummary();
    })().finally(() => { loading = null; });
    return loading;
  }

  async function loadDeliverySummary() {
    const client = getSupabaseClient();
    const el = $("crDeliverySummary");
    const notice = $("crMigrationNotice");
    const { data, error } = await client.from("delivery_areas").select("fsa,fee");
    if (error) {
      const missingCol = /fee/.test(error.message || "") || error.code === "42703" || error.code === "PGRST204";
      if (notice && missingCol) {
        notice.innerHTML = `<p class="a-inline-note checkout-rules-notice" role="status">${escapeHtml(MIGRATION)} has not been run yet. Until it is, per-product notice, delivery fees and the saved order breakdown (delivery and tax lines) are not available, and customers cannot be stopped by the server on short notice. The minimum notice and tax settings below still work on the website. Run the file once in your Supabase SQL Editor (Dashboard, SQL Editor, paste, Run).</p>`;
      }
      if (el) el.textContent = missingCol ? "Delivery fees need the migration above." : "Delivery fees are set for each area on the Delivery tab.";
      return;
    }
    if (notice) notice.innerHTML = "";
    const rows = data || [];
    const withFee = rows.filter((r) => Number(r.fee) > 0).length;
    if (el) {
      el.textContent = !rows.length
        ? "No delivery areas yet, so every address is accepted and there is no delivery fee. Add areas and set fees on the Delivery tab."
        : `${rows.length} delivery area${rows.length === 1 ? "" : "s"}, ${withFee} with a fee. Set fees for each area on the Delivery tab.`;
    }
  }

  async function save(e) {
    e.preventDefault();
    const v = currentValues();
    if (!validate(v)) return;
    const rate = parseRate(v.rate);
    const next = {
      notice: String(P().normalizeNoticeDays(v.notice) || ""),
      mode: v.mode,
      rate: rate === null || Number.isNaN(rate) ? "" : String(rate),
      label: v.label,
      number: v.number
    };
    const map = { [KEY_NOTICE]: next.notice, [KEY_MODE]: next.mode, [KEY_RATE]: next.rate, [KEY_LABEL]: next.label, [KEY_NUMBER]: next.number };
    const keyOf = { notice: KEY_NOTICE, mode: KEY_MODE, rate: KEY_RATE, label: KEY_LABEL, number: KEY_NUMBER };
    const rows = Object.keys(keyOf).filter((k) => String(next[k]) !== String(baseline ? baseline[k] : "")).map((k) => ({ key: keyOf[k], value: map[keyOf[k]] }));
    if (!rows.length) return setStatus("No changes to save.", "");
    const btn = $("crSaveBtn");
    btn.disabled = true;
    setStatus("Saving...", "");
    const { error } = await mustAffect(getSupabaseClient().from("site_settings").upsert(rows, { onConflict: "key" }));
    btn.disabled = false;
    if (error) return setStatus("Couldn't save: " + error.message, "error");
    baseline = { ...next };
    loadRules();
    fill(next);
    setStatus("Saved. The website uses these rules now.", "success");
    if (typeof adminToast === "function") adminToast("Order rules saved", "success");
  }

  function build() {
    if (built || typeof window.addSettingsSection !== "function" || !P()) return;
    const section = window.addSettingsSection(SECTION_ID, "Orders", null, { group: "business" });
    if (!section) return;
    section.innerHTML = buildHtml();
    built = true;
    const form = $("checkoutRulesForm");
    form.addEventListener("submit", save);
    form.addEventListener("input", updatePreview);
    form.addEventListener("change", updatePreview);
    $("crOpenDelivery").addEventListener("click", () => adminNavigate("delivery"));
    fill({ notice: "", mode: "none", rate: "", label: "", number: "" });
    // The Settings tab has its own onEnter; reload the saved values when this page is opened.
    const nav = $("settingsSubnav");
    if (nav) {
      nav.addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-settings-page]");
        if (btn && btn.dataset.settingsPage === SECTION_ID) load();
      });
    }
    const dash = $("dashboardView");
    if (getSupabaseClient() && dash && !dash.hidden) load();
  }

  /* ===== For the Orders tab, printouts and exports ===== */

  // The saved tax settings, read once per login for labelling orders.
  let rules = null;   // { mode, rate, label, number }
  async function loadRules() {
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data, error } = await client.from("site_settings").select("key,value").in("key", ALL_KEYS);
      if (error) return rules;
      const map = {};
      (data || []).forEach((r) => { map[r.key] = r.value == null ? "" : String(r.value); });
      rules = {
        mode: P().normalizeMode(map[KEY_MODE]),
        rate: P().normalizeRate(map[KEY_RATE]),
        label: (map[KEY_LABEL] || "").trim(),
        number: (map[KEY_NUMBER] || "").trim()
      };
    } catch (err) { /* labels fall back to "Tax" */ }
    return rules;
  }

  /* Name for the tax line of a saved order: "HST 13%" when today's saved rate
     reproduces that order's stored tax (to the cent), else just "HST". */
  function taxNameFor(b, included) {
    const label = (rules && rules.label) || "Tax";
    if (rules && rules.rate > 0) {
      const t = P().computeTotals({ lines: [{ line_total: b.subtotal }], deliveryFee: b.deliveryFee, taxMode: included ? "included" : "added", taxRate: rules.rate });
      if (Math.abs(t.taxAmount - b.taxAmount) < 0.011) return P().taxLabelText(label, rules.rate);
    }
    return label;
  }

  /* The money lines of a saved order, in order: Subtotal, Delivery, Tax,
     Adjustment, Total, Includes tax. [] for an order placed before the
     checkout rules existed (or with no delivery fee and no tax), which keeps
     showing just its Total as before. Each row: { label, value, cls }. */
  function orderTotalsRows(order) {
    if (!P()) return [];
    const b = P().orderBreakdown(order);
    if (!b.hasBreakdown || b.total === null) return [];
    const money = (n) => (typeof formatOrderMoney === "function" ? formatOrderMoney(n) || "$0" : P().formatMoney(n));
    const cents = P().toCents;
    const gross = cents(b.subtotal) + cents(b.deliveryFee);
    const included = b.taxAmount > 0 && gross === cents(b.total);
    const rows = [{ label: "Subtotal", value: money(b.subtotal) }];
    const area = String(order.delivery_area || "").trim();
    if (b.deliveryFee > 0) rows.push({ label: area ? `Delivery to ${area}` : "Delivery", value: money(b.deliveryFee) });
    else if (area) rows.push({ label: `Delivery to ${area}`, value: "Free" });
    if (b.taxAmount > 0 && !included) rows.push({ label: taxNameFor(b, false), value: money(b.taxAmount) });
    const expected = gross + (included ? 0 : cents(b.taxAmount));
    if (cents(b.total) !== expected) {
      const diff = (cents(b.total) - expected) / 100;
      rows.push({ label: "Adjustment", value: (diff < 0 ? "-" : "") + money(Math.abs(diff)) });
    }
    rows.push({ label: "Total", value: money(b.total), cls: "is-total" });
    if (included) rows.push({ label: `Includes ${taxNameFor(b, true)}`, value: money(b.taxAmount), cls: "is-muted" });
    return rows;
  }

  /* One line for a compact list: "incl. delivery $15, HST $14.95". "" if none. */
  function orderTotalsNote(order) {
    if (!P()) return "";
    const b = P().orderBreakdown(order);
    if (!b.hasBreakdown || b.total === null) return "";
    const money = (n) => (typeof formatOrderMoney === "function" ? formatOrderMoney(n) : P().formatMoney(n));
    const parts = [];
    if (b.deliveryFee > 0) parts.push(`delivery ${money(b.deliveryFee)}`);
    if (b.taxAmount > 0) {
      const included = P().toCents(b.subtotal) + P().toCents(b.deliveryFee) === P().toCents(b.total);
      parts.push(`${taxNameFor(b, included).replace(/ [\d.]+%$/, "")} ${money(b.taxAmount)}`);
    }
    return parts.length ? `incl. ${parts.join(", ")}` : "";
  }

  registerAdminDirtyCheck(isDirty);
  (window.adminSessionHooks = window.adminSessionHooks || []).push(() => { loadRules(); build(); load(); });
  onAdminInit(() => { build(); });

  window.AdminCheckoutRules = {
    refresh: () => { loadRules(); return load(); },
    orderTotalsRows, orderTotalsNote,
    taxNumber: () => (rules && rules.number) || "",
    _parseRate: parseRate
  };
})();
