/* Admin "Customers" tab. There is no customers table: a customer is worked
   out here, in the browser, from the orders. Two orders are the same
   customer when they share a normalized phone number OR a normalized email
   (union-find), so one person with two phones and one email is one row.
   Owner/staff notes, tags and "do not contact" live in public.customer_notes
   (supabase-migrations/90-customers.sql); without that table the list still
   works, read only. Owner guide: docs/admin-customers.md.

   Globals used (admin-core.js / admin-ui.js / admin-orders.js):
     registerAdminTab, registerAdminDirtyCheck, adminNavigate, getSupabaseClient,
     isMissingTableError, escapeHtml, adminToast, adminConfirm, adminEmptyHtml,
     adminSkeletonList, adminIconSvg, whatsAppNumber (optional), orderRef (optional).

   Exposes:
     window.AdminCustomersLib       pure grouping/filter/CSV helpers (unit-tested)
     window.openCustomerForOrder(id) opens the Customers tab on the customer
                                     who placed that order. */
(function () {
  "use strict";

  /* ================= Pure helpers ================= */

  const hasValue = (v) => v != null && String(v).trim() !== "";

  /* Last 10 digits of a phone number ("+1 (647) 555-0123" and "647.555.0123"
     both become "6475550123"). Under 7 digits is not a usable number. */
  function phoneKey(raw) {
    if (!hasValue(raw)) return null;
    const digits = String(raw).replace(/\D/g, "");
    if (digits.length < 7) return null;
    return "phone:" + digits.slice(-10);
  }

  function emailKey(raw) {
    if (!hasValue(raw)) return null;
    const e = String(raw).trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+$/.test(e) ? "email:" + e : null;
  }

  function localIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /* "2026-10-03..." -> "2026-10-03" when it is a real calendar day, else "". */
  function isoDay(text) {
    const m = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(text || "");
    if (!m) return "";
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const date = new Date(y, mo - 1, d);
    return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? `${m[1]}-${m[2]}-${m[3]}` : "";
  }

  function orderEventDay(o) {
    return (hasValue(o.event_on) && isoDay(String(o.event_on))) || isoDay(o.event_date);
  }

  /* total_amount when filled, else the checkout's `total` text ("$120",
     "HK$1,200.50"). Custom-order budgets ("Budget: $200-300", "Budget not
     specified") are not a price, so they are null. Same rules as the
     Overview tab. */
  function orderAmount(o) {
    if (hasValue(o.total_amount) && Number.isFinite(Number(o.total_amount))) return Number(o.total_amount);
    const t = String(o.total || "").trim();
    if (!t || /budget|not specified|tbd|quote/i.test(t)) return null;
    const m = /^\s*([A-Za-z]{0,3}\s?[$€£¥₱₩]?)\s*(\d[\d,]*(?:\.\d{1,2})?)\s*$/.exec(t);
    if (!m) return null;
    return Number(m[2].replace(/,/g, ""));
  }

  function numOrNull(v) {
    return hasValue(v) && Number.isFinite(Number(v)) ? Number(v) : null;
  }

  function cleanTag(raw) {
    return String(raw == null ? "" : raw).replace(/\s+/g, " ").trim().slice(0, 40);
  }

  /* Trimmed, de-duplicated (case-insensitive), at most 20. */
  function normalizeTags(list) {
    const seen = new Set();
    const out = [];
    (Array.isArray(list) ? list : []).forEach((t) => {
      const c = cleanTag(t);
      const k = c.toLowerCase();
      if (c && !seen.has(k)) { seen.add(k); out.push(c); }
    });
    return out.slice(0, 20);
  }

  const orderTs = (o) => {
    const t = Date.parse(o.created_at);
    return Number.isFinite(t) ? t : 0;
  };

  /* Notes for a group. The group's own key is authoritative once it has a
     row. Before that, rows saved under any of its other contact keys are
     merged (that is how notes follow a customer whose key changed because
     two groups were joined). Rows left under other keys after the group's
     key exists are offered back to the owner (g.otherNotes) instead of being
     silently mixed in. */
  function applyNotes(g, notesByKey) {
    const own = notesByKey.get(g.key) || null;
    const others = g.memberKeys.filter((k) => k !== g.key && notesByKey.has(k)).map((k) => notesByKey.get(k));
    let notes = "", tags = [], dnc = false, updatedAt = "", updatedBy = "";
    g.otherNotes = [];
    g.notesMigrate = false;
    if (own) {
      notes = own.notes || ""; tags = normalizeTags(own.tags); dnc = !!own.do_not_contact;
      updatedAt = own.updated_at || ""; updatedBy = own.updated_by || "";
      const have = new Set(tags.map((t) => t.toLowerCase()));
      g.otherNotes = others.filter((r) => {
        const text = String(r.notes || "").trim();
        const newTag = normalizeTags(r.tags).some((t) => !have.has(t.toLowerCase()));
        return (text && !notes.includes(text)) || newTag || (r.do_not_contact && !dnc);
      });
    } else if (others.length) {
      const parts = [];
      others.forEach((r) => {
        const text = String(r.notes || "").trim();
        if (text && !parts.some((p) => p.includes(text))) {
          for (let i = parts.length - 1; i >= 0; i--) if (text.includes(parts[i])) parts.splice(i, 1);
          parts.push(text);
        }
      });
      notes = parts.join("\n\n");
      tags = normalizeTags([].concat(...others.map((r) => r.tags || [])));
      dnc = others.some((r) => r.do_not_contact);
      g.notesMigrate = true;
      others.forEach((r) => { if (String(r.updated_at || "") > updatedAt) { updatedAt = r.updated_at; updatedBy = r.updated_by || ""; } });
    }
    g.notes = notes; g.tags = tags; g.dnc = dnc; g.notesUpdatedAt = updatedAt; g.notesUpdatedBy = updatedBy;
    g._search = null;
  }

  /* True when the first names clearly differ ("Ann" and "Annie" are the same
     person, "Ed" and "Fay" are not). */
  function differentPeople(firstNames) {
    const names = [...firstNames];
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = names[i], b = names[j];
        const short = a.length <= b.length ? a : b, long = short === a ? b : a;
        if (!(short.length >= 3 && long.startsWith(short))) return true;
      }
    }
    return false;
  }

  /* Orders -> customers. `orders` need: id, name, phone, email, status,
     created_at, event_on/event_date, total_amount/total, amount_paid,
     payment_status (any may be missing). */
  function buildCustomers(orders, noteRows, opts) {
    const todayIso = (opts && opts.todayIso) || localIso(new Date());
    const list = Array.isArray(orders) ? orders : [];
    const n = list.length;
    const notesByKey = noteRows instanceof Map ? noteRows : new Map((noteRows || []).map((r) => [r.customer_key, r]));

    // Oldest first, so "first" things in a group are its oldest orders.
    const order = list.map((_, i) => i).sort((a, b) => (orderTs(list[a]) - orderTs(list[b])) || (String(list[a].id) < String(list[b].id) ? -1 : 1));
    const pk = new Array(n), ek = new Array(n);
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
    const firstByKey = new Map();
    order.forEach((i) => {
      pk[i] = phoneKey(list[i].phone);
      ek[i] = emailKey(list[i].email);
      [pk[i], ek[i]].forEach((k) => {
        if (!k) return;
        if (firstByKey.has(k)) union(i, firstByKey.get(k));
        else firstByKey.set(k, i);
      });
    });

    const byRoot = new Map();
    order.forEach((i) => {
      const r = find(i);
      let g = byRoot.get(r);
      if (!g) { g = { idx: [] }; byRoot.set(r, g); }
      g.idx.push(i);
    });

    const customers = [];
    byRoot.forEach((raw) => {
      const idx = raw.idx; // oldest first
      const phones = new Map(), emails = new Map();
      const keys = new Set();
      let canonicalPhone = null, canonicalEmail = null;
      let name = "", spent = 0, priced = 0, unpriced = 0, balance = 0, orderCount = 0, cancelled = 0;
      let firstIso = "", lastIso = "", lastAny = "", lastTs = 0, nextEvent = "";
      let phoneOnly = false, emailOnly = false, latestPhone = null, latestEmail = null;
      const firstNames = new Set();
      const os = [];
      idx.forEach((i) => {
        const o = list[i];
        os.push(o);
        if (pk[i]) {
          keys.add(pk[i]);
          if (!canonicalPhone) canonicalPhone = pk[i];
          latestPhone = pk[i];
          const p = phones.get(pk[i]) || { key: pk[i], raw: "", count: 0 };
          p.raw = String(o.phone).trim() || p.raw; p.count++; phones.set(pk[i], p);
        }
        if (ek[i]) {
          keys.add(ek[i]);
          if (!canonicalEmail) canonicalEmail = ek[i];
          latestEmail = ek[i];
          const e = emails.get(ek[i]) || { key: ek[i], raw: "", count: 0 };
          e.raw = String(o.email).trim() || e.raw; e.count++; emails.set(ek[i], e);
        }
        if (pk[i] && !ek[i]) phoneOnly = true;
        if (ek[i] && !pk[i]) emailOnly = true;
        if (hasValue(o.name)) {
          name = String(o.name).trim();
          firstNames.add(name.toLowerCase().split(/\s+/)[0]);
        }
        const ts = orderTs(o);
        const status = o.status || "new";
        const created = typeof o.created_at === "string" ? o.created_at.slice(0, 10) : "";
        if (ts > lastTs) lastTs = ts;
        if (created && created > lastAny) lastAny = created;
        if (status === "cancelled") { cancelled++; return; }
        orderCount++;
        if (created) { if (!firstIso) firstIso = created; if (created > lastIso) lastIso = created; }
        const amt = orderAmount(o);
        if (o.payment_status !== "refunded") {
          if (amt === null) unpriced++; else { spent += amt; priced++; }
        }
        const total = numOrNull(o.total_amount);
        if (total !== null && o.payment_status !== "paid" && o.payment_status !== "refunded") {
          balance += Math.max(0, Math.round((total - (numOrNull(o.amount_paid) || 0)) * 100) / 100);
        }
        const ev = orderEventDay(o);
        if (ev && ev >= todayIso && status !== "fulfilled" && (!nextEvent || ev < nextEvent)) nextEvent = ev;
      });
      if (!orderCount && os.length) {
        // Cancelled only: still show when they last got in touch.
        const first = os[0], last = os[os.length - 1];
        firstIso = typeof first.created_at === "string" ? first.created_at.slice(0, 10) : "";
        lastIso = typeof last.created_at === "string" ? last.created_at.slice(0, 10) : "";
      }
      const orderKey = os.length === 1 && !phones.size && !emails.size ? "order:" + os[0].id : null;
      if (orderKey) keys.add(orderKey);
      const key = canonicalPhone || canonicalEmail || orderKey || "order:" + os[0].id;
      const sortedBy = (m) => [...m.values()].sort((a, b) => b.count - a.count);
      const g = {
        key,
        memberKeys: [...keys],
        name,
        orders: os,
        phones: sortedBy(phones),
        emails: sortedBy(emails),
        hasContact: phones.size + emails.size > 0,
        orderCount,
        cancelledCount: cancelled,
        spent: Math.round(spent * 100) / 100,
        pricedCount: priced,
        unpricedCount: unpriced,
        balanceDue: Math.round(balance * 100) / 100,
        firstIso, lastIso,
        lastTs,
        nextEvent,
        merged: phones.size > 1 || emails.size > 1 || (phoneOnly && emailOnly),
        sharedContact: differentPeople(firstNames),
        notes: "", tags: [], dnc: false, otherNotes: [], notesMigrate: false, _search: null
      };
      // Most recently used contact details are the headline ones.
      g.primaryPhone = latestPhone ? phones.get(latestPhone) : null;
      g.primaryEmail = latestEmail ? emails.get(latestEmail) : null;
      applyNotes(g, notesByKey);
      customers.push(g);
    });
    return customers;
  }

  function searchText(g) {
    if (g._search == null) {
      g._search = [g.name, ...g.phones.map((p) => p.raw), ...g.emails.map((e) => e.raw), ...g.tags].join(" \n").toLowerCase();
      g._digits = g.phones.map((p) => p.key.slice(6)).join(" ");
    }
    return g._search;
  }

  const FILTERS = {
    repeat: (g) => g.orderCount >= 2,
    upcoming: (g) => !!g.nextEvent,
    balance: (g) => g.balanceDue > 0,
    tagged: (g) => g.tags.length > 0,
    dnc: (g) => g.dnc
  };

  function filterCustomers(list, query, filters) {
    const q = String(query || "").trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    const active = [...(filters || [])].filter((f) => FILTERS[f]);
    return list.filter((g) => {
      if (active.some((f) => !FILTERS[f](g))) return false;
      if (!q) return true;
      if (searchText(g).includes(q)) return true;
      return qDigits.length >= 3 && g._digits.includes(qDigits);
    });
  }

  function sortCustomers(list, sort) {
    const byRecent = (a, b) => (b.lastTs - a.lastTs) || a.key.localeCompare(b.key);
    const arr = list.slice();
    if (sort === "spent") arr.sort((a, b) => (b.spent - a.spent) || byRecent(a, b));
    else if (sort === "orders") arr.sort((a, b) => (b.orderCount - a.orderCount) || byRecent(a, b));
    else if (sort === "event") arr.sort((a, b) => {
      if (a.nextEvent && b.nextEvent) return a.nextEvent < b.nextEvent ? -1 : a.nextEvent > b.nextEvent ? 1 : byRecent(a, b);
      if (a.nextEvent) return -1;
      if (b.nextEvent) return 1;
      return byRecent(a, b);
    });
    else if (sort === "name") arr.sort((a, b) => (a.name || "~").toLowerCase().localeCompare((b.name || "~").toLowerCase()));
    else arr.sort(byRecent);
    return arr;
  }

  /* CSV field escaping (RFC 4180) plus a leading quote on anything a
     spreadsheet would run as a formula. Phone numbers and plain numbers
     pass through. */
  function csvEscapeField(value) {
    let str = value === null || value === undefined ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(str) && !/^[+\-\d\s().]+$/.test(str)) str = "'" + str;
    if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  }

  function customersToCsv(list) {
    const header = ["Name", "Phones", "Emails", "Orders", "Cancelled orders", "Spent", "First order", "Last order", "Next event", "Balance due", "Do not contact", "Tags", "Notes"];
    const lines = [header.map(csvEscapeField).join(",")];
    list.forEach((g) => {
      lines.push([
        g.name || "",
        g.phones.map((p) => p.raw).join("; "),
        g.emails.map((e) => e.raw).join("; "),
        g.orderCount,
        g.cancelledCount,
        g.spent.toFixed(2),
        g.firstIso,
        g.lastIso,
        g.nextEvent,
        g.balanceDue.toFixed(2),
        g.dnc ? "Yes" : "No",
        g.tags.join("; "),
        g.notes
      ].map(csvEscapeField).join(","));
    });
    return "﻿" + lines.join("\r\n");
  }

  const lib = { phoneKey, emailKey, orderAmount, orderEventDay, normalizeTags, cleanTag, buildCustomers, applyNotes, filterCustomers, sortCustomers, csvEscapeField, customersToCsv, localIso, FILTERS };
  if (typeof window !== "undefined") window.AdminCustomersLib = lib;
  if (typeof module !== "undefined" && module.exports) module.exports = lib;

  if (typeof document === "undefined" || typeof registerAdminTab !== "function") return;

  /* ================= UI ================= */

  const MIGRATION = "supabase-migrations/90-customers.sql";
  const PAGE = 50;
  const SUGGESTED_TAGS = ["VIP", "Repeat client", "Wedding", "Allergic to latex"];
  const ORDER_COLUMNS = ["id", "kind", "name", "phone", "email", "address", "status", "created_at", "event_on", "event_date", "total_amount", "total", "amount_paid", "payment_status", "notes"];
  const REQUIRED_COLUMNS = ["id", "name", "phone", "email", "created_at"];

  if (typeof ADMIN_ICONS === "object" && !ADMIN_ICONS.users) {
    ADMIN_ICONS.users = '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14c2.5 0 4.5 2 4.5 4.5"/>';
  }

  const state = {
    ready: false, loaded: false, loading: false, loadError: null,
    orders: [], customers: [], byKey: new Map(),
    notesRows: new Map(), notesState: "unknown", notesError: "",
    query: "", sort: "recent", filters: new Set(), shown: PAGE, view: []
  };
  let panel = null;
  let loadSeq = 0;
  let pendingParams = null;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => escapeHtml(s);
  const isStaff = () => document.body.classList.contains("role-staff");

  function currency() {
    if (state._currency) return state._currency;
    for (const o of state.orders) {
      const m = /^\s*([A-Za-z]{0,3}\s?[$€£¥₱₩])\s*\d/.exec(String(o.total || ""));
      if (m) { state._currency = m[1].replace(/\s/g, ""); return state._currency; }
    }
    return typeof ORDERS_CURRENCY === "string" ? ORDERS_CURRENCY : "$";
  }

  function money(n) {
    const v = Number(n) || 0;
    const opts = Number.isInteger(v) || Math.abs(v) >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    return currency() + v.toLocaleString("en-US", opts);
  }

  function dayLabel(iso, withYear) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    if (!m) return "";
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const thisYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString("en-US", withYear || !thisYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
  }

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
  const displayName = (g) => g.name || "Unnamed customer";

  /* ----- Data ----- */

  function missingColumn(error) {
    const msg = (error && error.message) || "";
    let m = /column "?(?:[a-z_]+\.)?([a-z_]+)"? does not exist/i.exec(msg);
    if (!m) m = /could not find the '([a-z_]+)' column/i.exec(msg);
    return m ? m[1] : null;
  }

  async function fetchOrders(client) {
    let cols = ORDER_COLUMNS.slice();
    for (let attempt = 0; attempt < ORDER_COLUMNS.length; attempt++) {
      const all = [];
      let failed = null;
      for (let from = 0; from < 100000; from += 1000) {
        const { data, error } = await client.from("orders").select(cols.join(",")).order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, from + 999);
        if (error) { failed = error; break; }
        all.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      if (!failed) return all;
      const col = missingColumn(failed);
      if (col && cols.includes(col) && !REQUIRED_COLUMNS.includes(col)) { cols = cols.filter((c) => c !== col); continue; }
      throw failed;
    }
    throw new Error("Couldn't read the orders table.");
  }

  async function fetchNotes(client) {
    const rows = [];
    for (let from = 0; from < 100000; from += 1000) {
      const { data, error } = await client.from("customer_notes").select("customer_key,notes,tags,do_not_contact,updated_at,updated_by").order("customer_key").range(from, from + 999);
      if (error) return { error };
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return { rows };
  }

  function rebuild() {
    state.customers = buildCustomers(state.orders, state.notesRows, { todayIso: localIso(new Date()) });
    state.byKey = new Map(state.customers.map((g) => [g.key, g]));
  }

  async function load(opts) {
    const silent = opts && opts.silent;
    const seq = ++loadSeq;
    state.loading = true;
    state.loadError = null;
    if (!silent || !state.loaded) renderList();
    try {
      const client = getSupabaseClient();
      const [orders, notes] = await Promise.all([fetchOrders(client), fetchNotes(client)]);
      if (seq !== loadSeq) return;
      state.orders = orders;
      state._currency = null;
      if (notes.error) {
        state.notesRows = new Map();
        if (isMissingTableError(notes.error, "customer_notes")) { state.notesState = "missing"; state.notesError = ""; }
        else { state.notesState = "error"; state.notesError = notes.error.message || String(notes.error); }
      } else {
        state.notesRows = new Map(notes.rows.map((r) => [r.customer_key, r]));
        state.notesState = "ok"; state.notesError = "";
      }
      rebuild();
      if (edit) { const ng = state.byKey.get(edit.key); if (ng) edit.group = ng; }
      state.loaded = true;
    } catch (err) {
      if (seq !== loadSeq) return;
      state.loadError = (err && err.message) || String(err);
    }
    state.loading = false;
    renderNotice();
    renderList();
    if (pendingParams) { const p = pendingParams; pendingParams = null; openFromParams(p); }
  }

  /* ----- Tab shell ----- */

  function buildShell() {
    panel = $("customersPanel");
    panel.innerHTML = `
      <div class="orders-head cust-head">
        <h2 class="a-page-title">Customers</h2>
        <div class="orders-head-tools">
          <button type="button" class="btn btn-outline btn-sm" id="custRefreshBtn">Refresh</button>
          <button type="button" class="btn btn-outline btn-sm" id="customersExportBtn">Export CSV</button>
        </div>
      </div>
      <p class="panel-subtitle">Everyone who has placed an order, joined by phone number or email. Open a customer to see their orders and keep private notes.</p>
      <div id="custNotice"></div>
      <div class="cust-controls">
        <div class="search-field cust-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35" stroke-linecap="round"/></svg>
          <input type="search" id="custSearch" placeholder="Search name, phone, email, tag" aria-label="Search customers" autocomplete="off"/>
        </div>
        <select id="custSort" class="filter-select" aria-label="Sort customers">
          <option value="recent">Most recent order</option>
          <option value="spent">Most spent</option>
          <option value="orders">Most orders</option>
          <option value="event">Next event soonest</option>
          <option value="name">Name A to Z</option>
        </select>
      </div>
      <div class="cust-filters" id="custFilters" role="group" aria-label="Filter customers">
        <button type="button" class="cust-chip" data-filter="repeat" aria-pressed="false">Repeat customers</button>
        <button type="button" class="cust-chip" data-filter="upcoming" aria-pressed="false">Upcoming event</button>
        <button type="button" class="cust-chip" data-filter="balance" aria-pressed="false">Has balance due</button>
        <button type="button" class="cust-chip" data-filter="tagged" aria-pressed="false">Tagged</button>
        <button type="button" class="cust-chip" data-filter="dnc" aria-pressed="false">Do not contact</button>
      </div>
      <p class="cust-count" id="custCount" role="status" aria-live="polite"></p>
      <div id="custList"></div>`;

    $("custRefreshBtn").addEventListener("click", () => load());
    $("customersExportBtn").addEventListener("click", exportCsv);
    let t = null;
    $("custSearch").addEventListener("input", (e) => {
      clearTimeout(t);
      t = setTimeout(() => { state.query = e.target.value; state.shown = PAGE; renderList(); }, 120);
    });
    $("custSort").addEventListener("change", (e) => { state.sort = e.target.value; state.shown = PAGE; renderList(); });
    $("custFilters").addEventListener("click", (e) => {
      const b = e.target.closest("[data-filter]");
      if (!b) return;
      const f = b.dataset.filter;
      if (state.filters.has(f)) state.filters.delete(f); else state.filters.add(f);
      state.shown = PAGE;
      renderList();
    });
    $("custList").addEventListener("click", (e) => {
      if (e.target.closest("[data-cust-retry]")) { load(); return; }
      if (e.target.closest("[data-cust-clear]")) { clearFilters(); return; }
      if (e.target.closest("[data-cust-more]")) { state.shown += PAGE; renderList(); return; }
      if (e.target.closest("a")) return;
      const row = e.target.closest("[data-cust-key]");
      if (row) openDrawer(row.dataset.custKey, row.querySelector(".cust-row-main"));
    });
    state.ready = true;
  }

  function clearFilters() {
    state.query = ""; state.filters.clear(); state.shown = PAGE;
    const s = $("custSearch"); if (s) s.value = "";
    renderList();
  }

  function renderNotice() {
    const el = $("custNotice");
    if (!el) return;
    if (state.notesState === "missing") {
      el.innerHTML = `<div class="cust-notice" role="status"><strong>Notes and tags are not set up yet.</strong> Run <code>${MIGRATION}</code> in the Supabase SQL editor (steps in <code>docs/DATABASE.md</code>), then reload this tab. The customer list works without it, read only.</div>`;
    } else if (state.notesState === "error") {
      el.innerHTML = `<div class="cust-notice" role="status"><strong>Couldn't load notes.</strong> ${esc(state.notesError)} The customer list is shown read only.</div>`;
    } else el.innerHTML = "";
  }

  /* ----- List ----- */

  function rowHtml(g) {
    const badges = [];
    badges.push(g.orderCount
      ? `<span class="a-badge ${g.orderCount >= 2 ? "a-badge--accent" : "a-badge--neutral"}">${esc(plural(g.orderCount, "order"))}</span>`
      : `<span class="a-badge a-badge--neutral">Cancelled only</span>`);
    if (g.nextEvent) badges.push(`<span class="a-badge a-badge--status-scheduled">Event ${esc(dayLabel(g.nextEvent))}</span>`);
    if (g.balanceDue > 0) badges.push(`<span class="a-badge a-badge--status-balance">Due ${esc(money(g.balanceDue))}</span>`);
    if (g.dnc) badges.push(`<span class="a-badge a-badge--danger">Do not contact</span>`);
    if (g.sharedContact) badges.push(`<span class="a-badge a-badge--warning" title="Orders with different first names share a phone or email">Shared contact</span>`);
    const sub = [];
    if (g.lastIso) sub.push(`Last order ${dayLabel(g.lastIso)}`);
    if (g.cancelledCount && g.orderCount) sub.push(`${g.cancelledCount} cancelled`);
    const tags = g.tags.length ? `<span class="cust-tags">${g.tags.map((t) => `<span class="cust-tag">${esc(t)}</span>`).join("")}</span>` : "";
    const phone = g.primaryPhone || g.phones[0];
    const email = g.primaryEmail || g.emails[0];
    const contact = [];
    if (phone) contact.push(`<a class="cust-link" href="tel:${esc(phone.raw.replace(/[^\d+]/g, ""))}">${esc(phone.raw)}</a>`);
    if (email) contact.push(g.dnc ? `<span class="cust-link-off">${esc(email.raw)}</span>` : `<a class="cust-link" href="mailto:${esc(email.raw)}">${esc(email.raw)}</a>`);
    if (!contact.length) contact.push(`<span class="cust-link-off">No contact details</span>`);
    const more = g.phones.length + g.emails.length - contact.length;
    return `<li class="cust-row" data-cust-key="${esc(g.key)}">
      <button type="button" class="cust-row-main" aria-label="Open ${esc(displayName(g))}">
        <span class="cust-name${g.name ? "" : " is-muted"}">${esc(displayName(g))}</span>
        <span class="cust-sub">${esc(sub.join(" · "))}</span>
        ${tags}
      </button>
      <div class="cust-contact">${contact.join("")}${more > 0 ? `<span class="cust-more">+${more} more</span>` : ""}</div>
      <div class="cust-figures">
        <span class="cust-spent"${g.unpricedCount && !g.pricedCount ? ' title="No priced orders yet"' : ""}>${g.pricedCount ? esc(money(g.spent)) : "No total"}</span>
        <span class="cust-badges">${badges.join("")}</span>
      </div>
    </li>`;
  }

  function renderList() {
    if (!state.ready) return;
    const list = $("custList");
    const count = $("custCount");
    document.querySelectorAll("#custFilters [data-filter]").forEach((b) => b.setAttribute("aria-pressed", state.filters.has(b.dataset.filter) ? "true" : "false"));
    $("customersExportBtn").disabled = !state.loaded || !state.customers.length;
    if (!state.loaded) {
      count.textContent = "";
      list.innerHTML = state.loadError
        ? `<div class="a-panel-error" role="alert"><p class="a-panel-error-title">Couldn't load customers</p><p class="a-panel-error-text">${esc(state.loadError)}</p><button type="button" class="btn btn-outline btn-sm" data-cust-retry>Try again</button></div>`
        : (window.adminSkeletonList ? adminSkeletonList(6) : "");
      return;
    }
    const t0 = performance.now();
    const view = sortCustomers(filterCustomers(state.customers, state.query, state.filters), state.sort);
    state.view = view;
    const filtered = state.query.trim() || state.filters.size;
    count.textContent = state.customers.length
      ? (filtered ? `${plural(view.length, "customer")} match (of ${state.customers.length})` : plural(state.customers.length, "customer")) + (state.loading ? ". Refreshing..." : "")
      : "";
    if (!state.customers.length) {
      list.innerHTML = adminEmptyHtml("No customers yet", "Customers appear here as soon as someone places an order.");
      return;
    }
    if (!view.length) {
      list.innerHTML = adminEmptyHtml("No customers match", "Try a different search, or clear the filters.") + `<div class="cust-empty-actions"><button type="button" class="btn btn-outline btn-sm" data-cust-clear>Clear search and filters</button></div>`;
      return;
    }
    const shown = view.slice(0, state.shown);
    list.innerHTML = `<ul class="cust-list">${shown.map(rowHtml).join("")}</ul>` +
      (view.length > shown.length ? `<div class="cust-more-wrap"><button type="button" class="btn btn-outline btn-sm" data-cust-more>Show ${Math.min(PAGE, view.length - shown.length)} more (${view.length - shown.length} left)</button></div>` : "");
    window.__custRenderMs = performance.now() - t0;
  }

  /* ----- CSV ----- */

  function exportCsv() {
    if (isStaff()) return;
    const rows = sortCustomers(filterCustomers(state.customers, state.query, state.filters), state.sort);
    if (!rows.length) { adminToast("No customers to export.", { kind: "info" }); return; }
    const blob = new Blob([customersToCsv(rows)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `customers-${localIso(new Date())}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    adminToast(`Exported ${plural(rows.length, "customer")}.`, { kind: "success" });
  }

  /* ----- Drawer ----- */

  let drawer = null;       // the wrapper element
  let opener = null;
  let edit = null;         // the open customer's editable state
  let extrasSeq = 0;

  function ensureDrawer() {
    if (drawer) return drawer;
    drawer = document.createElement("div");
    drawer.id = "customerDrawer";
    drawer.className = "cust-drawer-wrap";
    drawer.hidden = true;
    drawer.innerHTML = `
      <div class="cust-drawer-scrim" data-cd-close></div>
      <aside class="cust-drawer" role="dialog" aria-modal="true" aria-labelledby="cdTitle" tabindex="-1">
        <div class="cust-drawer-head" id="cdHead"></div>
        <div class="cust-drawer-body" id="cdBody"></div>
        <div class="cust-drawer-foot"><button type="button" class="btn btn-outline btn-sm" data-cd-close>Close</button></div>
      </aside>`;
    document.body.appendChild(drawer);
    drawer.addEventListener("click", onDrawerClick);
    drawer.addEventListener("input", onDrawerInput);
    drawer.addEventListener("focusout", (e) => { if (e.target && e.target.id === "cdNotes") flushSave(); });
    drawer.addEventListener("change", onDrawerChange);
    drawer.addEventListener("keydown", onDrawerKey);
    document.addEventListener("keydown", (e) => {
      if (drawer.hidden) return;
      if (document.querySelector(".aui-backdrop")) return;
      if (e.key === "Escape") { e.preventDefault(); closeDrawer(); return; }
      if (e.key === "Tab") {
        const items = [...drawer.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length > 0);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (!drawer.contains(document.activeElement) || document.activeElement === drawer.querySelector(".cust-drawer")) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    return drawer;
  }

  function notesEditable() { return state.notesState === "ok"; }

  function waLink(phoneRaw, name) {
    const num = typeof whatsAppNumber === "function" ? whatsAppNumber(phoneRaw) : (() => {
      const d = String(phoneRaw || "").replace(/\D/g, "");
      return d.length < 10 ? "" : d.length === 10 ? "1" + d : d;
    })();
    if (!num) return "";
    const first = String(name || "").trim().split(/\s+/)[0];
    return `https://wa.me/${num}?text=${encodeURIComponent(`Hi ${first || "there"}! `)}`;
  }

  function headHtml(g) {
    const pills = [];
    if (g.dnc) pills.push(`<span class="a-badge a-badge--danger">Do not contact</span>`);
    if (g.orderCount >= 2) pills.push(`<span class="a-badge a-badge--accent">Repeat customer</span>`);
    if (g.balanceDue > 0) pills.push(`<span class="a-badge a-badge--status-balance">Due ${esc(money(g.balanceDue))}</span>`);
    if (g.nextEvent) pills.push(`<span class="a-badge a-badge--status-scheduled">Event ${esc(dayLabel(g.nextEvent, true))}</span>`);
    if (g.sharedContact) pills.push(`<span class="a-badge a-badge--warning">Shared contact</span>`);
    return `<div class="cust-drawer-title-wrap">
        <h2 id="cdTitle">${esc(displayName(g))}</h2>
        <div class="cust-drawer-sub">${g.firstIso ? `<span>Customer since ${esc(dayLabel(g.firstIso, true))}</span>` : ""}<span>${esc(plural(g.orderCount, "order"))}${g.cancelledCount ? `, ${g.cancelledCount} cancelled` : ""}</span></div>
        ${pills.length ? `<div class="cust-drawer-pills">${pills.join("")}</div>` : ""}
      </div>
      <button type="button" class="icon-btn cust-drawer-close" data-cd-close aria-label="Close customer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
  }

  function contactHtml(g) {
    const off = (label) => `<span class="btn btn-outline btn-sm cust-btn-off" aria-disabled="true">${label}</span>`;
    const rows = [];
    g.phones.forEach((p) => {
      const wa = g.dnc ? "" : waLink(p.raw, g.name);
      rows.push(`<div class="cust-contact-row">
        <div class="cust-contact-val"><span class="cust-contact-main">${esc(p.raw)}</span><span class="cust-contact-meta">${esc(plural(p.count, "order"))}</span></div>
        <div class="cust-contact-actions">
          ${wa ? `<a class="btn btn-outline btn-sm" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : off("WhatsApp")}
          <a class="btn btn-outline btn-sm" href="tel:${esc(p.raw.replace(/[^\d+]/g, ""))}">Call</a>
        </div></div>`);
    });
    g.emails.forEach((e) => {
      rows.push(`<div class="cust-contact-row">
        <div class="cust-contact-val"><span class="cust-contact-main">${esc(e.raw)}</span><span class="cust-contact-meta">${esc(plural(e.count, "order"))}</span></div>
        <div class="cust-contact-actions">${g.dnc ? off("Email") : `<a class="btn btn-outline btn-sm" href="mailto:${esc(e.raw)}">Email</a>`}</div></div>`);
    });
    if (!rows.length) rows.push(`<p class="cust-muted">No phone number or email on file for this customer.</p>`);
    return `<h3>Contact</h3>${g.dnc ? `<p class="cust-dnc-note" role="status">Marked do not contact. WhatsApp and email are switched off here.</p>` : ""}<div class="cust-contact-list">${rows.join("")}</div>`;
  }

  function mergeHtml(g) {
    if (!g.merged) return "";
    const n = g.phones.length + g.emails.length;
    const lines = [];
    g.phones.concat(g.emails).forEach((c) => {
      const refs = g.orders.filter((o) => (c.key.startsWith("phone:") ? phoneKey(o.phone) : emailKey(o.email)) === c.key).slice(-6).map((o) => `#${o.id}`);
      lines.push(`<li><strong>${esc(c.raw)}</strong> on ${esc(plural(c.count, "order"))} (${esc(refs.join(", "))})</li>`);
    });
    return `<p class="cust-merge-line">Merged from ${esc(plural(n, "contact detail"))}. <button type="button" class="cust-why" id="cdWhyBtn" aria-expanded="false" aria-controls="cdWhy">Why?</button></p>
      <div class="cust-why-panel" id="cdWhy" hidden>
        <p>Orders are combined into one customer when they share the exact same phone number (last 10 digits) or the exact same email address. These contact details were linked that way:</p>
        <ul>${lines.join("")}</ul>
        ${g.sharedContact ? `<p>The orders use different first names, so this may be family or friends sharing a phone or email. They cannot be split apart yet, so use the notes to say who is who.</p>` : ""}
      </div>`;
  }

  function statsHtml(g, extras) {
    const avg = g.pricedCount ? g.spent / g.pricedCount : null;
    const tiles = [
      ["Orders", String(g.orderCount) + (g.cancelledCount ? ` (+${g.cancelledCount} cancelled)` : "")],
      ["Total spent", g.pricedCount ? money(g.spent) : "No totals yet"],
      ["Average order", avg === null ? "None" : money(avg)],
      ["First order", g.firstIso ? dayLabel(g.firstIso, true) : "None"],
      ["Last order", g.lastIso ? dayLabel(g.lastIso, true) : "None"],
      ["Balance due", g.balanceDue > 0 ? money(g.balanceDue) : "None"]
    ];
    let fav = "";
    if (extras && extras.kinds) {
      fav = `<div class="cust-fav"><span class="cust-stat-label">Usually orders</span><span>${esc(extras.kinds)}${extras.items ? `. Most ordered: ${esc(extras.items)}.` : ""}</span></div>`;
    }
    return `<h3>Lifetime</h3><dl class="cust-stats">${tiles.map(([k, v]) => `<div class="cust-stat"><dt class="cust-stat-label">${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${g.unpricedCount ? `<p class="cust-muted">${esc(plural(g.unpricedCount, "order"))} without a price ${g.unpricedCount === 1 ? "is" : "are"} not counted in the spend figures.</p>` : ""}${fav}`;
  }

  function historyHtml(g, extras) {
    const orders = g.orders.slice().reverse();
    const refOf = (o) => {
      const x = extras && extras.byId && extras.byId.get(String(o.id));
      return x && typeof orderRef === "function" ? orderRef(x) : "";
    };
    const rows = orders.map((o) => {
      const status = o.status || "new";
      const amt = orderAmount(o);
      const ev = orderEventDay(o);
      const what = [o.kind === "custom" ? "Custom order" : "Checkout", ev ? `Event ${dayLabel(ev, true)}` : ""].filter(Boolean).join(" · ");
      const label = String(o.total || "").trim();
      return `<li><button type="button" class="cust-hist-row" data-cd-order="${esc(String(o.id))}">
        <span class="cust-hist-main"><span class="cust-hist-date">${esc(dayLabel(typeof o.created_at === "string" ? o.created_at.slice(0, 10) : "", true) || "Order")}${refOf(o) ? ` <span class="cust-hist-ref">${esc(refOf(o))}</span>` : ""}</span><span class="cust-hist-what">${esc(what)}</span></span>
        <span class="cust-hist-side"><span class="a-badge a-badge--status-${esc(status)}">${esc(status.charAt(0).toUpperCase() + status.slice(1))}</span><span class="cust-hist-total">${amt !== null ? esc(money(amt)) : (label ? esc(label) : "No total")}</span></span>
      </button></li>`;
    });
    return `<h3>Order history</h3><ul class="cust-hist">${rows.join("")}</ul>`;
  }

  function notesHtml(g) {
    const ok = notesEditable();
    const dis = ok ? "" : " disabled";
    const notice = state.notesState === "missing"
      ? `<p class="cust-notice cust-notice--inline" role="status">Notes need a one-time database update: run <code>${MIGRATION}</code> in the Supabase SQL editor. Until then they are read only.</p>`
      : state.notesState === "error" ? `<p class="cust-notice cust-notice--inline" role="status">Notes couldn't be loaded, so they are read only. ${esc(state.notesError)}</p>` : "";
    const other = g.otherNotes.length ? `<div class="cust-notice cust-notice--inline" role="status" id="cdOther"><p>Older notes were also saved under ${esc(plural(g.otherNotes.length, "linked contact detail"))}${g.otherNotes.some((r) => r.do_not_contact) ? ", including a do-not-contact mark" : ""}.</p><button type="button" class="btn btn-outline btn-sm" data-cd-pull${dis}>Add them to these notes</button></div>` : "";
    return `<h3>Private notes and tags</h3>${notice}${other}
      <label class="cust-label" for="cdNotes">Notes (only you and your team see these)</label>
      <textarea id="cdNotes" class="cust-notes" rows="5" maxlength="20000" placeholder="Likes pastel colours, building has a service lift, ..."${dis}>${esc(g.notes)}</textarea>
      <div class="cust-label">Tags</div>
      <div class="cust-tag-edit" id="cdTags"></div>
      <div class="cust-tag-add">
        <input type="text" id="cdTagInput" maxlength="40" list="cdTagList" placeholder="Add a tag and press Enter" aria-label="Add a tag" autocomplete="off"${dis}/>
        <button type="button" class="btn btn-outline btn-sm" id="cdTagAddBtn"${dis}>Add</button>
        <datalist id="cdTagList"></datalist>
      </div>
      <div class="cust-tag-suggest" id="cdTagSuggest" aria-label="Suggested tags"></div>
      <label class="cust-dnc"><input type="checkbox" id="cdDnc"${g.dnc ? " checked" : ""}${dis}/> <span><strong>Do not contact</strong><span class="cust-dnc-help">Turns off the WhatsApp and email buttons here and flags the customer in the list.</span></span></label>
      <p class="form-status cust-save-status" id="cdSaveStatus" role="status" aria-live="polite"></p>`;
  }

  function allTags() {
    const counts = new Map();
    state.customers.forEach((g) => g.tags.forEach((t) => { const k = t.toLowerCase(); const c = counts.get(k) || { t, n: 0 }; c.n++; counts.set(k, c); }));
    return [...counts.values()].sort((a, b) => b.n - a.n).map((c) => c.t);
  }

  function renderTags() {
    if (!edit) return;
    const ok = notesEditable();
    $("cdTags").innerHTML = edit.tags.length
      ? edit.tags.map((t, i) => `<span class="cust-tag cust-tag--edit">${esc(t)}${ok ? `<button type="button" class="cust-tag-x" data-cd-untag="${i}" aria-label="Remove tag ${esc(t)}">&times;</button>` : ""}</span>`).join("")
      : `<span class="cust-muted">No tags yet.</span>`;
    const have = new Set(edit.tags.map((t) => t.toLowerCase()));
    const pool = SUGGESTED_TAGS.concat(allTags()).filter((t, i, a) => a.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i && !have.has(t.toLowerCase()));
    $("cdTagSuggest").innerHTML = ok && pool.length ? `<span class="cust-stat-label">Suggestions</span>` + pool.slice(0, 8).map((t) => `<button type="button" class="cust-chip cust-chip--sm" data-cd-addtag="${esc(t)}">+ ${esc(t)}</button>`).join("") : "";
    $("cdTagList").innerHTML = pool.map((t) => `<option value="${esc(t)}"></option>`).join("");
  }

  function renderDrawerParts(extras) {
    const g = edit.group;
    $("cdHead").innerHTML = headHtml(g);
    $("cdContact").innerHTML = contactHtml(g);
    if (extras !== undefined) { $("cdStats").innerHTML = statsHtml(g, extras); $("cdHistory").innerHTML = historyHtml(g, extras); }
  }

  async function openDrawer(key, from) {
    const g = state.byKey.get(key);
    if (!g) return;
    ensureDrawer();
    if (edit && edit.dirty) { if (!(await closeDrawer())) return; }
    opener = from || document.activeElement;
    edit = { group: g, key: g.key, notes: g.notes, tags: g.tags.slice(), dnc: g.dnc, dirty: false, timer: null, queue: Promise.resolve(), lastToast: 0 };
    drawer.hidden = false;
    document.body.classList.add("customer-drawer-open");
    $("cdBody").innerHTML = `
      <section class="cust-section" id="cdContact"></section>
      <section class="cust-section" id="cdMerge">${mergeHtml(g)}</section>
      <section class="cust-section" id="cdStats"></section>
      <section class="cust-section" id="cdNotesSection">${notesHtml(g)}</section>
      <section class="cust-section" id="cdHistory"></section>`;
    renderDrawerParts(null);
    renderTags();
    drawer.querySelector(".cust-drawer").focus();
    loadDrawerExtras(g);
    refreshNotes(g);
  }

  /* Freshest notes for this customer (another device may have saved), without
     disturbing what is being typed. */
  async function refreshNotes(g) {
    if (!notesEditable()) return;
    const { data, error } = await getSupabaseClient().from("customer_notes").select("customer_key,notes,tags,do_not_contact,updated_at,updated_by").in("customer_key", g.memberKeys);
    if (error || !edit || edit.group !== g || edit.dirty) return;
    const map = new Map(state.notesRows);
    g.memberKeys.forEach((k) => map.delete(k));
    (data || []).forEach((r) => map.set(r.customer_key, r));
    const before = JSON.stringify([g.notes, g.tags, g.dnc]);
    state.notesRows = map;
    applyNotes(g, map);
    if (JSON.stringify([g.notes, g.tags, g.dnc]) === before && !g.otherNotes.length) return;
    edit.notes = g.notes; edit.tags = g.tags.slice(); edit.dnc = g.dnc;
    $("cdNotesSection").innerHTML = notesHtml(g);
    renderTags();
    renderDrawerParts();
  }

  /* Items per order (favourite things) and Ref numbers, fetched on demand. */
  async function loadDrawerExtras(g) {
    const seq = ++extrasSeq;
    const ids = g.orders.map((o) => o.id);
    const client = getSupabaseClient();
    const rows = [];
    let cols = "id,items,summary";
    for (let i = 0; i < ids.length; i += 100) {
      let res = await client.from("orders").select(cols).in("id", ids.slice(i, i + 100));
      if (res.error && cols === "id,items,summary") { cols = "id,summary"; res = await client.from("orders").select(cols).in("id", ids.slice(i, i + 100)); }
      if (res.error) { if (seq === extrasSeq && edit && edit.group === g) renderDrawerParts({ byId: new Map() }); return; }
      rows.push(...(res.data || []));
    }
    if (seq !== extrasSeq || !edit || edit.group !== g) return;
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const kinds = new Map();
    g.orders.forEach((o) => { if ((o.status || "new") !== "cancelled") { const k = o.kind === "custom" ? "custom orders" : "checkout orders"; kinds.set(k, (kinds.get(k) || 0) + 1); } });
    const kindText = [...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(", ");
    const itemCount = new Map();
    rows.forEach((r) => {
      const o = g.orders.find((x) => String(x.id) === String(r.id));
      if (!o || (o.status || "new") === "cancelled" || !Array.isArray(r.items)) return;
      r.items.forEach((it) => { if (it && it.name) itemCount.set(it.name, (itemCount.get(it.name) || 0) + (Number(it.qty) || 1)); });
    });
    const items = [...itemCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n).join(", ");
    renderDrawerParts({ kinds: kindText, items, byId });
  }

  /* ----- Saving notes ----- */

  function setSaveStatus(text, kind) {
    const el = $("cdSaveStatus");
    if (!el) return;
    el.textContent = text || "";
    el.className = `form-status cust-save-status${kind ? " " + kind : ""}`;
  }

  function markDirty() {
    if (!edit) return;
    edit.dirty = true;
    setSaveStatus("Unsaved changes", "");
    clearTimeout(edit.timer);
    edit.timer = setTimeout(flushSave, 900);
  }

  function flushSave() {
    if (!edit) return Promise.resolve(true);
    clearTimeout(edit.timer);
    const e = edit;
    e.queue = e.queue.then(() => doSave(e));
    return e.queue;
  }

  async function doSave(e) {
    if (!e.dirty) return true;
    const g = e.group;
    const payload = { customer_key: g.key, notes: e.notes, tags: normalizeTags(e.tags), do_not_contact: !!e.dnc };
    e.dirty = false;
    if (edit === e) setSaveStatus("Saving...", "");
    const client = getSupabaseClient();
    const { data, error } = await client.from("customer_notes").upsert(payload, { onConflict: "customer_key" }).select("customer_key,notes,tags,do_not_contact,updated_at,updated_by");
    if (error) {
      e.dirty = true;
      if (isMissingTableError(error, "customer_notes")) {
        state.notesState = "missing";
        renderNotice();
        if (edit === e) { $("cdNotesSection").innerHTML = notesHtml(g); renderTags(); setSaveStatus("Not saved. Run " + MIGRATION + " first.", "error"); }
        adminToast("Notes aren't set up yet. Run " + MIGRATION + " in Supabase first.", { kind: "error" });
        return false;
      }
      if (edit === e) setSaveStatus("Couldn't save: " + (error.message || error), "error");
      if (Date.now() - e.lastToast > 15000) { e.lastToast = Date.now(); adminToast("Couldn't save customer notes: " + (error.message || error), { kind: "error" }); }
      return false;
    }
    const row = (data && data[0]) || { ...payload, updated_at: new Date().toISOString(), updated_by: "" };
    state.notesRows.set(g.key, row);
    // Notes that lived under other contact keys now live under this group's key.
    const stale = g.memberKeys.filter((k) => k !== g.key && state.notesRows.has(k));
    if (stale.length && (g.notesMigrate || (e.pulled && e.pulled.length))) {
      const del = await client.from("customer_notes").delete().in("customer_key", e.pulled && e.pulled.length ? e.pulled : stale);
      if (!del.error) (e.pulled && e.pulled.length ? e.pulled : stale).forEach((k) => state.notesRows.delete(k));
    }
    applyNotes(g, state.notesRows);
    // Keep what the person typed, even though applyNotes just re-read the row.
    if (edit === e) {
      if (!e.dirty) {
        const when = row.updated_at ? new Date(row.updated_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
        setSaveStatus(when ? `Saved at ${when}` : "Saved", "success");
      }
      renderDrawerParts();
    }
    renderList();
    return true;
  }

  function onDrawerInput(e) {
    if (!edit) return;
    if (e.target.id === "cdNotes") { edit.notes = e.target.value; markDirty(); }
  }

  function addTag(raw) {
    if (!edit || !notesEditable()) return;
    const parts = String(raw).split(",").map(cleanTag).filter(Boolean);
    if (!parts.length) return;
    const next = normalizeTags(edit.tags.concat(parts));
    if (next.length === edit.tags.length) return;
    edit.tags = next;
    renderTags();
    markDirty();
    flushSave();
  }

  function onDrawerChange(e) {
    if (!edit) return;
    if (e.target.id === "cdDnc") {
      edit.dnc = e.target.checked;
      edit.group.dnc = edit.dnc; // buttons switch immediately
      renderDrawerParts();
      markDirty();
      flushSave();
    }
  }

  function onDrawerKey(e) {
    if (e.target.id === "cdTagInput" && (e.key === "Enter" || e.key === ",")) {
      e.preventDefault();
      addTag(e.target.value);
      e.target.value = "";
    }
  }

  function onDrawerClick(e) {
    if (e.target.closest("[data-cd-close]")) { closeDrawer(); return; }
    const why = e.target.closest("#cdWhyBtn");
    if (why) {
      const panelEl = $("cdWhy");
      panelEl.hidden = !panelEl.hidden;
      why.setAttribute("aria-expanded", panelEl.hidden ? "false" : "true");
      return;
    }
    const ord = e.target.closest("[data-cd-order]");
    if (ord) { openOrder(ord.dataset.cdOrder); return; }
    if (!edit) return;
    const un = e.target.closest("[data-cd-untag]");
    if (un) { edit.tags.splice(Number(un.dataset.cdUntag), 1); renderTags(); markDirty(); flushSave(); return; }
    const add = e.target.closest("[data-cd-addtag]");
    if (add) { addTag(add.dataset.cdAddtag); return; }
    if (e.target.closest("#cdTagAddBtn")) { const i = $("cdTagInput"); addTag(i.value); i.value = ""; i.focus(); return; }
    if (e.target.closest("[data-cd-pull]")) { pullOtherNotes(); }
  }

  function pullOtherNotes() {
    const g = edit.group;
    const parts = [edit.notes.trim()].filter(Boolean);
    g.otherNotes.forEach((r) => { const t = String(r.notes || "").trim(); if (t && !edit.notes.includes(t)) parts.push(t); });
    edit.notes = parts.join("\n\n");
    edit.tags = normalizeTags(edit.tags.concat(...g.otherNotes.map((r) => r.tags || [])));
    if (g.otherNotes.some((r) => r.do_not_contact)) { edit.dnc = true; g.dnc = true; }
    edit.pulled = g.otherNotes.map((r) => r.customer_key);
    $("cdNotes").value = edit.notes;
    const box = $("cdOther"); if (box) box.remove();
    $("cdDnc").checked = edit.dnc;
    renderTags();
    renderDrawerParts();
    markDirty();
    flushSave();
  }

  async function closeDrawer(force) {
    if (!drawer || drawer.hidden) return true;
    if (!force && edit && (edit.dirty || edit.timer)) {
      const ok = await flushSave();
      if (!ok && edit && edit.dirty) {
        const discard = await adminConfirm({ title: "Close without saving?", message: "Your changes to this customer could not be saved. Close and discard them?", confirmLabel: "Close and discard", danger: true });
        if (!discard) return false;
      }
    }
    if (edit) clearTimeout(edit.timer);
    drawer.hidden = true;
    document.body.classList.remove("customer-drawer-open");
    edit = null;
    extrasSeq++;
    renderList();
    if (opener && document.contains(opener) && typeof opener.focus === "function") opener.focus();
    opener = null;
    return true;
  }

  async function openOrder(orderId) {
    if (!(await closeDrawer())) return;
    adminNavigate("orders", { orderId: String(orderId) });
  }

  /* ----- Entry points ----- */

  function groupForOrder(orderId) {
    return state.customers.find((g) => g.orders.some((o) => String(o.id) === String(orderId))) || null;
  }

  function openFromParams(p) {
    let g = null;
    if (p.customer) g = state.byKey.get(String(p.customer)) || state.customers.find((c) => c.memberKeys.includes(String(p.customer))) || null;
    if (!g && p.orderId) g = groupForOrder(p.orderId);
    if (g) openDrawer(g.key, null);
    else if (p.orderId || p.customer) adminToast("Couldn't find that customer.", { kind: "info" });
  }

  function onEnter(params) {
    if (!state.ready) buildShell();
    const has = params && (params.orderId || params.customer);
    if (has) {
      if (state.loaded && (params.customer ? state.byKey.has(String(params.customer)) : groupForOrder(params.orderId))) {
        openFromParams(params);
        load({ silent: true });
        return;
      }
      pendingParams = params;
    }
    load({ silent: state.loaded });
  }

  window.openCustomerForOrder = function (orderId) { adminNavigate("customers", { orderId: String(orderId) }); };

  registerAdminTab("customers", { btnId: "tabCustomersBtn", panelId: "customersPanel", label: "Customers", group: "sales", icon: "users", order: 15, onEnter });
  registerAdminDirtyCheck(() => !!(edit && edit.dirty));
})();
