/* Checkout rules (customer side): minimum notice, delivery fee by area, tax.

   Everything is OFF until the owner sets it in the admin (Settings >
   Orders, Delivery tab, product "Minimum notice"). If the settings table,
   the new columns or the network are missing, every rule quietly stays off
   and ordering works exactly as before.

   Loaded after js/pricing.js and js/delivery-area.js, before js/app.js.
   Exposes window.AuraCheckout, which js/app.js, js/delivery-area.js and
   js/availability.js call into:
     ensureLoaded()          fetch the settings once (4 s limit, never throws)
     settings()              { noticeDays, taxMode, taxRate, taxLabel, taxNumber }
     setDeliveryArea(info)   called by delivery-area.js when the postal code
                             is checked ({fsa,label,fee,freeOver} or null)
     totals(cart)            AuraPricing.computeTotals + the area / labels
     noticeProblem(iso,kind) message when a date is too soon, else null
     noticeInfo(kind)        { days, earliest, reason }
   and fires "aura-rules-changed" on window whenever any of it changes. */
(function () {
  if (!window.AuraPricing) return;
  const P = window.AuraPricing;
  const FETCH_TIMEOUT_MS = 4000;
  const KEYS = ["min_notice_days_default", "tax_mode", "tax_rate", "tax_label", "tax_number"];

  const state = {
    loaded: false,
    notice: 0,
    taxMode: "none",
    taxRate: 0,
    taxLabel: "Tax",
    taxNumber: "",
    area: null,        // the postal code the customer entered, when it is in an area
    anyFee: false      // some delivery area charges a fee (set by delivery-area.js)
  };
  let loading = null;

  function fire() {
    try { window.dispatchEvent(new Event("aura-rules-changed")); } catch (e) { /* old browser */ }
  }

  /* One plain REST read (public anon key), like js/delivery-area.js, so a
     slow or missing table can't stall the page. */
  async function fetchSettings() {
    const configured = typeof isSupabaseConfigured === "function" && isSupabaseConfigured();
    if (!configured) return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(`${SUPABASE_CONFIG.url}/rest/v1/site_settings?select=key,value&key=in.(${KEYS.join(",")})`, {
        headers: { apikey: SUPABASE_CONFIG.anonKey, Accept: "application/json" },
        signal: controller ? controller.signal : undefined
      });
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data) ? data : null;
    } catch (err) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function applySettings(rows) {
    const map = {};
    (rows || []).forEach((r) => { if (r && r.key) map[r.key] = r.value; });
    state.notice = P.normalizeNoticeDays(map.min_notice_days_default);
    state.taxMode = P.normalizeMode(map.tax_mode);
    state.taxRate = P.normalizeRate(map.tax_rate);
    state.taxLabel = String(map.tax_label || "").trim() || "Tax";
    state.taxNumber = String(map.tax_number || "").trim();
    // A tax mode without a rate does nothing, so treat it as off.
    if (state.taxRate <= 0) state.taxMode = "none";
  }

  /* withAreas: also read the delivery areas (to know whether any charges a
     fee). The cart drawer and checkout ask for it; the custom-order page,
     which has no cart total, does not. */
  function ensureLoaded(withAreas) {
    if (withAreas && window.DeliveryArea && window.DeliveryArea.load) {
      Promise.resolve(window.DeliveryArea.load()).catch(() => {});
    }
    if (state.loaded) return Promise.resolve(state);
    if (!loading) {
      loading = fetchSettings().then((rows) => {
        if (rows) {
          applySettings(rows);
          state.loaded = true;
        } else {
          loading = null; // allow a later retry (offline, table missing...)
        }
        fire();
        refreshDateFields();
        return state;
      }).catch(() => { loading = null; return state; });
    }
    return loading;
  }

  function settings() {
    return { noticeDays: state.notice, taxMode: state.taxMode, taxRate: state.taxRate, taxLabel: state.taxLabel, taxNumber: state.taxNumber };
  }

  /* ---- Delivery fee -------------------------------------------------- */
  function setDeliveryArea(info) {
    const next = info && info.fsa ? { fsa: info.fsa, label: info.label || "", fee: Number(info.fee) || 0, freeOver: info.freeOver != null ? info.freeOver : null } : null;
    const same = JSON.stringify(next) === JSON.stringify(state.area);
    state.area = next;
    if (!same) fire();
  }
  function setAnyFee(flag) {
    flag = !!flag;
    if (flag !== state.anyFee) { state.anyFee = flag; fire(); }
  }

  function cartLines() {
    return typeof getCart === "function" ? getCart() : [];
  }

  function totals(cart) {
    const lines = Array.isArray(cart) ? cart : cartLines();
    const sub = P.subtotalCents(lines) / 100;
    const quote = state.area ? P.deliveryFeeFor(state.area, sub) : { fee: 0, free: false, base: 0 };
    const t = P.computeTotals({ lines, deliveryFee: quote.fee, taxMode: state.taxMode, taxRate: state.taxRate });
    t.area = state.area;
    t.feeFree = quote.free;
    t.taxName = P.taxLabelText(state.taxLabel, state.taxRate);
    t.feePending = !state.area && state.anyFee;       // a fee may apply once the postal code is known
    t.hasRules = !!(state.area && (quote.base > 0)) || t.taxMode !== "none" || t.feePending;
    return t;
  }

  /* ---- Minimum notice ------------------------------------------------ */
  function productNoticeOf(item) {
    return item && item.minNoticeDays != null ? P.normalizeNoticeDays(item.minNoticeDays) : 0;
  }

  /* { days, reason } for a form kind. Custom orders use the site default
     only; a checkout also looks at every product in the cart. */
  function noticeFor(kind) {
    let days = state.notice;
    let reason = "";
    if (kind === "checkout") {
      cartLines().forEach((line) => {
        const item = typeof findItemById === "function" ? findItemById(line.id) : null;
        const own = productNoticeOf(item) || P.normalizeNoticeDays(line.minNoticeDays);
        if (own > days) { days = own; reason = (item && item.name) || line.name || ""; }
      });
    }
    return { days, reason };
  }

  function today() { return P.localIso(new Date()); }

  function noticeInfo(kind) {
    const n = noticeFor(kind);
    return { days: n.days, reason: n.reason, earliest: n.days > 0 ? P.earliestDate(today(), n.days) : today() };
  }

  const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  function friendly(iso) {
    const m = ISO_DAY_RE.exec(iso);
    if (!m) return iso;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString("en-US", opts);
  }

  function noticeSentence(info) {
    const unit = info.days === 1 ? "day" : "days";
    const because = info.reason ? ` (${info.reason})` : "";
    return `This order needs ${info.days} ${unit} notice${because}. Earliest date: ${friendly(info.earliest)}.`;
  }

  /* null when the date is fine (or there is no rule), else the message. */
  function noticeProblem(iso, kind) {
    if (!iso || !ISO_DAY_RE.test(iso)) return null;
    const info = noticeInfo(kind);
    if (info.days <= 0) return null;
    if (iso < info.earliest) return noticeSentence(info);
    return null;
  }

  /* ---- Date fields: min attribute + note ----------------------------- */
  const FIELDS = [
    { formId: "checkoutForm", inputId: "date", kind: "checkout", noteId: "date-notice" },
    { formId: "customOrderForm", inputId: "co-event-date", kind: "custom_order", noteId: "co-date-notice" }
  ];

  function noteEl(field, input) {
    let el = document.getElementById(field.noteId);
    if (el) return el;
    el = document.createElement("p");
    el.className = "field-note checkout-notice-note";
    el.id = field.noteId;
    el.setAttribute("aria-live", "polite");
    el.hidden = true;
    // After the (availability-created) error element if present, else the input.
    const err = input.nextElementSibling && input.nextElementSibling.classList.contains("field-error") ? input.nextElementSibling : input;
    err.insertAdjacentElement("afterend", el);
    const ids = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
    if (!ids.includes(field.noteId)) { ids.push(field.noteId); input.setAttribute("aria-describedby", ids.join(" ")); }
    return el;
  }

  function refreshDateFields() {
    FIELDS.forEach((field) => {
      const form = document.getElementById(field.formId);
      const input = document.getElementById(field.inputId);
      if (!form || !input || !form.contains(input)) return;
      const el = noteEl(field, input);
      const info = noticeInfo(field.kind);
      if (info.days <= 0) {
        input.min = today();
        el.hidden = true;
        el.textContent = "";
        return;
      }
      input.min = info.earliest;
      let text = noticeSentence(info);
      // Combine with blocked / fully booked dates once those are loaded.
      const avail = window.OrderAvailability && window.OrderAvailability.peek ? window.OrderAvailability.peek() : null;
      if (avail) {
        const closed = new Set([...avail.blocked, ...avail.full]);
        if (closed.has(info.earliest)) {
          const open = P.firstOpenDate(info.earliest, closed);
          text += ` ${friendly(info.earliest)} is not available, so the first open date is ${friendly(open)}.`;
        }
      }
      el.textContent = text;
      el.hidden = false;
      // Re-flag a date that was valid before the cart or rule changed.
      const bad = input.value ? noticeProblem(input.value, field.kind) : null;
      if (bad && window.OrderAvailability && window.OrderAvailability.recheck) window.OrderAvailability.recheck(field.inputId);
    });
  }

  function wireDateFields() {
    FIELDS.forEach((field) => {
      const input = document.getElementById(field.inputId);
      if (!input) return;
      const loadAvail = () => {
        if (window.OrderAvailability && window.OrderAvailability.load) {
          window.OrderAvailability.load().then(refreshDateFields).catch(() => {});
        }
      };
      input.addEventListener("focus", loadAvail, { once: true });
      input.addEventListener("pointerdown", loadAvail, { once: true });
    });
    refreshDateFields();
  }

  /* Submit-time check, in addition to the one inside availability.js: it
     waits for the settings so a fast click can't slip past the rule. */
  window.ORDER_GUARDS = window.ORDER_GUARDS || [];
  window.ORDER_GUARDS.push(async ({ form, kind }) => {
    const field = FIELDS.find((f) => f.kind === kind && f.formId === form.id);
    if (!field) return null;
    await ensureLoaded();
    const input = document.getElementById(field.inputId);
    if (!input || !input.value) return null;
    const message = noticeProblem(input.value, kind);
    return message ? { field: input.name, message } : null;
  });

  window.addEventListener("aura-cart-changed", refreshDateFields);
  window.addEventListener("aura-rules-changed", refreshDateFields);

  function init() {
    wireDateFields();
    // The custom-order page has no cart to open: load the rules now.
    if (document.getElementById("customOrderForm")) ensureLoaded();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.AuraCheckout = {
    ensureLoaded, settings, setDeliveryArea, setAnyFee, totals,
    noticeInfo, noticeProblem, noticeSentence, refreshDateFields,
    getDeliveryArea: () => state.area
  };
})();
