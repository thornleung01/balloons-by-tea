/* Shared pricing maths (public site + admin). No dependencies.

   window.AuraPricing (or module.exports under node) is the ONE place order
   totals are worked out, so the cart drawer, the checkout summary, the
   saved order, the admin order drawer, the CSV export and the printed work
   order always agree.

   Order of operations (also documented in docs/checkout-rules.md):
     1. line prices     unit price already includes sale price, size and
                        add-ons; line = unit x qty
     2. delivery fee    from the delivery area; free when the items
                        subtotal reaches the area's "free over" amount
     3. tax             by mode, on items + delivery
     4. total

   Tax modes:
     'none'      no tax lines. total = subtotal + delivery
     'added'     tax = (subtotal + delivery) x rate, added on top
     'included'  prices already contain tax. The tax inside
                 (subtotal + delivery) is worked out for display only:
                 tax = gross x rate / (100 + rate). total is unchanged

   All maths is done in whole cents with half-up rounding, then returned in
   dollars (two decimals), so $0.10 + $0.20 is exactly $0.30. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AuraPricing = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function () {
  const MODES = ["none", "included", "added"];

  /* dollars (number or numeric string) -> whole cents, half-up. The
     toPrecision step stops 1.005 x 100 = 100.49999999999999 rounding down. */
  function toCents(value) {
    const n = typeof value === "number" ? value : parseFloat(String(value == null ? "" : value).replace(/[^0-9.\-]/g, ""));
    if (!isFinite(n)) return 0;
    const scaled = Number((n * 100).toPrecision(12));
    return scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
  }

  function fromCents(cents) {
    return Math.round(cents) / 100;
  }

  /* Round the integer fraction num/den half-up (num >= 0, den > 0). */
  function divHalfUp(num, den) {
    return Math.floor((2 * num + den) / (2 * den));
  }

  function normalizeMode(mode) {
    const m = String(mode == null ? "" : mode).trim().toLowerCase();
    return MODES.indexOf(m) > -1 ? m : "none";
  }

  /* Percent, clamped to 0..100. Kept to three decimals (9.975 works). */
  function normalizeRate(rate) {
    const n = typeof rate === "number" ? rate : parseFloat(String(rate == null ? "" : rate).replace(/[^0-9.\-]/g, ""));
    if (!isFinite(n) || n < 0) return 0;
    return Math.min(100, Math.round(n * 1000) / 1000);
  }

  /* One line's total in cents. Accepts a cart line ({price, qty}), an order
     item ({unit_price, qty, line_total}) or a bare {line_total}. */
  function lineCents(line) {
    if (!line || typeof line !== "object") return 0;
    const qty = Number(line.qty);
    const q = isFinite(qty) && qty > 0 ? qty : 1;
    if (line.line_total != null && line.line_total !== "") return Math.max(0, toCents(line.line_total));
    const unit = line.unit_price != null && line.unit_price !== "" ? line.unit_price : line.price;
    return Math.max(0, toCents(unit) * Math.round(q));
  }

  function subtotalCents(lines) {
    return (Array.isArray(lines) ? lines : []).reduce((sum, line) => sum + lineCents(line), 0);
  }

  /* Delivery fee for an area at a given items subtotal (dollars in and
     out). area = {fee, freeOver} (or {fee, free_over}). A missing area or
     a pickup order has no fee. Free when subtotal >= freeOver. */
  function deliveryFeeFor(area, subtotal) {
    if (!area) return { fee: 0, free: false, base: 0 };
    const base = Math.max(0, toCents(area.fee));
    const freeOverRaw = area.freeOver != null ? area.freeOver : area.free_over;
    const hasFreeOver = freeOverRaw != null && freeOverRaw !== "" && isFinite(Number(freeOverRaw));
    const free = base > 0 && hasFreeOver && toCents(subtotal) >= toCents(freeOverRaw);
    return { fee: free ? 0 : fromCents(base), free, base: fromCents(base) };
  }

  /* computeTotals({lines, deliveryFee, taxMode, taxRate})
       -> { subtotal, deliveryFee, taxAmount, total, taxIncluded,
            taxMode, taxRate }
     deliveryFee is dollars (default 0). taxIncluded is true only in
     'included' mode with a real tax amount: the tax is inside total, not
     on top of it. */
  function computeTotals(input) {
    const opts = input || {};
    const mode = normalizeMode(opts.taxMode);
    const rate = normalizeRate(opts.taxRate);
    const sub = subtotalCents(opts.lines);
    const fee = Math.max(0, toCents(opts.deliveryFee));
    const gross = sub + fee;
    const rateMilli = Math.round(rate * 1000);
    let tax = 0;
    let total = gross;
    if (mode === "added" && rateMilli > 0) {
      tax = divHalfUp(gross * rateMilli, 100000);
      total = gross + tax;
    } else if (mode === "included" && rateMilli > 0) {
      tax = divHalfUp(gross * rateMilli, 100000 + rateMilli);
    }
    return {
      subtotal: fromCents(sub),
      deliveryFee: fromCents(fee),
      taxAmount: fromCents(tax),
      total: fromCents(total),
      taxIncluded: mode === "included" && tax > 0,
      taxMode: mode,
      taxRate: rate
    };
  }

  /* The totals of a saved order row, for the admin and exports. Uses the
     stored fields when the order has them; an order placed before the
     checkout rules existed falls back to total_amount (and the items) so
     it keeps showing exactly what it always did. Tax amount is whatever
     was stored. Returns dollars. */
  function orderBreakdown(order) {
    const o = order || {};
    const hasNew = o.subtotal != null && o.subtotal !== "";
    const fee = Math.max(0, toCents(o.delivery_fee));
    const tax = Math.max(0, toCents(o.tax_amount));
    const itemsCents = subtotalCents(o.items);
    let totalCents;
    let subCents;
    if (o.total_amount != null && o.total_amount !== "" && isFinite(Number(o.total_amount))) {
      totalCents = toCents(o.total_amount);
    } else {
      totalCents = null;
    }
    if (hasNew) subCents = toCents(o.subtotal);
    else if (totalCents != null && !fee && !tax) subCents = totalCents;
    else subCents = itemsCents || (totalCents != null ? Math.max(0, totalCents - fee) : 0);
    return {
      subtotal: fromCents(subCents),
      deliveryFee: fromCents(fee),
      taxAmount: fromCents(tax),
      total: totalCents != null ? fromCents(totalCents) : null,
      hasBreakdown: hasNew || fee > 0 || tax > 0
    };
  }

  /* "$1,234.50" style, matching the rest of the site. */
  function formatMoney(value) {
    const n = Number(value);
    const safe = isFinite(n) ? n : 0;
    const cents = toCents(safe);
    const whole = Math.floor(Math.abs(cents) / 100);
    const frac = String(Math.abs(cents) % 100).padStart(2, "0");
    return (cents < 0 ? "-" : "") + "$" + String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + frac;
  }

  /* "Tax" label with the rate: "HST 13%". */
  function taxLabelText(label, rate) {
    const name = String(label || "").trim() || "Tax";
    const r = normalizeRate(rate);
    return r > 0 ? `${name} ${String(r)}%` : name;
  }

  /* ---- Minimum notice -------------------------------------------------
     Calendar days (not business days). A product's own notice only ever
     raises the site default, never lowers it. */
  function pad(n) { return String(n).padStart(2, "0"); }

  function isoFromParts(y, m, d) {
    return `${y}-${pad(m)}-${pad(d)}`;
  }

  function localIso(date) {
    return isoFromParts(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  /* Add whole days to an ISO date without time-zone drift (UTC maths). */
  function addDaysToIso(iso, days) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m) return null;
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + Math.round(days) * 86400000;
    const d = new Date(t);
    return isoFromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  function normalizeNoticeDays(value) {
    if (value == null || value === "") return 0;
    const n = Number(value);
    if (!isFinite(n) || n < 0) return 0;
    return Math.min(365, Math.floor(n));
  }

  /* The notice that applies: the largest of the site default and every
     product's own number (null/undefined = no opinion). */
  function requiredNoticeDays(productNotices, siteDefault) {
    let max = normalizeNoticeDays(siteDefault);
    (Array.isArray(productNotices) ? productNotices : []).forEach((v) => {
      max = Math.max(max, normalizeNoticeDays(v));
    });
    return max;
  }

  /* Earliest allowed event date (ISO) for a notice, given today's ISO date. */
  function earliestDate(todayIso, noticeDays) {
    return addDaysToIso(todayIso, normalizeNoticeDays(noticeDays));
  }

  /* First date >= startIso that is not in `unavailable` (a Set or array of
     ISO dates, e.g. blocked + fully booked). Gives up after `limit` days and
     returns the start date, so a bad data set can never loop forever. */
  function firstOpenDate(startIso, unavailable, limit) {
    const set = unavailable instanceof Set ? unavailable : new Set(Array.isArray(unavailable) ? unavailable : []);
    let cur = startIso;
    const max = limit || 400;
    for (let i = 0; i < max && cur; i++) {
      if (!set.has(cur)) return cur;
      cur = addDaysToIso(cur, 1);
    }
    return startIso;
  }

  return {
    MODES, toCents, fromCents, normalizeMode, normalizeRate, lineCents, subtotalCents,
    deliveryFeeFor, computeTotals, orderBreakdown, formatMoney, taxLabelText,
    localIso, addDaysToIso, normalizeNoticeDays, requiredNoticeDays, earliestDate, firstOpenDate
  };
});
