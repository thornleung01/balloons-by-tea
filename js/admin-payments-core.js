/* Pure helpers for e-transfer payments and quote follow-ups (no DOM, no
   Supabase), shared by js/admin-payments.js, js/admin-quotes.js and the
   unit test. All money is handled as integer cents.

   Loaded in the browser as window.AdminPaymentsCore; also usable from node
   (module.exports) so the parsing can be tested with messy inputs. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AdminPaymentsCore = api;
})(typeof window !== "undefined" ? window : null, function () {
  /* ----- Money ----- */

  /* "$1,240.50", "1240.5", 1240.5, " 250 " -> integer cents. null when it
     isn't a plain amount of 0 or more. */
  function toCents(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") {
      return Number.isFinite(value) && value >= 0 && value < 1e8 ? Math.round((value + Number.EPSILON) * 100) : null;
    }
    const text = String(value).replace(/[\s$,]/g, "").replace(/(cad|usd)$/i, "");
    if (!/^\d+(\.\d{0,})?$/.test(text)) return null;
    const n = Number(text);
    return Number.isFinite(n) && n < 1e8 ? Math.round((n + Number.EPSILON) * 100) : null;
  }

  function centsToNumber(cents) {
    return Math.round(cents) / 100;
  }

  /* Deposit shortcut: percent of the total, rounded to the cent. */
  function depositCents(totalCents, percent) {
    const p = Number(percent);
    if (totalCents === null || totalCents === undefined || !Number.isFinite(p) || p <= 0) return null;
    return Math.round((totalCents * Math.min(p, 100)) / 100);
  }

  function percentOrDefault(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 && n <= 100 ? n : fallback;
  }

  /* payment_status from what has been paid: 0 -> unpaid, a part ->
     deposit_paid, all of it -> paid. Without a total any payment counts as
     a deposit. */
  function paymentStatusFor(paidCents, totalCents) {
    if (!paidCents || paidCents <= 0) return "unpaid";
    if (totalCents !== null && totalCents !== undefined && totalCents > 0 && paidCents >= totalCents) return "paid";
    return "deposit_paid";
  }

  function orderCents(order) {
    return {
      total: toCents(order && order.total_amount),
      paid: toCents(order && order.amount_paid) || 0,
      deposit: toCents(order && order.deposit_amount)
    };
  }

  function balanceCents(order) {
    const c = orderCents(order);
    return c.total === null ? null : Math.max(0, c.total - c.paid);
  }

  /* What to ask the customer for now: the rest of the deposit when a
     deposit is set and not yet covered, else the whole balance. null when
     there is no total yet. */
  function amountDueNowCents(order) {
    const c = orderCents(order);
    if (c.total === null) return null;
    const balance = Math.max(0, c.total - c.paid);
    if (c.deposit && c.deposit > 0 && c.paid < c.deposit) return Math.min(balance, c.deposit - c.paid);
    return balance;
  }

  /* ----- Payment events (order_events, kind 'payment') -----
     received: from_value "received:<method>:<YYYY-MM-DD>", to_value the
               amount as a decimal string, note free text.
     reversed: from_value "reversed:<id of the received event>", to_value the
               amount. The status-change events written by the database
               trigger share kind 'payment' but have other from_values. */

  const METHODS = { etransfer: "E-transfer", cash: "Cash", other: "Other" };

  function methodLabel(method) {
    return METHODS[method] || "Other";
  }

  function isPaymentEvent(ev) {
    return Boolean(ev) && ev.kind === "payment" && /^(received|reversed):/.test(String(ev.from_value || ""));
  }

  function paymentEventFields(ev) {
    const parts = String(ev.from_value || "").split(":");
    return { type: parts[0], method: parts[1] || "other", date: parts[2] || "", reverses: parts[0] === "reversed" ? parts[1] : "" };
  }

  /* All recorded payments for an order, oldest first, each marked with
     `reversed` when a later reversal event points at it. */
  function parsePaymentEvents(events) {
    const list = (events || []).filter(isPaymentEvent).slice().sort((a, b) => {
      const ta = Date.parse(a.created_at || "") || 0;
      const tb = Date.parse(b.created_at || "") || 0;
      return ta - tb || Number(a.id || 0) - Number(b.id || 0);
    });
    const reversedIds = new Set();
    list.forEach((ev) => {
      const f = paymentEventFields(ev);
      if (f.type === "reversed" && f.reverses) reversedIds.add(String(f.reverses));
    });
    const payments = [];
    list.forEach((ev) => {
      const f = paymentEventFields(ev);
      if (f.type !== "received") return;
      payments.push({
        id: ev.id,
        amountCents: toCents(ev.to_value) || 0,
        method: METHODS[f.method] ? f.method : "other",
        date: f.date,
        note: ev.note || "",
        createdAt: ev.created_at,
        reversed: reversedIds.has(String(ev.id))
      });
    });
    return { payments, active: payments.filter((p) => !p.reversed), last: payments.filter((p) => !p.reversed).slice(-1)[0] || null };
  }

  function describePaymentEvent(ev) {
    const f = paymentEventFields(ev);
    const amount = centsToNumber(toCents(ev.to_value) || 0);
    const money = "$" + amount.toLocaleString("en-US", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 });
    if (f.type === "reversed") return `Payment reversed: ${money}`;
    const when = f.date ? ` received ${f.date}` : "";
    return `Payment recorded: ${money} by ${methodLabel(f.method).toLowerCase()}${when}`;
  }

  /* ----- Reference format and parsing pasted bank text ----- */

  const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  // BT-7K3Q9 with any of: case, no dash, spaces, dots, underscores around
  // it; not glued to other letters or digits.
  const REF_RE = /(^|[^A-Za-z0-9])B[\s]?T[\s\-_.:#]{0,3}([A-HJ-KM-NP-Za-hj-km-np-z2-9]{5,6})(?![A-Za-z0-9])/gi;

  function normalizeReference(code) {
    return "BT-" + String(code || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  }

  /* Every reference mentioned in text, in order: [{ code: "BT-7K3Q9",
     alt: "BT-7K3Q" (the 5-character reading of a 6-character hit, or ""),
     index, end }]. */
  function findReferences(text) {
    const out = [];
    const src = String(text || "");
    REF_RE.lastIndex = 0;
    let m;
    while ((m = REF_RE.exec(src))) {
      const code = m[2].toUpperCase();
      const start = m.index + m[1].length;
      out.push({
        code: normalizeReference(code),
        alt: code.length === 6 ? normalizeReference(code.slice(0, 5)) : "",
        index: start,
        end: m.index + m[0].length
      });
      // The leading separator belongs to the next match too.
      REF_RE.lastIndex = m.index + m[0].length;
    }
    return out;
  }

  const DATE_RES = [/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, /\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?/gi];

  /* Dollar amounts in a piece of text as integer cents. `strong` amounts
     have a $ sign, a CAD/USD tag or cents; bare whole numbers come back as
     `weak` and are only used when nothing stronger is there. Reference
     codes, dates and times are removed first so '7K3Q9' doesn't read as 7. */
  function findAmounts(text, refs) {
    let src = String(text || "");
    (refs || findReferences(src)).slice().sort((a, b) => b.index - a.index).forEach((r) => {
      src = src.slice(0, r.index) + " ".repeat(r.end - r.index) + src.slice(r.end);
    });
    DATE_RES.forEach((re) => { src = src.replace(re, (m) => " ".repeat(m.length)); });
    const strong = [];
    const weak = [];
    const re = /(\$|CAD\s*|USD\s*)?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?!\d)(\s*(?:CAD|USD|dollars?))?/gi;
    let m;
    while ((m = re.exec(src))) {
      const before = src[m.index + m[0].search(/\d/) - 1];
      if (before && /[A-Za-z0-9]/.test(before) && !m[1]) continue; // part of a longer token
      const cents = toCents((m[2] + (m[3] || "")));
      if (cents === null || cents === 0) continue;
      const hasMarker = Boolean(m[1] || m[4]) || Boolean(m[3]);
      // Amounts glued to a letter on the right are part of an id ("C1A2B").
      const after = src[m.index + m[0].length];
      if (after && /[A-Za-z]/.test(after) && !m[4]) continue;
      (hasMarker ? strong : weak).push(cents);
    }
    return { strong, weak };
  }

  function snippet(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    return t.length > 140 ? t.slice(0, 137) + "..." : t;
  }

  function chooseAmount(a) {
    const pick = a.strong.length ? a.strong : a.weak;
    const distinct = Array.from(new Set(pick));
    if (distinct.length === 1) return { amountCents: distinct[0], ambiguous: false, candidates: distinct, weak: !a.strong.length };
    return { amountCents: null, ambiguous: distinct.length > 1, candidates: distinct, weak: !a.strong.length };
  }

  /* Pasted free text -> [{ text, code, alt, amountCents, candidates,
     ambiguous, weak }]. One entry per reference found; text with amounts
     but no reference becomes an entry with code "" (listed as unmatched).
     Blank lines separate payments (an e-transfer email pasted whole); when a
     block holds several references it is read line by line instead. */
  function parsePasted(text) {
    const entries = [];
    const blocks = String(text || "").replace(/\r/g, "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    const addEntry = (chunk, ref, amounts, extra) => {
      const chosen = chooseAmount(amounts);
      entries.push(Object.assign({ text: snippet(chunk), code: ref ? ref.code : "", alt: ref ? ref.alt : "" }, chosen, extra || {}));
    };
    blocks.forEach((block) => {
      const refs = findReferences(block);
      if (refs.length <= 1) {
        const blockLines = block.split("\n").map((l) => l.trim()).filter(Boolean);
        const refLine = refs.length ? blockLines.find((l) => findReferences(l).length) : null;
        const refLineAmounts = refLine ? findAmounts(refLine, findReferences(refLine)) : null;
        if (refLine && blockLines.length > 1 && refLineAmounts.strong.length) {
          // The reference line carries its own amount, so the other lines are
          // other payments (a list of single-line notices), not details of
          // this one. Lines repeating the same amount are details, not new.
          const main = chooseAmount(refLineAmounts);
          blockLines.forEach((line) => {
            if (line === refLine) { addEntry(refLine, refs[0], refLineAmounts); return; }
            const a = findAmounts(line, []);
            const c = chooseAmount(a);
            if (!a.strong.length && !a.weak.length) return;
            if (c.amountCents !== null && c.amountCents === main.amountCents) return;
            addEntry(line, null, a);
          });
          return;
        }
        const amounts = findAmounts(block, refs);
        if (refs.length || amounts.strong.length || amounts.weak.length) addEntry(block, refs[0] || null, amounts);
        return;
      }
      // Several references in one block: one payment per line (or per
      // reference when a single line mentions many).
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      lines.forEach((line, i) => {
        const lineRefs = findReferences(line);
        if (!lineRefs.length) {
          const amounts = findAmounts(line, []);
          const prevHadRef = i > 0 && findReferences(lines[i - 1]).length > 0;
          // A bare amount line right after a reference line belongs to it
          // when that line had no amount of its own; handled below, so only
          // report free-standing amount lines here.
          if ((amounts.strong.length || amounts.weak.length) && !(prevHadRef && lineNeedsAmount(lines[i - 1]))) addEntry(line, null, amounts);
          return;
        }
        const amounts = findAmounts(line, lineRefs);
        let pool = amounts;
        if (!amounts.strong.length && !amounts.weak.length && i + 1 < lines.length && !findReferences(lines[i + 1]).length) {
          pool = findAmounts(lines[i + 1], []);
        }
        const all = pool.strong.length ? pool.strong : pool.weak;
        if (lineRefs.length === 1) {
          addEntry(line, lineRefs[0], pool);
        } else if (all.length === lineRefs.length) {
          lineRefs.forEach((r, k) => {
            const single = { strong: pool.strong.length ? [all[k]] : [], weak: pool.strong.length ? [] : [all[k]] };
            addEntry(line, r, single);
          });
        } else {
          // Can't tell which amount goes with which reference.
          lineRefs.forEach((r) => addEntry(line, r, { strong: [], weak: [] }, { ambiguous: all.length > 0, candidates: Array.from(new Set(all)), shared: true }));
        }
      });
    });
    return entries;
  }

  function lineNeedsAmount(line) {
    const a = findAmounts(line, findReferences(line));
    return !a.strong.length && !a.weak.length;
  }

  /* entries + orders -> { matches, unmatched }. A match needs an order whose
     payment_reference equals the code (or its 5-character reading). The
     same reference + amount pasted twice is flagged as a duplicate. */
  function matchEntries(entries, orders) {
    const byRef = new Map();
    (orders || []).forEach((o) => { if (o && o.payment_reference) byRef.set(String(o.payment_reference).toUpperCase(), o); });
    const matches = [];
    const unmatched = [];
    const seen = new Set();
    entries.forEach((e) => {
      let order = e.code ? byRef.get(e.code) : null;
      let usedCode = e.code;
      if (!order && e.alt) { order = byRef.get(e.alt); usedCode = e.alt; }
      if (!order) { unmatched.push(e); return; }
      const key = `${usedCode}|${e.amountCents}`;
      const duplicate = seen.has(key);
      seen.add(key);
      const warnings = [];
      const balance = balanceCents(order);
      if ((order.status || "new") === "cancelled") warnings.push("This order is cancelled.");
      if (e.amountCents === null) warnings.push(e.ambiguous ? "More than one amount found. Type the amount." : "No amount found. Type the amount.");
      else if (e.weak) warnings.push("Amount guessed from a plain number. Check it.");
      if (balance !== null && e.amountCents !== null && e.amountCents > balance) warnings.push(balance === 0 ? "Nothing is owing on this order." : "More than the balance due.");
      if (duplicate) warnings.push("Pasted twice.");
      matches.push({ entry: e, order, code: usedCode, amountCents: e.amountCents, balanceCents: balance, warnings, duplicate });
    });
    return { matches, unmatched };
  }

  /* ----- Dates ----- */

  function isoToUtcDays(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return m ? Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000) : null;
  }

  /* Whole days from todayIso to eventIso (negative when past), or null. */
  function daysUntil(eventIso, todayIso) {
    const a = isoToUtcDays(eventIso);
    const b = isoToUtcDays(todayIso);
    return a === null || b === null ? null : a - b;
  }

  /* "In 3 days" badge tone: danger at 3 days or fewer (and for events already
     past with money owing), warning at 7 or fewer. */
  function eventUrgency(days) {
    if (days === null) return "";
    if (days <= 3) return "danger";
    if (days <= 7) return "warning";
    return "";
  }

  function daysUntilLabel(days) {
    if (days === null) return "";
    if (days < 0) return days === -1 ? "Yesterday" : `${-days} days ago`;
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    return `In ${days} days`;
  }

  /* ----- Quotes ----- */

  /* Whole days since a timestamp (rounded down), or null. */
  function daysSince(timestamp, now) {
    const t = Date.parse(timestamp || "");
    if (!Number.isFinite(t)) return null;
    const n = now instanceof Date ? now.getTime() : Number(now) || Date.now();
    return Math.max(0, Math.floor((n - t) / 86400000));
  }

  /* warning at followupDays, danger at twice that. */
  function quoteTone(days, followupDays) {
    if (days === null) return "";
    if (days >= followupDays * 2) return "danger";
    if (days >= followupDays) return "warning";
    return "";
  }

  function quoteAgeLabel(days) {
    if (days === null) return "Quoted a while ago";
    if (days === 0) return "Quoted today";
    if (days === 1) return "Quoted 1 day ago";
    return `Quoted ${days} days ago`;
  }

  /* Quoted orders that are due a follow-up, oldest quote first. `sentAt` is
     quote_sent_at when the migration has run, else created_at. */
  function quotesToFollowUp(orders, followupDays, now) {
    return (orders || [])
      .filter((o) => (o.status || "new") === "quoted")
      .map((o) => {
        const sentAt = o.quote_sent_at || o.created_at;
        return { order: o, sentAt, days: daysSince(sentAt, now) };
      })
      .filter((q) => q.days !== null && q.days >= followupDays)
      .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
  }

  return {
    REF_ALPHABET, METHODS,
    toCents, centsToNumber, depositCents, percentOrDefault, paymentStatusFor, orderCents, balanceCents, amountDueNowCents,
    methodLabel, isPaymentEvent, parsePaymentEvents, describePaymentEvent,
    normalizeReference, findReferences, findAmounts, parsePasted, matchEntries,
    daysUntil, eventUrgency, daysUntilLabel, daysSince, quoteTone, quoteAgeLabel, quotesToFollowUp
  };
});
