/* Customer order status page (order.html).

   Reads the private link token from ?t=, asks the database for that one
   order through the public_order_status() function (see
   supabase-migrations/100-order-link.sql), and shows the status, timeline,
   event details, items, money and how to pay. The function returns only
   safe fields: no phone, email, address or private notes.

   Privacy rules this file follows:
   - the token is never sent anywhere except that one function call (no
     analytics, no logging, no copy into other URLs);
   - every piece of order text goes into the page through escapeText();
   - on any problem the page says the same generic thing.

   Plain script, no build step. Needs js/supabase-config.js
   (getSupabaseClient). Loaded before js/app.js. */
(function () {
  "use strict";

  // app.js calls trackEvent() from its cart code. This page deliberately
  // does not load analytics.js (it would see the token in the address), so
  // give app.js a harmless stand-in.
  if (typeof window.trackEvent !== "function") window.trackEvent = function () {};

  const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const BUSINESS = "Balloons by Tea";
  const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  let root = null;
  let token = "";
  let contact = { whatsapp: "", email: "", phone: "" };
  let current = null; // the order as last loaded
  let lastView = "";  // "order" | "notfound" | "error": what is on screen
  let focusHeading = true;
  let loading = false;

  /* ----- Small helpers ----- */

  function escapeText(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function currencySymbol() {
    try { if (typeof CONFIG !== "undefined" && CONFIG.currencySymbol) return CONFIG.currencySymbol; } catch (e) { /* default */ }
    return "$";
  }

  function money(value) {
    const n = Number(value);
    if (value == null || !isFinite(n)) return "";
    const whole = Math.abs(n - Math.round(n)) < 0.005;
    const text = Math.abs(n).toLocaleString("en-CA", {
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2
    });
    return `${n < 0 ? "-" : ""}${currencySymbol()}${text}`;
  }

  /* 'YYYY-MM-DD' -> local Date (no timezone shift), or null. */
  function parseDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }

  function longDay(d) {
    return `${WEEKDAYS_SHORT[d.getDay()]}, ${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }

  function shortStamp(value) {
    const d = new Date(value);
    if (!value || isNaN(d.getTime())) return "";
    return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;
  }

  function longStamp(value) {
    const d = new Date(value);
    if (!value || isNaN(d.getTime())) return "";
    return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall back below */ }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "order-copy-scratch";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  /* ----- Contact details ----- */

  function footerHref(selector) {
    const a = document.querySelector(selector);
    return a ? a.getAttribute("href") || "" : "";
  }

  async function loadContact() {
    const client = typeof getSupabaseClient === "function" ? getSupabaseClient() : null;
    let map = {};
    if (client) {
      try {
        const { data, error } = await client.from("site_settings").select("key,value")
          .in("key", ["contact_whatsapp", "contact_email", "contact_phone"]);
        if (!error) (data || []).forEach((r) => { map[r.key] = String(r.value || "").trim(); });
      } catch (e) { map = {}; }
    }
    const footerWa = footerHref('.footer a[href^="https://wa.me/"]');
    const footerMail = footerHref('.footer a[href^="mailto:"]').replace(/^mailto:/, "");
    contact = {
      whatsapp: map.contact_whatsapp || footerWa,
      email: map.contact_email || footerMail,
      phone: map.contact_phone || ""
    };
  }

  function contactButtons(ref) {
    const subject = ref ? `Order ${ref}` : "My order";
    const text = ref ? `Hi! I have a question about my order ${ref}.` : "Hi! I have a question about my order.";
    const parts = [];
    // js/site-content.js rewrites every https://wa.me/ link on the page to
    // the plain contact link, which would drop the prefilled message, so
    // build the equivalent api.whatsapp.com link for a wa.me/<number> URL.
    const wa = /^https:\/\/wa\.me\/(\d{6,15})(?:[/?#].*)?$/.exec(contact.whatsapp);
    if (wa) {
      parts.push(`<a class="btn btn-primary" href="${escapeText("https://api.whatsapp.com/send?phone=" + wa[1] + "&text=" + encodeURIComponent(text))}" target="_blank" rel="noopener noreferrer">Message us on WhatsApp</a>`);
    } else if (/^https:\/\//.test(contact.whatsapp)) {
      parts.push(`<a class="btn btn-primary" href="${escapeText(contact.whatsapp)}" target="_blank" rel="noopener noreferrer">Message us on WhatsApp</a>`);
    }
    if (/^[^\s@]+@[^\s@]+$/.test(contact.email)) {
      parts.push(`<button type="button" class="btn btn-outline" data-order-mail="${escapeText("mailto:" + contact.email + "?subject=" + encodeURIComponent(subject))}">Email us</button>`);
    }
    return parts.join("");
  }

  /* ----- Wording ----- */

  function headline(o) {
    const custom = o.kind === "custom";
    const owed = o.money && o.money.balance != null && o.money.balance > 0;
    switch (o.stage) {
      case "cancelled":
        return ["This order was cancelled", "If that does not look right, please message us and we will sort it out."];
      case "fulfilled":
        return ["All done, thank you!", "We hope you love your balloons. Photos from the day are always welcome."];
      case "confirmed":
        return owed
          ? ["You are booked in", `Your date is confirmed. A balance of ${money(o.money.balance)} is still due.`]
          : ["You are all set", "Your date is confirmed and nothing is owing. We will see you then."];
      case "quoted":
        return custom
          ? ["Your quote is ready", "Have a look at the details below. Message us to confirm and we will lock in your date."]
          : ["We have reviewed your order", "Everything is below. Message us if you would like to change anything."];
      case "contacted":
        return custom
          ? ["We are putting your quote together", "We have been in touch about your request. Check your messages for the details."]
          : ["We are working on your order", "We have been in touch about your order. Check your messages for the details."];
      default:
        return custom
          ? ["We are preparing your quote", "Thank you for your request. We will be in touch soon with a quote."]
          : ["We have received your order", "Thank you! We will be in touch shortly to confirm the details and your total."];
    }
  }

  function stepLabel(key, o) {
    const custom = o.kind === "custom";
    switch (key) {
      case "placed": return custom ? "Request received" : "Order received";
      case "contacted": return "We are in touch";
      case "quoted": return custom ? "Quote sent" : "Order reviewed";
      case "confirmed": return o.payment_status === "paid" ? "Confirmed and paid" : (o.payment_status === "deposit_paid" ? "Confirmed, deposit received" : "Confirmed");
      case "fulfilled": return o.event && o.event.fulfillment === "pickup" ? "Picked up" : "Delivered and set up";
      case "cancelled": return "Cancelled";
      default: return key;
    }
  }

  /* ----- Rendering ----- */

  function timelineHtml(o) {
    const steps = Array.isArray(o.timeline) ? o.timeline : [];
    return `<ol class="order-steps">${steps.map((s) => {
      const cls = s.current ? "is-current" : (s.done ? "is-done" : "is-todo");
      const stamp = s.done ? shortStamp(s.at) : "";
      const state = s.current ? "Current step: " : (s.done ? "Done: " : "Not yet: ");
      return `<li class="order-step ${cls}"${s.current ? ' aria-current="step"' : ""}>
        <span class="order-step-dot" aria-hidden="true"></span>
        <span class="order-step-text"><span class="visually-hidden">${state}</span>${escapeText(stepLabel(s.key, o))}${stamp ? `<span class="order-step-date">${escapeText(stamp)}</span>` : ""}</span>
      </li>`;
    }).join("")}</ol>`;
  }

  function eventHtml(o) {
    const ev = o.event || {};
    const day = parseDay(ev.on);
    const when = day ? longDay(day) : (ev.text || "");
    if (!when && !ev.time) return "";
    const pickup = ev.fulfillment === "pickup";
    const rows = [
      when ? ["Date", when] : null,
      ev.time ? ["Time", ev.time] : null,
      ["How", pickup ? "Pick-up from us" : `Delivery${ev.area ? ` (${ev.area})` : ""}`]
    ].filter(Boolean);
    return `<section class="order-card" aria-labelledby="ordEventTitle">
      <h2 id="ordEventTitle" class="order-card-title">Your event</h2>
      <dl class="order-facts">${rows.map((r) => `<div><dt>${escapeText(r[0])}</dt><dd>${escapeText(r[1])}</dd></div>`).join("")}</dl>
      ${day ? '<button type="button" class="btn btn-outline order-cal-btn" data-order-cal>Add to calendar</button>' : ""}
    </section>`;
  }

  function itemsHtml(o) {
    const items = Array.isArray(o.items) ? o.items : [];
    if (!items.length) {
      return `<section class="order-card" aria-labelledby="ordItemsTitle">
        <h2 id="ordItemsTitle" class="order-card-title">What you asked for</h2>
        <p class="order-muted">${o.kind === "custom" ? "We will list everything here once your quote is ready." : "Your item list will appear here."}</p>
      </section>`;
    }
    const lis = items.map((l) => {
      const opts = [];
      if (l.variant) opts.push(escapeText(l.variant));
      (l.addons || []).forEach((a) => opts.push("+ " + escapeText(a)));
      const colors = Array.isArray(l.colors) ? l.colors : [];
      const sub = opts.map((t) => `<span class="order-item-opt">${t}</span>`).join("")
        + (colors.length ? `<span class="order-item-opt">Colours: ${colors.map(escapeText).join(", ")}</span>` : "")
        + (l.colour_notes ? `<span class="order-item-opt">${escapeText(l.colour_notes)}</span>` : "");
      const qty = Number(l.qty) > 0 ? Number(l.qty) : 1;
      return `<li class="order-item">
        <span class="order-item-main"><span class="order-item-name">${qty > 1 ? `${escapeText(qty)} x ` : ""}${escapeText(l.name)}</span>${sub}</span>
        <span class="order-item-price">${l.line_total != null ? escapeText(money(l.line_total)) : ""}</span>
      </li>`;
    }).join("");
    return `<section class="order-card" aria-labelledby="ordItemsTitle">
      <h2 id="ordItemsTitle" class="order-card-title">Items</h2>
      <ul class="order-items">${lis}</ul>
      ${o.colour_notes ? `<p class="order-muted order-colour-notes">Colour notes: ${escapeText(o.colour_notes)}</p>` : ""}
    </section>`;
  }

  function moneyHtml(o) {
    const m = o.money || {};
    const rows = [];
    if (m.subtotal != null) rows.push(["Subtotal", money(m.subtotal)]);
    if (m.delivery_fee != null) rows.push(["Delivery", Number(m.delivery_fee) === 0 ? "Free" : money(m.delivery_fee)]);
    if (m.tax_amount != null) rows.push([m.tax_label || "Tax", money(m.tax_amount)]);
    const total = m.total != null ? money(m.total) : "To be confirmed";
    rows.push(["Total", total, "is-total"]);
    if (Number(m.paid) > 0) rows.push(["Paid so far", money(m.paid)]);
    if (m.balance != null) rows.push(["Balance due", money(m.balance) || `${currencySymbol()}0`, m.balance > 0 ? "is-balance" : ""]);
    return `<section class="order-card" aria-labelledby="ordMoneyTitle">
      <h2 id="ordMoneyTitle" class="order-card-title">Payment summary</h2>
      <dl class="order-money">${rows.map((r) => `<div class="${r[2] || ""}"><dt>${escapeText(r[0])}</dt><dd>${escapeText(r[1])}</dd></div>`).join("")}</dl>
      ${m.total == null && o.kind === "custom" ? '<p class="order-muted">Your total will be here once we have sent your quote.</p>' : ""}
    </section>`;
  }

  function payHtml(o) {
    const p = o.payment;
    if (!p) return "";
    const lines = [];
    if (p.etransfer_email) {
      lines.push(`<div class="order-copy-row"><span class="order-copy-label">Send an e-transfer to</span>
        <span class="order-copy-value">${escapeText(p.etransfer_email)}</span>
        <button type="button" class="btn btn-outline btn-sm order-copy-btn" data-copy="${escapeText(p.etransfer_email)}" data-copy-label="the e-transfer email">Copy email</button></div>`);
    }
    if (p.reference) {
      lines.push(`<div class="order-copy-row"><span class="order-copy-label">Put this reference in the message</span>
        <span class="order-copy-value">${escapeText(p.reference)}</span>
        <button type="button" class="btn btn-outline btn-sm order-copy-btn" data-copy="${escapeText(p.reference)}" data-copy-label="the reference">Copy reference</button></div>`);
    }
    return `<section class="order-card order-pay" aria-labelledby="ordPayTitle">
      <h2 id="ordPayTitle" class="order-card-title">How to pay</h2>
      <p class="order-pay-due">Balance due: <strong>${escapeText(money(o.money.balance))}</strong></p>
      ${lines.join("")}
      ${p.instructions ? `<p class="order-pay-note">${escapeText(p.instructions)}</p>` : ""}
      <p class="order-muted" role="status" aria-live="polite" data-copy-status></p>
    </section>`;
  }

  function render(o) {
    current = o;
    lastView = "order";
    const [title, sub] = headline(o);
    const ref = o.reference || "";
    document.title = `${ref ? "Order " + ref : "Your order"} | ${BUSINESS}`;
    root.setAttribute("aria-busy", "false");
    const hello = o.first_name ? `Hi ${escapeText(o.first_name)}` : "Hello";
    root.innerHTML = `<div class="container order-page-inner">
      <section class="order-card order-status-card order-stage-${escapeText(o.stage)}" aria-labelledby="ordTitle">
        <p class="order-eyebrow">${hello}</p>
        <h2 id="ordTitle" class="order-headline" tabindex="-1">${escapeText(title)}</h2>
        <p class="order-sub">${escapeText(sub)}</p>
        <div class="order-meta">
          ${ref ? `<span class="order-ref-chip">Order ${escapeText(ref)}</span>` : ""}
          ${o.alt_reference ? `<span class="order-ref-alt">Also: ${escapeText(o.alt_reference)}</span>` : ""}
          <span class="order-status-pill">${escapeText(o.status_label || "")}</span>
        </div>
        ${timelineHtml(o)}
        <p class="order-updated">Last updated ${escapeText(longStamp(o.updated_at || o.created_at))}</p>
      </section>
      ${payHtml(o)}
      ${eventHtml(o)}
      ${itemsHtml(o)}
      ${moneyHtml(o)}
      <section class="order-card order-help" aria-labelledby="ordHelpTitle">
        <h2 id="ordHelpTitle" class="order-card-title">Questions or changes?</h2>
        <p class="order-muted">Message us and mention your order number${ref ? ` (${escapeText(ref)})` : ""}.</p>
        <div class="order-actions">
          ${contactButtons(ref)}
          <button type="button" class="btn btn-ghost" data-order-refresh>Check for updates</button>
          <button type="button" class="btn btn-ghost order-print-btn" data-order-print>Print</button>
        </div>
        <p class="order-muted order-private-note">This page is private to you. Anyone with this link can see your order, so please do not share it.</p>
      </section>
    </div>`;
    wire();
  }

  function stateHtml(kind) {
    const ref = "";
    const buttons = contactButtons(ref);
    if (kind === "error") {
      return `<div class="container order-page-inner"><section class="order-card order-state" aria-labelledby="ordTitle">
        <h2 id="ordTitle" class="order-headline" tabindex="-1">We could not load your order</h2>
        <p class="order-sub">Something went wrong on our side or with your connection. Please try again in a moment.</p>
        <div class="order-actions"><button type="button" class="btn btn-primary" data-order-refresh>Try again</button>${buttons}</div>
      </section></div>`;
    }
    return `<div class="container order-page-inner"><section class="order-card order-state" aria-labelledby="ordTitle">
      <h2 id="ordTitle" class="order-headline" tabindex="-1">We could not find that order</h2>
      <p class="order-sub">Check the link in your email or message, or message us and we will help.</p>
      <div class="order-actions">${buttons}<a class="btn btn-ghost" href="index.html">Back to home</a></div>
    </section></div>`;
  }

  function showState(kind) {
    current = null;
    lastView = kind;
    document.title = `Your order | ${BUSINESS}`;
    root.setAttribute("aria-busy", "false");
    root.innerHTML = stateHtml(kind);
    wire();
  }

  function showLoading() {
    root.setAttribute("aria-busy", "true");
    root.innerHTML = `<div class="container order-page-inner"><div class="order-skel" role="status">
      <span class="visually-hidden">Loading your order</span>
      <div class="skeleton-line order-skel-title"></div>
      <div class="skeleton-line order-skel-block"></div>
      <div class="skeleton-line order-skel-block"></div>
      <div class="skeleton-line order-skel-block"></div>
    </div></div>`;
  }

  function wire() {
    const heading = root.querySelector("#ordTitle");
    if (heading && focusHeading) { focusHeading = false; try { heading.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    root.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await copyText(btn.getAttribute("data-copy"));
        const status = root.querySelector("[data-copy-status]");
        if (status) status.textContent = ok ? `Copied ${btn.getAttribute("data-copy-label")}.` : "Could not copy. Please select the text and copy it.";
      });
    });
    root.querySelectorAll("[data-order-refresh]").forEach((btn) => btn.addEventListener("click", () => load(true)));
    // A button, not a mailto: link: site-content.js rewrites the text of every
    // mailto: link on the page to the bare address.
    root.querySelectorAll("[data-order-mail]").forEach((btn) => btn.addEventListener("click", () => { window.location.href = btn.getAttribute("data-order-mail"); }));
    root.querySelectorAll("[data-order-print]").forEach((btn) => btn.addEventListener("click", () => window.print()));
    root.querySelectorAll("[data-order-cal]").forEach((btn) => btn.addEventListener("click", () => downloadCalendar(current)));
  }

  /* ----- Add to calendar (.ics made in the browser) ----- */

  /* "14:00", "2 PM", "2:30pm", "2-4pm", "10am - 12pm" -> { start, end } in
     minutes since midnight (end may be null). null when there is no time. */
  function parseTimeRange(text) {
    const re = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/gi;
    const found = [];
    let m;
    while ((m = re.exec(String(text || ""))) && found.length < 2) {
      let h = Number(m[1]);
      const min = Number(m[2] || 0);
      const mer = (m[3] || "").toLowerCase().replace(/\./g, "");
      if (h > 24 || min > 59) continue;
      found.push({ h, min, mer });
    }
    if (!found.length) return null;
    if (found.length === 2 && !found[0].mer && found[1].mer) found[0].mer = found[1].mer;
    const toMin = (t) => {
      let h = t.h;
      if (t.mer === "pm" && h < 12) h += 12;
      if (t.mer === "am" && h === 12) h = 0;
      return (h % 24) * 60 + t.min;
    };
    const start = toMin(found[0]);
    let end = found[1] ? toMin(found[1]) : null;
    if (end !== null && end <= start) end = null;
    return { start, end };
  }

  function icsText(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }

  function pad(n) { return String(n).padStart(2, "0"); }

  function icsStamp(day, minutes) {
    const base = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes, 0);
    return `${base.getFullYear()}${pad(base.getMonth() + 1)}${pad(base.getDate())}T${pad(base.getHours())}${pad(base.getMinutes())}00`;
  }

  function buildIcs(o) {
    const ev = o.event || {};
    const day = parseDay(ev.on);
    if (!day) return "";
    const range = parseTimeRange(ev.time);
    const pickup = ev.fulfillment === "pickup";
    const summary = `${BUSINESS}: ${pickup ? "pick up your balloons" : "balloon delivery"}`;
    const desc = [o.reference ? `Order ${o.reference}` : "", ev.time ? `Time: ${ev.time}` : "", "Questions? Message us any time."].filter(Boolean).join("\n");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//${BUSINESS}//Order//EN`, "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
      `UID:${(o.reference || "order").replace(/[^A-Za-z0-9-]/g, "")}-${day.getFullYear()}${pad(day.getMonth() + 1)}${pad(day.getDate())}@balloonsbytea`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`];
    if (range) {
      const end = range.end !== null ? range.end : range.start + 60;
      lines.push(`DTSTART:${icsStamp(day, range.start)}`, `DTEND:${icsStamp(day, end)}`);
    } else {
      const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
      lines.push(`DTSTART;VALUE=DATE:${day.getFullYear()}${pad(day.getMonth() + 1)}${pad(day.getDate())}`,
        `DTEND;VALUE=DATE:${next.getFullYear()}${pad(next.getMonth() + 1)}${pad(next.getDate())}`);
    }
    lines.push(`SUMMARY:${icsText(summary)}`, `DESCRIPTION:${icsText(desc)}`, "END:VEVENT", "END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
  }

  function downloadCalendar(o) {
    const ics = o ? buildIcs(o) : "";
    if (!ics) return;
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "balloons-by-tea-order.ics";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ----- Loading ----- */

  async function load(isRefresh) {
    if (loading) return;
    loading = true;
    if (isRefresh) focusHeading = true;
    showLoading();
    try {
      if (!TOKEN_RE.test(token)) { showState("notfound"); return; }
      const client = typeof getSupabaseClient === "function" ? getSupabaseClient() : null;
      if (!client) { showState("error"); return; }
      const { data, error } = await client.rpc("public_order_status", { p_token: token });
      if (error) { showState("error"); return; }
      if (!data || typeof data !== "object") { showState("notfound"); return; }
      render(data);
    } catch (e) {
      showState("error");
    } finally {
      loading = false;
    }
  }

  async function init() {
    root = document.getElementById("orderRoot");
    if (!root) return;
    try { token = String(new URLSearchParams(location.search).get("t") || "").trim(); } catch (e) { token = ""; }
    // Contact buttons need the settings; they load alongside the order and
    // the page never waits on them for long.
    const contactReady = Promise.race([loadContact(), new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
    const first = load(false);
    await Promise.all([first, contactReady]);
    // If contact details arrived after the first paint, redraw the buttons.
    if (lastView === "order" && current) render(current);
    else if (lastView === "notfound" || lastView === "error") showState(lastView);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  // Test hooks (no effect on the page).
  window.OrderStatusPage = { parseTimeRange, buildIcs, money };
})();
