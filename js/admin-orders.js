/* Admin "Orders" screen: one table of orders (what to show, and a search
   box), and one order at a time with its contact details, items, payment,
   status, photos and private notes. Money is recorded by js/admin-payments.js.
   Uses helpers from js/admin-core.js.

   Orders v2 (supabase-migrations/10-orders-v2.sql) adds items, numeric
   totals, event_on, payments, the Quoted status and order_events. Until it
   has been run, ordersSchemaV2 is false and everything falls back to the
   old free-text columns, with a notice above the list. */

const ORDER_STATUSES = ["new", "contacted", "quoted", "fulfilled", "cancelled"];

const ORDER_PAYMENT_STATUSES = ["unpaid", "deposit_paid", "paid", "refunded"];

const ORDER_PAYMENT_LABELS = { unpaid: "Unpaid", deposit_paid: "Deposit paid", paid: "Paid", refunded: "Refunded" };

const ORDERS_PAGE_SIZE = 50;

const ORDERS_MIGRATION_FILE = "supabase-migrations/10-orders-v2.sql";

const ORDERS_CURRENCY = "$";

/* What the "Show" box offers. "open" is everything still waiting on you. */
const ORDER_OPEN_STATUSES = ["new", "contacted", "quoted"];
let ordersShow = "open";
let ordersSearchQuery = "";
let ordersPage = 0;
let ordersTotalMatching = 0;

// The rows of the current page, as last fetched.
let ordersAllCache = [];

// null = not checked yet; then true/false. See detectOrdersSchema().
let ordersSchemaV2 = null;

let ordersHasAdminNotes = null;

// null unknown, then true/false: supabase-migrations/80-payments.sql
// (payment_reference, quote_sent_at). See js/admin-payments.js.
let ordersHasPaymentRef = null;

// Bumped on every list fetch so a slow, older response can't overwrite a
// newer one (fast typing in the search box).
let ordersFetchSeq = 0;

// Unsaved admin-note text per order id, so a re-render doesn't wipe a
// half-typed note.
const orderNoteDrafts = new Map();

// Note text currently being saved per order id — blur and the Save button
// can both fire for one edit, and the second shouldn't send it again.
const orderNoteSavesInFlight = new Map();

// The order open on screen, and whether it has unsaved edits.
let orderDrawerOrder = null;
let orderDrawerOpener = null;
let orderDrawerDirty = false;

function orderKindLabel(kind) {
  return kind === "custom" ? "Custom order" : "Checkout";
}

function orderStatusLabel(status) {
  const s = status || "new";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function orderPaymentLabel(status) {
  return ORDER_PAYMENT_LABELS[status] || ORDER_PAYMENT_LABELS.unpaid;
}

function formatOrderDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function ordersLocalIso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function ordersTodayIso() {
  return ordersLocalIso(new Date());
}

/* "Sat, Oct 18" (plus the year when it isn't this year). */
function friendlyOrderDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return iso || "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const opts = { weekday: "short", month: "short", day: "numeric" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("en-US", opts);
}

/* "14:30" -> "2:30 PM"; anything else ("2-4pm") is shown as typed. */
function formatOrderTime(text) {
  const t = String(text || "").trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  if (h > 23) return t;
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

function orderAmountNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return isFinite(n) ? n : null;
}

function formatOrderMoney(value) {
  const n = orderAmountNumber(value);
  if (n === null) return "";
  const cents = Math.round(n * 100) % 100 !== 0;
  return ORDERS_CURRENCY + n.toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
}

// Shown when a write touches something the live database doesn't have yet.
const ORDERS_SQL_HINT = "run it in the Supabase SQL Editor";

const ORDERS_V2_HINT = `needs ${ORDERS_MIGRATION_FILE}, ${ORDERS_SQL_HINT}`;

/* True when a Supabase error means a column doesn't exist yet — PostgREST
   PGRST204 ("Could not find the 'x' column ... in the schema cache") or
   Postgres 42703 (undefined column), with the message text as a fallback.
   Column-level counterpart of isMissingTableError() in supabase-config.js. */
function isMissingColumnError(error, column) {
  if (!error) return false;
  const msg = error.message || "";
  const mentionsColumn = !column || !msg || msg.includes(column);
  if ((error.code === "PGRST204" || error.code === "42703") && mentionsColumn) return true;
  return Boolean(column) && msg.includes(column) && /could not find the .*column|column .* does not exist/i.test(msg);
}

/* Friendlier text for a failed status write. Before the latest SQL, the
   live orders_status_check constraint doesn't allow "cancelled" (old
   setup) or "quoted" (before the orders v2 migration), so those fail with
   23514. */
function orderStatusErrorMessage(error, status) {
  const isCheck = error && (error.code === "23514" || /orders_status_check/.test(error.message || ""));
  if (status === "quoted" && isCheck) return `The Quoted status ${ORDERS_V2_HINT}.`;
  if (status === "cancelled" && isCheck) return `The Cancelled status needs the latest supabase-setup.sql, ${ORDERS_SQL_HINT}.`;
  return error.message;
}

/* The "AUR-XXXXXX" reference js/app.js attachOrderRef() prefixes onto
   summary as "Ref: AUR-XXXXXX\n...". "" for orders placed before refs
   existed. */
function orderRef(order) {
  // Payments migration (80-payments.sql): the short e-transfer reference wins.
  if (order && order.payment_reference) return String(order.payment_reference).toUpperCase();
  const m =/^\s*Ref:\s*(AUR-[A-Z0-9]+)/i.exec(order.summary || "");
  return m ? m[1].toUpperCase() : "";
}

/* summary without its leading "Ref: ..." line. */
function orderSummaryBody(order) {
  return String(order.summary || "").replace(/^\s*Ref:\s*AUR-[A-Z0-9]+\s*\n?/i, "").trim();
}

/* event_date is free text — 'YYYY-MM-DD' from checkout, 'YYYY-MM-DD HH:MM'
   from custom orders — but older rows or hand edits can hold anything.
   Returns a local-time Date, or null for empty/unparseable values,
   including impossible dates like 2026-02-30. */
function parseOrderEventDate(text) {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?\s*$/.exec(text || "");
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4] || "0", m[5] || "0"].map(Number);
  if (h > 23 || mi > 59) return null;
  const date = new Date(y, mo - 1, d, h, mi);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

/* The order's event day as 'YYYY-MM-DD': event_on when the v2 column has
   it, otherwise parsed from the legacy event_date text. "" when unknown. */
function orderEventIso(order) {
  if (order && order.event_on) return String(order.event_on).slice(0, 10);
  const d = parseOrderEventDate(order && order.event_date);
  return d ? ordersLocalIso(d) : "";
}

/* event_time, or the "HH:MM" tail of a legacy custom-order event_date. */
function orderEventTime(order) {
  if (order && order.event_time) return String(order.event_time);
  const m = /^\s*\d{4}-\d{2}-\d{2}[ T](\d{1,2}:\d{2})\s*$/.exec((order && order.event_date) || "");
  return m ? m[1] : "";
}

/* "Sat, Oct 18 · 2:00 PM", or the raw legacy text when it isn't a date. */
function orderEventLabel(order) {
  const iso = orderEventIso(order);
  const time = formatOrderTime(orderEventTime(order));
  if (!iso) return String(order.event_date || "").trim();
  return [friendlyOrderDay(iso), time].filter(Boolean).join(" · ");
}

function orderItems(order) {
  return Array.isArray(order && order.items) ? order.items.filter((l) => l && typeof l === "object") : [];
}

function orderItemAddonsText(line) {
  const addons = Array.isArray(line.addons) ? line.addons : [];
  return addons.map((a) => (a && typeof a === "object" ? a.name : a)).filter(Boolean).join(", ");
}

/* One line per item: "2 x Pastel arch (Large) + LED lights". Falls back to
   the summary text for orders without structured items. */
function orderItemsText(order) {
  const items = orderItems(order);
  if (!items.length) return orderSummaryBody(order);
  return items.map((l) => {
    const variant = l.variant ? ` (${typeof l.variant === "object" ? (l.variant.name || l.variant.label || "") : l.variant})` : "";
    const addons = orderItemAddonsText(l);
    return `${l.qty || 1} x ${l.name || "Item"}${variant}${addons ? ` + ${addons}` : ""}`;
  }).join("\n");
}

function orderTotalAmount(order) {
  return orderAmountNumber(order && order.total_amount);
}

/* The drawer's items-table footer. An order with a delivery fee or tax
   (js/pricing.js, js/admin-checkout-rules.js) shows Subtotal / Delivery /
   Tax / Total; every other order keeps the single Total row it always had. */
function orderTotalsFootHtml(order, total) {
  const rows = window.AdminCheckoutRules ? window.AdminCheckoutRules.orderTotalsRows(order) : [];
  if (rows.length) {
    return `<tfoot>${rows.map((r) => `<tr class="order-totals-line ${r.cls || ""}"><td class="order-items-total-label" colspan="3">${escapeHtml(r.label)}</td><td class="num" data-label="${escapeHtml(r.label)}">${escapeHtml(r.value)}</td></tr>`).join("")}</tfoot>`;
  }
  return total !== null ? `<tfoot><tr><td class="order-items-total-label" colspan="3">Total</td><td class="num" data-label="Total">${escapeHtml(formatOrderMoney(total))}</td></tr></tfoot>` : "";
}

/* Total minus what's been paid, or null when there's no numeric total. */
function orderBalance(order) {
  const total = orderTotalAmount(order);
  if (total === null) return null;
  const paid = orderAmountNumber(order.amount_paid) || 0;
  return Math.max(0, Math.round((total - paid) * 100) / 100);
}

/* The total shown in the list: numeric when there is one, else the old
   text ("$120", "Budget: 300"). */
function orderTotalLabel(order) {
  const total = orderTotalAmount(order);
  return total !== null ? formatOrderMoney(total) : String(order.total || "");
}

/* wa.me wants the full international number as bare digits. 10 digits is
   taken as North American and gets the 1 country code; 11 digits starting
   with 1 already has it; anything else is used as given. Under 10 digits
   can't be a full number, so no button. */
function whatsAppNumber(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 10) return "";
  if (digits.length === 10) return "1" + digits;
  return digits;
}

// Built with DOM APIs (no innerHTML) since name/phone/summary are
// customer-supplied.
function buildWhatsAppLink(order, text) {
  const number = whatsAppNumber(order.phone);
  if (!number) return null;
  const firstName = String(order.name || "").trim().split(/\s+/)[0];
  const ref = orderRef(order);
  const message = text || `Hi ${firstName || "there"}! It's Balloons by Tea, following up on your ${ref ? `order ${ref}` : "balloon order"}.`;
  const a = document.createElement("a");
  a.className = "order-whatsapp-link";
  a.href = `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = "WhatsApp";
  return a;
}

/* The order with this id from the drawer or the current page, if loaded. */
function findLoadedOrder(id) {
  const key = String(id);
  if (orderDrawerOrder && String(orderDrawerOrder.id) === key) return orderDrawerOrder;
  return ordersAllCache.find((o) => String(o.id) === key) || null;
}

/* Applies a saved change to every loaded copy of an order. */
function patchLoadedOrder(id, changes) {
  const key = String(id);
  ordersAllCache.forEach((o) => { if (String(o.id) === key) Object.assign(o, changes); });
  if (orderDrawerOrder && String(orderDrawerOrder.id) === key) Object.assign(orderDrawerOrder, changes);
}

/* ----- Schema detection & notices ----- */

/* Works out once per page load whether the orders v2 migration (and the
   older admin_notes column) exist, with two tiny probes. An unrelated
   failure (offline) leaves it unknown so the next refresh tries again. */
async function detectOrdersSchema() {
  if (ordersSchemaV2 !== null && ordersHasAdminNotes !== null && ordersHasPaymentRef !== null) return;
  const client = getSupabaseClient();
  const [v2, notes, payRef] = await Promise.all([
    ordersSchemaV2 === null ? client.from("orders").select("payment_status,event_on,items").limit(1) : Promise.resolve(null),
    ordersHasAdminNotes === null ? client.from("orders").select("admin_notes").limit(1) : Promise.resolve(null),
    ordersHasPaymentRef === null ? client.from("orders").select("payment_reference,quote_sent_at").limit(1) : Promise.resolve(null)
  ]);
  if (payRef) {
    if (!payRef.error) ordersHasPaymentRef = true;
    else if (isMissingColumnError(payRef.error)) ordersHasPaymentRef = false;
  }
  if (v2) {
    if (!v2.error) ordersSchemaV2 = true;
    else if (isMissingColumnError(v2.error)) ordersSchemaV2 = false;
  }
  if (notes) {
    if (!notes.error) ordersHasAdminNotes = true;
    else if (isMissingColumnError(notes.error, "admin_notes")) ordersHasAdminNotes = false;
  }
  renderOrdersNotices();
}

function renderOrdersNotices() {
  const el = document.getElementById("ordersNotices");
  if (!el) return;
  const parts = [];
  if (ordersSchemaV2 === false) {
    parts.push(`<p class="orders-notice">Payments, the Quoted status and event dates ${escapeHtml(ORDERS_V2_HINT)}. Everything else works as before.</p>`);
  }
  el.innerHTML = parts.join("");
}

/* ----- Server-side list query ----- */

/* Characters that would break PostgREST's or=(...) filter syntax or act as
   wildcards are dropped from search words. */
function orderSearchWords() {
  return ordersSearchQuery.toLowerCase().split(/\s+/)
    .map((w) => w.replace(/[,()"'\\%*:]/g, ""))
    .filter(Boolean)
    .slice(0, 6);
}

/* The search box, applied in the database so it covers every page. */
function applyOrderSearch(query) {
  let q = query;
  const columns = ["name", "phone", "email", "address", "notes", "summary"];
  if (ordersHasAdminNotes) columns.push("admin_notes");
  if (ordersHasPaymentRef) columns.push("payment_reference");
  orderSearchWords().forEach((word) => {
    const ors = columns.map((c) => `${c}.ilike.%${word}%`);
    // "BT7K3Q9" / "bt.7k3q9" should find the reference "BT-7K3Q9".
    const refWord = ordersHasPaymentRef && /^bt[-_.]?([a-z0-9]{3,6})$/.exec(word);
    if (refWord) ors.push(`payment_reference.ilike.%BT-${refWord[1]}%`);
    // "4165551234" should find "(416) 555-1234": match the digits in order
    // with anything between them.
    const digits = word.replace(/\D/g, "");
    if (/^[\d\s()+\-.]+$/.test(word) && digits.length >= 3) ors.push(`phone.ilike.%${digits.split("").join("%")}%`);
    q = q.or(ors.join(","));
  });
  return q;
}

/* One slice of orders with the given statuses (null = all). Open orders are
   listed soonest event first; finished ones latest first. Undated go last. */
function ordersQuery(statuses, { soonestFirst, head = false } = {}) {
  let q = getSupabaseClient().from("orders").select(head ? "id" : "*", head ? { count: "exact", head: true } : { count: "exact" });
  if (statuses) q = q.in("status", statuses);
  q = applyOrderSearch(q);
  if (head) return q;
  return q
    .order(ordersSchemaV2 ? "event_on" : "event_date", { ascending: soonestFirst, nullsFirst: false })
    .order("created_at", { ascending: false });
}

/* The current page. In "Open orders" the new ones come first, across pages,
   so one without a date can't hide at the bottom. A database can't express
   that as one sort without a migration, hence two queries. */
async function fetchOrdersPage() {
  const from = ordersPage * ORDERS_PAGE_SIZE;
  const size = ORDERS_PAGE_SIZE;
  if (ordersShow !== "open") {
    const statuses = ordersShow === "all" ? null : [ordersShow];
    return ordersQuery(statuses, { soonestFirst: false }).range(from, from + size - 1);
  }
  const newHead = await ordersQuery(["new"], { head: true });
  if (newHead.error) return newHead;
  const newCount = newHead.count || 0;
  let rows = [];
  if (from < newCount) {
    const res = await ordersQuery(["new"], { soonestFirst: true }).range(from, Math.min(from + size, newCount) - 1);
    if (res.error) return res;
    rows = res.data || [];
  }
  const rest = ORDER_OPEN_STATUSES.filter((s) => s !== "new");
  const need = size - rows.length;
  const restFrom = Math.max(0, from - newCount);
  const restRes = need > 0
    ? await ordersQuery(rest, { soonestFirst: true }).range(restFrom, restFrom + need - 1)
    : await ordersQuery(rest, { head: true });
  if (restRes.error) return restRes;
  return { data: rows.concat(restRes.data || []), count: newCount + (restRes.count || 0), error: null };
}

/* The "(2 new)" next to Orders in the top row. */
async function refreshOrderCounts() {
  const res = await getSupabaseClient().from("orders").select("id", { count: "exact", head: true }).eq("status", "new");
  const el = document.getElementById("ordersNewCount");
  if (el && !res.error) el.textContent = res.count > 0 ? ` (${res.count} new)` : "";
}

/* Re-fetches the current page (and the counts). Called on tab entry, by
   every filter/search/page change, after each save, and (debounced) by
   Realtime. opts.skipCounts avoids the count queries for pure paging. */
async function refreshOrderList(opts) {
  const options = opts || {};
  const client = getSupabaseClient();
  const listEl = document.getElementById("orderList");
  if (!client || !listEl) return;
  await detectOrdersSchema();
  startOrdersRealtime();
  if (!options.skipCounts) refreshOrderCounts().catch(() => {});

  const seq = ++ordersFetchSeq;
  if (!listEl.childElementCount) listEl.innerHTML = `<p role="status">Loading orders...</p>`;
  listEl.setAttribute("aria-busy", "true");
  let { data, error, count } = await runOrdersPageQuery();
  if (error && ordersHasAdminNotes && isMissingColumnError(error, "admin_notes")) {
    ordersHasAdminNotes = false;
    ({ data, error, count } = await runOrdersPageQuery());
  }
  if (error && ordersHasPaymentRef && isMissingColumnError(error, "payment_reference")) {
    ordersHasPaymentRef = false;
    renderOrdersNotices();
    ({ data, error, count } = await runOrdersPageQuery());
  }
  if (seq !== ordersFetchSeq) return;
  listEl.removeAttribute("aria-busy");

  if (error) {
    // Asking for a page past the end (rows deleted elsewhere) is a 416.
    if (ordersPage > 0 && (error.code === "PGRST103" || /range/i.test(error.message || ""))) {
      ordersPage = 0;
      return refreshOrderList({ skipCounts: true });
    }
    renderOrderListError(listEl, error);
    return;
  }

  ordersAllCache = data || [];
  ordersTotalMatching = typeof count === "number" ? count : ordersAllCache.length;
  if (!ordersAllCache.length && ordersPage > 0 && ordersTotalMatching > 0) {
    ordersPage = Math.max(0, Math.ceil(ordersTotalMatching / ORDERS_PAGE_SIZE) - 1);
    return refreshOrderList({ skipCounts: true });
  }

  renderOrderList();
  renderOrdersPager();
}

/* ----- List ----- */

function renderOrderListError(listEl, error) {
  ordersAllCache = [];
  document.getElementById("ordersPager").innerHTML = "";
  listEl.innerHTML = `<div class="a-panel-error" role="alert">
    <p><strong>Couldn't load orders.</strong> ${escapeHtml((error && error.message) || String(error || "Something went wrong."))} Check your connection and try again.</p>
    <button type="button" class="btn" data-orders-retry>Try again</button>
  </div>`;
}

async function runOrdersPageQuery() {
  try {
    return await fetchOrdersPage();
  } catch (err) {
    return { data: null, count: null, error: err };
  }
}

/* The "Paid" column: Yes, No, or how much of it has come in. */
function orderPaidText(order) {
  const paid = orderAmountNumber(order.amount_paid) || 0;
  if (order.payment_status === "refunded") return "Refunded";
  if (order.payment_status === "paid") return "Yes";
  return paid > 0 ? `${formatOrderMoney(paid)} paid` : "No";
}

function orderListEmptyText() {
  if (orderSearchWords().length) return "No orders match that search.";
  if (ordersShow === "open") return "No open orders. New ones appear here as soon as a customer places one.";
  if (ordersShow === "all") return "No orders yet.";
  return `No ${orderStatusLabel(ordersShow).toLowerCase()} orders.`;
}

function renderOrderList() {
  const listEl = document.getElementById("orderList");
  if (!ordersAllCache.length) {
    listEl.innerHTML = `<p class="empty">${escapeHtml(orderListEmptyText())}</p>`;
    return;
  }
  listEl.innerHTML = `<table class="list orders-table">
    <thead><tr><th>Event date</th><th>Name</th><th>Order</th><th>Total</th><th>Status</th><th>Paid</th></tr></thead>
    <tbody>${ordersAllCache.map((order) => {
      const status = order.status || "new";
      const iso = orderEventIso(order);
      const items = orderItemsText(order).replace(/\s*\n\s*/g, ", ") || orderKindLabel(order.kind);
      return `<tr class="order-row status-${escapeHtml(status)}" data-id="${escapeHtml(String(order.id))}">
        <td class="c-date">${escapeHtml(iso ? friendlyOrderDay(iso) : (String(order.event_date || "").trim() || "No date"))}</td>
        <td class="c-name"><button type="button" class="link" data-open-id="${escapeHtml(String(order.id))}">${escapeHtml(order.name || "(no name)")}</button></td>
        <td class="c-items">${escapeHtml(items)}</td>
        <td class="c-total">${escapeHtml(orderTotalLabel(order))}</td>
        <td class="c-status">${escapeHtml(orderStatusLabel(status))}</td>
        <td class="c-paid">${ordersSchemaV2 === false ? "" : escapeHtml(orderPaidText(order))}</td>
      </tr>`;
    }).join("")}</tbody>
  </table>`;
}

function renderOrdersPager() {
  const el = document.getElementById("ordersPager");
  if (!el) return;
  const pages = Math.max(1, Math.ceil(ordersTotalMatching / ORDERS_PAGE_SIZE));
  if (ordersTotalMatching <= ORDERS_PAGE_SIZE && ordersPage === 0) {
    el.innerHTML = "";
    return;
  }
  const from = ordersPage * ORDERS_PAGE_SIZE + 1;
  const to = Math.min(ordersTotalMatching, from + ORDERS_PAGE_SIZE - 1);
  el.innerHTML = `
    <button type="button" class="btn" data-page="prev" ${ordersPage === 0 ? "disabled" : ""}>&lsaquo; Previous</button>
    <span class="orders-pager-info">${from}-${to} of ${ordersTotalMatching} · page ${ordersPage + 1} of ${pages}</span>
    <button type="button" class="btn" data-page="next" ${ordersPage >= pages - 1 ? "disabled" : ""}>Next &rsaquo;</button>`;
}

function resetOrdersPagingAndRefresh() {
  ordersPage = 0;
  refreshOrderList({ skipCounts: true });
}

/* ----- Status ----- */

async function handleOrderStatusChange(id, status) {
  const client = getSupabaseClient();
  const { error } = await mustAffect(client.from("orders").update({ status }).eq("id", id));
  if (error) {
    adminToast("Couldn't update status: " + orderStatusErrorMessage(error, status), { kind: "error" });
    if (orderDrawerOrder && String(orderDrawerOrder.id) === String(id)) renderOrderDrawer();
    return false;
  }
  patchLoadedOrder(id, { status });
  await refreshOrderList();
  if (orderDrawerOrder && String(orderDrawerOrder.id) === String(id)) {
    renderOrderDrawerHeader();
    loadOrderTimeline(orderDrawerOrder);
  }
  return true;
}

/* ----- Private admin notes ----- */

function setOrderNoteStatus(id, message, kind) {
  const el = document.querySelector(`.order-admin-notes[data-notes-for="${CSS.escape(id)}"] .order-admin-notes-status`);
  if (!el) return;
  el.textContent = message;
  el.className = "form-status order-admin-notes-status" + (kind ? " " + kind : "");
}

/* Private per-order notes (orders.admin_notes). Saves on blur and on the
   Save button; the in-flight map stops the blur+click pair from saving
   the same text twice. */
async function saveOrderAdminNote(id, value, explicit) {
  const cached = findLoadedOrder(id);
  const saved = (cached && cached.admin_notes) || "";
  if (value === saved) {
    orderNoteDrafts.delete(id);
    if (explicit) setOrderNoteStatus(id, "No changes to save.", "");
    return;
  }
  if (orderNoteSavesInFlight.get(id) === value) return;
  orderNoteSavesInFlight.set(id, value);
  setOrderNoteStatus(id, "Saving...", "");
  const client = getSupabaseClient();
  const { error } = await mustAffect(client.from("orders").update({ admin_notes: value }).eq("id", id));
  orderNoteSavesInFlight.delete(id);
  if (error) {
    // The draft is kept, so the text isn't lost and the next blur retries.
    setOrderNoteStatus(id, isMissingColumnError(error, "admin_notes")
      ? `Admin notes need the latest supabase-setup.sql, ${ORDERS_SQL_HINT}.`
      : "Couldn't save note: " + error.message, "error");
    return;
  }
  patchLoadedOrder(id, { admin_notes: value });
  if (orderNoteDrafts.get(id) === value) orderNoteDrafts.delete(id);
  const textarea = document.getElementById(`orderAdminNotes-${id}`);
  if (textarea && textarea.value !== value) setOrderNoteStatus(id, "Unsaved changes", "");
  else setOrderNoteStatus(id, "Saved", "success");
}

function buildOrderAdminNotes(order) {
  const id = String(order.id);
  const saved = order.admin_notes || "";
  const wrap = document.createElement("div");
  wrap.className = "order-admin-notes";
  wrap.dataset.notesFor = id;

  const label = document.createElement("label");
  label.htmlFor = `orderAdminNotes-${id}`;
  label.textContent = "Customers never see these";

  const textarea = document.createElement("textarea");
  textarea.id = `orderAdminNotes-${id}`;
  textarea.className = "order-admin-notes-input";
  textarea.rows = 3;
  textarea.placeholder = "Colour changes, follow-up reminders, set-up details...";
  textarea.value = orderNoteDrafts.has(id) ? orderNoteDrafts.get(id) : saved;

  const actions = document.createElement("div");
  actions.className = "order-admin-notes-actions";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn order-admin-notes-save";
  saveBtn.textContent = "Save note";
  const status = document.createElement("span");
  status.className = "form-status order-admin-notes-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  if (textarea.value !== saved) status.textContent = "Unsaved changes";
  actions.append(saveBtn, status);

  textarea.addEventListener("input", () => {
    const current = findLoadedOrder(id);
    const savedNow = (current && current.admin_notes) || "";
    if (textarea.value === savedNow) orderNoteDrafts.delete(id);
    else orderNoteDrafts.set(id, textarea.value);
    setOrderNoteStatus(id, textarea.value === savedNow ? "" : "Unsaved changes", "");
  });
  textarea.addEventListener("blur", () => saveOrderAdminNote(id, textarea.value, false));
  saveBtn.addEventListener("click", () => saveOrderAdminNote(id, textarea.value, true));

  wrap.append(label, textarea, actions);
  return wrap;
}

/* ----- History (order_events) ----- */

let orderEventsAvailable = null; // null unknown, then true/false

/* Records something in the order's timeline. Never throws; returns the
   Supabase error (or null). Silently skipped before the migration. */
async function logOrderEvent(orderId, { kind, from_value = "", to_value = "", note = "" }) {
  if (orderEventsAvailable === false || ordersSchemaV2 === false) return null;
  try {
    const client = getSupabaseClient();
    const { data: { session } } = await client.auth.getSession();
    const row = {
      order_id: orderId,
      actor_email: (session && session.user && session.user.email) || "",
      kind: String(kind || "note").slice(0, 40),
      from_value: String(from_value || "").slice(0, 200),
      to_value: String(to_value || "").slice(0, 200),
      note: String(note || "").slice(0, 2000)
    };
    const { error } = await client.from("order_events").insert(row);
    if (error && isMissingTableError(error, "order_events")) orderEventsAvailable = false;
    return error || null;
  } catch (err) {
    return err;
  }
}

function describeOrderEvent(ev) {
  const from = ev.from_value || "";
  const to = ev.to_value || "";
  switch (ev.kind) {
    case "status": return `Status: ${orderStatusLabel(from)} → ${orderStatusLabel(to)}`;
    case "payment":
      // Recorded payments (js/admin-payments.js) share this kind with the database's status-change rows.
      if (window.AdminPaymentsCore && window.AdminPaymentsCore.isPaymentEvent(ev)) return window.AdminPaymentsCore.describePaymentEvent(ev);
      return `Payment: ${orderPaymentLabel(from)} → ${orderPaymentLabel(to)}`;
    case "amount_paid": return `Amount paid: ${formatOrderMoney(from) || ORDERS_CURRENCY + "0"} → ${formatOrderMoney(to) || ORDERS_CURRENCY + "0"}`;
    case "message": {
      const label = to;
      const channel = { whatsapp: "WhatsApp", email: "email", copy: "copied to clipboard" }[from] || from;
      return `Message sent: ${label}${channel ? ` (${channel})` : ""}`;
    }
    default: return ev.note || ev.kind || "Update";
  }
}

async function loadOrderTimeline(order) {
  const el = document.getElementById("orderDrawerTimeline");
  if (!el || !order) return;
  const placed = `<li><span class="order-timeline-what">Order placed${order.source ? ` (came from ${escapeHtml(order.source)})` : ""}</span><span class="order-timeline-when">${escapeHtml(formatOrderDate(order.created_at))}</span></li>`;
  if (ordersSchemaV2 === false || orderEventsAvailable === false) {
    el.innerHTML = `<ul class="order-timeline">${placed}</ul><p class="orders-notice">The full timeline (status, payment and message history) ${escapeHtml(ORDERS_V2_HINT)}.</p>`;
    return;
  }
  const { data, error } = await getSupabaseClient()
    .from("order_events").select("*").eq("order_id", order.id)
    .order("created_at", { ascending: false }).limit(200);
  if (!orderDrawerOrder || String(orderDrawerOrder.id) !== String(order.id)) return;
  if (error) {
    if (isMissingTableError(error, "order_events")) {
      orderEventsAvailable = false;
      return loadOrderTimeline(order);
    }
    el.innerHTML = `<ul class="order-timeline">${placed}</ul><p class="a-inline-error" role="alert">Couldn't load the timeline: ${escapeHtml(error.message)}</p>`;
    return;
  }
  orderEventsAvailable = true;
  const rows = (data || []).map((ev) => {
    const who = ev.actor_email && ev.actor_email !== "system" ? ` · ${escapeHtml(ev.actor_email)}` : "";
    const note = (ev.kind === "message" || ev.kind === "payment") && ev.note ?`<span class="order-timeline-note">${escapeHtml(ev.note)}</span>` : "";
    return `<li><span class="order-timeline-what">${escapeHtml(describeOrderEvent(ev))}</span>${note}<span class="order-timeline-when">${escapeHtml(formatOrderDate(ev.created_at))}${who}</span></li>`;
  }).join("");
  el.innerHTML = `<ul class="order-timeline">${rows}${placed}</ul>`;
}

/* ----- One order ----- */

function setOrderViewOpen(open) {
  document.getElementById("ordersListView").hidden = open;
  document.getElementById("orderDrawer").hidden = !open;
}

/* Opens one order (fetched fresh, so it also works for an order that isn't
   on the current list page). */
async function openOrderDrawer(id, opener) {
  if (orderDrawerDirty && orderDrawerOrder && String(orderDrawerOrder.id) !== String(id)
      && !(await adminConfirm({ title: "Discard unsaved changes?", message: "You have unsaved changes on the open order. Discard them and open another order?", confirmLabel: "Discard changes", danger: true }))) return;
  orderDrawerOpener = opener || null;
  orderDrawerDirty = false;
  const cached = findLoadedOrder(id);
  orderDrawerOrder = cached ? { ...cached } : { id, name: "Loading..." };
  setOrderViewOpen(true);
  renderOrderDrawer();
  window.scrollTo(0, 0);
  const { data, error } = await getSupabaseClient().from("orders").select("*").eq("id", id).maybeSingle();
  if (!orderDrawerOrder || String(orderDrawerOrder.id) !== String(id)) return;
  if (error || !data) {
    if (!cached) {
      document.getElementById("orderDrawerBody").innerHTML = `<div class="a-panel-error" role="alert">
        <p>${error ? "Couldn't load this order: " + escapeHtml(error.message) : "This order no longer exists. It may have been deleted from another device."}</p>
        ${error ? `<button type="button" class="btn" data-order-drawer-retry="${escapeHtml(String(id))}">Try again</button>` : ""}
      </div>`;
    }
    return;
  }
  orderDrawerOrder = data;
  if (!orderDrawerDirty) renderOrderDrawer();
}

/* async only for the unsaved-changes prompt: with force, or nothing to lose,
   there is no await. */
let orderDrawerClosePrompt = false;
async function closeOrderDrawer(force) {
  const view = document.getElementById("orderDrawer");
  if (!view || view.hidden) return;
  if (!force && orderDrawerDirty) {
    if (orderDrawerClosePrompt) return; // a prompt is already open
    orderDrawerClosePrompt = true;
    let ok;
    try {
      ok = await adminConfirm({ title: "Leave without saving?", message: "Leave this order without saving your changes?", confirmLabel: "Leave and discard", danger: true });
    } finally {
      orderDrawerClosePrompt = false;
    }
    if (!ok || view.hidden) return;
  }
  setOrderViewOpen(false);
  orderDrawerOrder = null;
  orderDrawerDirty = false;
  orderDrawerOpener = null;
}

function renderOrderDrawerHeader() {
  const head = document.getElementById("orderDrawerHead");
  const order = orderDrawerOrder;
  if (!head || !order) return;
  const ref = orderRef(order);
  const meta = [ref, orderKindLabel(order.kind), order.created_at ? `Placed ${formatOrderDate(order.created_at)}` : ""].filter(Boolean);
  head.innerHTML = `<h1 id="orderDrawerTitle">${escapeHtml(order.name || "(no name)")}</h1>
    <p class="muted">${escapeHtml(meta.join(" \u00b7 "))}</p>`;
}

/* Opens a photo in the shared lightbox, stepping through the order's other
   photos; the plain link still works (new tab) with a modifier key. */
function openOrderPhotoLightbox(e, link) {
  if (typeof openImagePreviewSet !== "function" || e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
  const links = Array.from(link.closest(".order-attachments-list").querySelectorAll(".order-attachment[href]"));
  e.preventDefault();
  openImagePreviewSet(links.map((a) => a.getAttribute("href")), Math.max(0, links.indexOf(link)));
}

function moneyInputValue(v) {
  const n = orderAmountNumber(v);
  return n === null ? "" : String(n);
}

/* A label and its value, as one row of the order. */
function orderRow(label, html, id) {
  return `<div class="field-row"${id ? ` id="${id}"` : ""}><h2>${label}</h2><div>${html}</div></div>`;
}

function renderOrderDrawer() {
  const order = orderDrawerOrder;
  const body = document.getElementById("orderDrawerBody");
  if (!order || !body) return;
  renderOrderDrawerHeader();
  if (order.name === "Loading..." && !order.created_at) {
    body.innerHTML = `<p role="status">Loading order...</p>`;
    return;
  }
  const id = String(order.id);
  const status = order.status || "new";
  const v2 = Boolean(ordersSchemaV2);
  const items = orderItems(order);
  const eventIso = orderEventIso(order);
  const eventTime = orderEventTime(order);
  const total = orderTotalAmount(order);
  const mapsUrl = order.address && !/^pick-up|^address to be coordinated/i.test(order.address)
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(order.address)}` : "";

  const itemsHtml = items.length ? `
    <table class="list order-items-table">
      <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Total</th></tr></thead>
      <tbody>${items.map((l) => {
        const variant = l.variant ? (typeof l.variant === "object" ? (l.variant.name || l.variant.label || "") : l.variant) : "";
        const addons = Array.isArray(l.addons) ? l.addons.filter(Boolean) : [];
        return `<tr>
          <td class="order-item-name">${escapeHtml(l.name || "Item")}
            ${variant ? `<div class="muted">${escapeHtml(variant)}</div>` : ""}
            ${addons.map((a) => `<div class="muted">+ ${escapeHtml(typeof a === "object" ? a.name || "" : a)}${typeof a === "object" && orderAmountNumber(a.price) ? ` (${escapeHtml(formatOrderMoney(a.price))})` : ""}</div>`).join("")}
            ${window.AuraColours ? AuraColours.orderLineColoursHtml(l) : ""}
          </td>
          <td class="num">${escapeHtml(String(l.qty || 1))}</td>
          <td class="num">${escapeHtml(formatOrderMoney(l.unit_price))}</td>
          <td class="num">${escapeHtml(formatOrderMoney(l.line_total))}</td>
        </tr>`;
      }).join("")}</tbody>
      ${orderTotalsFootHtml(order, total)}
    </table>`
    : `<p class="pre">${escapeHtml(orderSummaryBody(order) || "No items listed.")}</p>`;

  const eventText = escapeHtml(orderEventLabel(order) || "No date given") + (order.fulfillment === "pickup" ? " (pick-up)" : "");
  const eventHtml = v2 ? `<p>${eventText}</p>
    <details class="fold">
      <summary>Change date or pick-up</summary>
      <div class="inline-fields">
        <label>Date<input type="date" id="odEventOn" value="${escapeHtml(eventIso)}"/></label>
        <label>Time<input type="text" id="odEventTime" maxlength="100" value="${escapeHtml(eventTime)}" placeholder="e.g. 14:00 or 2-4pm"/></label>
        <label>Delivery or pick-up
          <select id="odFulfillment">
            <option value="delivery" ${order.fulfillment !== "pickup" ? "selected" : ""}>Delivery</option>
            <option value="pickup" ${order.fulfillment === "pickup" ? "selected" : ""}>Pick-up</option>
          </select>
        </label>
        <button type="button" class="btn" id="odSaveEvent">Save date</button>
      </div>
      ${order.event_date && order.event_date.slice(0, 10) !== eventIso ? `<p class="muted">Customer wrote: ${escapeHtml(order.event_date)}</p>` : ""}
      <span class="form-status" id="odEventStatus" role="status" aria-live="polite"></span>
    </details>` : `<p>${eventText}</p>`;

  const totalsHtml = v2 ? `
    <details class="fold" id="orderTotalsFold" ${total === null ? "open" : ""}>
      <summary>${total === null ? "Set the price" : "Change the price or deposit"}</summary>
      <div class="inline-fields">
        <label>Total (${ORDERS_CURRENCY})<input type="number" inputmode="decimal" min="0" step="0.01" id="odTotal" value="${escapeHtml(moneyInputValue(order.total_amount))}" placeholder="Not set"/></label>
        <label>Deposit (${ORDERS_CURRENCY})<input type="number" inputmode="decimal" min="0" step="0.01" id="odDeposit" value="${escapeHtml(moneyInputValue(order.deposit_amount))}" placeholder="None"/></label>
        <label class="check"><input type="checkbox" id="odRefunded" ${order.payment_status === "refunded" ? "checked" : ""}/> Refunded</label>
        <button type="button" class="btn" id="odSavePayment">Save price</button>
      </div>
      <span class="form-status" id="odPaymentStatus" role="status" aria-live="polite"></span>
    </details>` : "";

  const contact = (value, scheme) => value ? `<a href="${scheme}:${escapeHtml(value)}">${escapeHtml(value)}</a>` : `<span class="muted">Not given</span>`;

  body.innerHTML = [
    orderRow("Status", `<select id="odStatus" aria-label="Order status">${ORDER_STATUSES.map((s) => `<option value="${s}" ${s === status ? "selected" : ""} ${s === "quoted" && ordersSchemaV2 === false ? "disabled" : ""}>${escapeHtml(orderStatusLabel(s))}</option>`).join("")}</select>`),
    orderRow("Event", eventHtml),
    orderRow("Phone", `<span id="orderDrawerContact">${contact(order.phone, "tel")}</span>`),
    orderRow("Email", contact(order.email, "mailto")),
    orderRow("Address", order.address ? `${escapeHtml(order.address)}${mapsUrl ? ` <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Map</a>` : ""}` : `<span class="muted">Not given</span>`),
    orderRow("Order", itemsHtml + (order.kind === "custom" && order.total ? `<p class="muted">Customer's budget: ${escapeHtml(order.total)}</p>` : "") + (v2 ? "" : `<p>${escapeHtml(order.total || "")}</p>`)),
    order.colour_notes ? orderRow("Colour notes", `<p class="pre">${escapeHtml(order.colour_notes)}</p>`) : "",
    orderRow("Customer notes", `<p class="pre">${escapeHtml(order.notes || "None")}</p>`),
    `<div class="field-row" id="orderDrawerPhotos" hidden><h2>Photos</h2><div></div></div>`,
    v2 && window.AdminPayments ? orderRow("Amount paid", `<div id="orderDrawerRecordPay"></div>${totalsHtml}`) : "",
    orderRow("My notes", "", "orderDrawerNotes"),
    orderRow("Order link", "", "orderDrawerLink"),
    `<details class="fold" id="orderDrawerHistory"><summary>History</summary><div id="orderDrawerTimeline" role="status"></div></details>`
  ].join("");

  // Customer text that lands in attributes/values goes through DOM APIs.
  const waLink = buildWhatsAppLink(order);
  if (waLink) {
    const holder = document.getElementById("orderDrawerContact");
    holder.append(" ", waLink);
  }
  const photos = buildOrderAttachments(order);
  if (photos) {
    const sec = document.getElementById("orderDrawerPhotos");
    sec.hidden = false;
    sec.lastElementChild.appendChild(photos);
    loadOrderAttachmentThumbs(sec);
  }
  document.querySelector("#orderDrawerNotes > div").appendChild(buildOrderAdminNotes(order));
  buildOrderLinkSection(order);

  const statusSelect = document.getElementById("odStatus");
  statusSelect.addEventListener("change", async () => {
    const next = statusSelect.value;
    const previous = (orderDrawerOrder && orderDrawerOrder.status) || "new";
    if (next === previous) return;
    statusSelect.disabled = true;
    const ok = await handleOrderStatusChange(id, next);
    statusSelect.disabled = false;
    if (ok) adminToast(`Status saved: ${orderStatusLabel(next)}`, { kind: "success" });
    else statusSelect.value = previous;
  });
  if (v2) wireOrderDrawerEditors(order);
  const recordSec = document.getElementById("orderDrawerRecordPay");
  if (recordSec) window.AdminPayments.buildPanel(recordSec, order);
  loadOrderTimeline(order);
}

/* ----- Customer link (order.html?t=<token>) -----
   supabase-migrations/100-order-link.sql adds orders.public_token and
   public_token_revoked. The link works only while a token exists and is not
   revoked. Staff can create a missing link; only an owner can revoke or
   restore one (the database enforces this too). */

/* The customer's link for an order, or "" when it has none (or it's revoked). */
function adminOrderLinkUrl(order) {
  if (!order || !order.public_token || order.public_token_revoked) return "";
  return new URL(`order.html?t=${encodeURIComponent(order.public_token)}`, location.href).href;
}

function orderLinkIsOwner() {
  return typeof window.getAdminRole !== "function" || window.getAdminRole() === "owner";
}

function buildOrderLinkSection(order) {
  const sec = document.querySelector("#orderDrawerLink > div");
  if (!sec) return;
  sec.querySelectorAll(".order-link-body").forEach((el) => el.remove());
  const body = document.createElement("div");
  body.className = "order-link-body";
  sec.appendChild(body);
  const id = String(order.id);
  const owner = orderLinkIsOwner();
  const button = (label, key, extra) => `<button type="button" class="btn" data-link-action="${key}"${extra || ""}>${label}</button>`;

  if (!("public_token" in order)) {
    body.innerHTML = `<p class="field-note">Customer links need the latest SQL: run supabase-migrations/100-order-link.sql, ${ORDERS_SQL_HINT}.</p>`;
    return;
  }
  if (!order.public_token) {
    body.innerHTML = `<p class="field-note">No link for this order. It was placed before customer links existed.</p>
      <div class="order-msg-actions">${button("Create link", "create")}</div>`;
  } else if (order.public_token_revoked) {
    body.innerHTML = `<p class="field-note">This link is revoked. The customer sees "We couldn't find that order".${owner ? "" : " Only an owner can restore it."}</p>
      <div class="order-msg-actions">${button("Restore link", "restore", owner ? "" : " disabled")}</div>`;
  } else {
    body.innerHTML = `<div class="order-link-url muted" id="orderLinkUrl"></div>
      <div class="order-msg-actions" role="group" aria-label="Customer link">
        ${button("Copy order link", "copy")}${button("Open", "open")}${button("Revoke", "revoke", owner ? "" : ' disabled title="Only an owner can revoke a link"')}
      </div>`;
    body.querySelector("#orderLinkUrl").textContent = adminOrderLinkUrl(order);
  }

  body.querySelectorAll("[data-link-action]").forEach((btn) => {
    btn.addEventListener("click", () => handleOrderLinkAction(id, btn.dataset.linkAction, btn));
  });
}

async function handleOrderLinkAction(id, action, btn) {
  const order = findLoadedOrder(id);
  if (!order) return;
  const url = adminOrderLinkUrl(order);
  if (action === "copy") {
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch (e) { ok = false; }
    adminToast(ok ? "Link copied" : "Couldn't copy. Select the link and copy it by hand.", { kind: ok ? "success" : "error" });
    return;
  }
  if (action === "open") {
    window.open(url, "_blank", "noopener");
    return;
  }

  let changes = null;
  let note = "";
  if (action === "create") {
    const token = window.crypto && crypto.randomUUID ? crypto.randomUUID() : "";
    if (!token) { adminToast("This browser can't make a secure link. Try another browser.", { kind: "error" }); return; }
    changes = { public_token: token };
    note = "Customer link created";
  } else if (action === "revoke") {
    if (!(await adminConfirm({ title: "Revoke this link?", message: "The customer will no longer be able to see this order from their link. You can restore it later.", confirmLabel: "Revoke link", danger: true }))) return;
    changes = { public_token_revoked: true };
    note = "Customer link revoked";
  } else if (action === "restore") {
    changes = { public_token_revoked: false };
    note = "Customer link restored";
  } else {
    return;
  }

  btn.disabled = true;
  let query = getSupabaseClient().from("orders").update(changes).eq("id", id);
  // Creating never overwrites an existing link.
  if (action === "create") query = query.is("public_token", null);
  const { data, error } = await query.select("id");
  if (error || !data || !data.length) {
    btn.disabled = false;
    const owned = error && /order_link_owner_only/.test(error.message || "");
    adminToast(owned ? "Only an owner can change a customer link." : "Couldn't update the link" + (error ? ": " + error.message : ". It may already have one."), { kind: "error" });
    return;
  }
  patchLoadedOrder(id, changes);
  logOrderEvent(order.id, { kind: "note", note });
  adminToast(note, { kind: "success" });
  // The message box uses the link ({link}), so redraw the whole panel
  // unless there are unsaved edits in it.
  if (orderDrawerDirty) buildOrderLinkSection(findLoadedOrder(id));
  else renderOrderDrawer();
}

function setDrawerStatus(elId, text, kind) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.textContent = text;
  el.className = "form-status" + (kind ? " " + kind : "");
}

/* Price and deposit. What has been paid is never typed over here: it is
   recorded (and undone) through js/admin-payments.js. */
function wireOrderDrawerEditors(order) {
  const id = String(order.id);
  const markDirty = () => { orderDrawerDirty = true; };
  ["odTotal", "odDeposit", "odRefunded", "odEventOn", "odEventTime", "odFulfillment"].forEach((fid) => {
    const el = document.getElementById(fid);
    if (el) {
      el.addEventListener("input", markDirty);
      el.addEventListener("change", markDirty);
    }
  });
  const savePrice = document.getElementById("odSavePayment");
  if (savePrice) savePrice.addEventListener("click", () => saveOrderPayment(id));
  document.getElementById("odSaveEvent").addEventListener("click", () => saveOrderEventDetails(id));
}

async function saveOrderPayment(id) {
  const raw = (fid) => document.getElementById(fid).value.trim();
  const total = raw("odTotal") === "" ? null : orderAmountNumber(raw("odTotal"));
  const deposit = raw("odDeposit") === "" ? null : orderAmountNumber(raw("odDeposit"));
  const bad = [[raw("odTotal"), total], [raw("odDeposit"), deposit]]
    .some(([text, n]) => text !== "" && (n === null || n < 0 || n >= 100000000));
  if (bad) return setDrawerStatus("odPaymentStatus", "Amounts must be numbers of 0 or more.", "error");
  const refunded = document.getElementById("odRefunded").checked;
  setDrawerStatus("odPaymentStatus", "Saving...", "");
  // Paid / part paid follows from the new total and what is in the database now.
  const fresh = await getSupabaseClient().from("orders").select("amount_paid").eq("id", id).maybeSingle();
  if (fresh.error || !fresh.data) return setDrawerStatus("odPaymentStatus", "Couldn't save: " + (fresh.error ? fresh.error.message : "this order no longer exists."), "error");
  const core = window.AdminPaymentsCore;
  const changes = {
    total_amount: total === null ? null : Math.round(total * 100) / 100,
    deposit_amount: deposit === null ? null : Math.round(deposit * 100) / 100,
    payment_status: refunded ? "refunded"
      : core.paymentStatusFor(core.toCents(fresh.data.amount_paid) || 0, total === null ? null : core.toCents(total))
  };
  const { error } = await mustAffect(getSupabaseClient().from("orders").update(changes).eq("id", id));
  if (error) {
    const msg = isMissingColumnError(error) ? `Payments ${ORDERS_V2_HINT}.` : "Couldn't save: " + error.message;
    return setDrawerStatus("odPaymentStatus", msg, "error");
  }
  patchLoadedOrder(id, changes);
  orderDrawerDirty = false;
  renderOrderDrawer();
  adminToast("Price saved", { kind: "success" });
  refreshOrderList();
}

async function saveOrderEventDetails(id) {
  const iso = document.getElementById("odEventOn").value;
  const time = document.getElementById("odEventTime").value.trim().slice(0, 100);
  const fulfillment = document.getElementById("odFulfillment").value === "pickup" ? "pickup" : "delivery";
  if (iso && !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return setDrawerStatus("odEventStatus", "Pick a valid date.", "error");
  // Keep the legacy text column in step: fully_booked_dates() (daily
  // capacity) still counts orders by event_date.
  const legacyText = iso ? (/^\d{1,2}:\d{2}$/.test(time) ? `${iso} ${time}` : iso) : "";
  const changes = { event_on: iso || null, event_time: time, fulfillment, event_date: legacyText };
  setDrawerStatus("odEventStatus", "Saving...", "");
  const { error } = await mustAffect(getSupabaseClient().from("orders").update(changes).eq("id", id));
  if (error) {
    const msg = isMissingColumnError(error) ? `Event details ${ORDERS_V2_HINT}.` : "Couldn't save: " + error.message;
    return setDrawerStatus("odEventStatus", msg, "error");
  }
  patchLoadedOrder(id, changes);
  orderDrawerDirty = false;
  setDrawerStatus("odEventStatus", "Saved", "success");
  refreshOrderList();
}

/* ----- Order photos (customer inspiration photos) -----
   Custom orders can carry up to 3 photos in orders.attachments: paths in
   the private 'order-uploads' Storage bucket (see js/order-uploads.js and
   the "Order photo uploads" section of supabase-setup.sql). Only the admin
   can read them, through short-lived signed URLs. */

/* ----- Order photos (customer inspiration photos) -----
   Custom orders can carry up to 3 photos in orders.attachments: paths in
   the private 'order-uploads' Storage bucket (see js/order-uploads.js and
   the "Order photo uploads" section of supabase-setup.sql). Only the admin
   can read them, through short-lived signed URLs. */
const ORDER_PHOTOS_BUCKET = "order-uploads";

const ORDER_PHOTOS_SQL_HINT = "Photo uploads need the latest supabase-setup.sql";

const ORDER_PHOTO_URL_TTL = 3600; // seconds

// path -> { url, expires } so re-renders don't re-sign.
const orderPhotoUrlCache = new Map();

// path -> error message for photos that couldn't be signed (e.g. missing).
const orderPhotoUrlErrors = new Map();

function orderAttachmentPaths(order) {
  return Array.isArray(order && order.attachments) ? order.attachments.filter((p) => typeof p === "string" && p) : [];
}

// Built with DOM APIs; the thumbnails are filled in by
// loadOrderAttachmentThumbs() once their signed URLs exist.
function buildOrderAttachments(order) {
  const paths = orderAttachmentPaths(order);
  if (!paths.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "order-attachments";
  const label = document.createElement("span");
  label.className = "order-attachments-label";
  label.textContent = `Inspiration photos (${paths.length})`;
  const list = document.createElement("div");
  list.className = "order-attachments-list";
  paths.forEach((path, i) => {
    const link = document.createElement("a");
    link.className = "order-attachment";
    link.dataset.path = path;
    link.dataset.alt = `Inspiration photo ${i + 1} from ${order.name || "the customer"}`;
    link.textContent = "Loading...";
    list.appendChild(link);
  });
  const status = document.createElement("p");
  status.className = "form-status error order-attachments-status";
  status.hidden = true;
  wrap.append(label, list, status);
  applyOrderAttachmentUrls(wrap);
  return wrap;
}

function applyOrderAttachmentUrls(root) {
  if (!root) return;
  root.querySelectorAll(".order-attachment[data-path]").forEach((link) => {
    const path = link.dataset.path;
    const cached = orderPhotoUrlCache.get(path);
    if (cached && cached.expires > Date.now()) {
      if (link.getAttribute("href") === cached.url) return;
      link.href = cached.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = "Open full size in a new tab";
      link.classList.remove("is-error");
      const img = document.createElement("img");
      img.src = cached.url;
      img.alt = link.dataset.alt || "Inspiration photo";
      img.loading = "lazy";
      link.replaceChildren(img);
    } else if (orderPhotoUrlErrors.has(path)) {
      link.removeAttribute("href");
      link.classList.add("is-error");
      link.textContent = "Photo unavailable";
      link.title = orderPhotoUrlErrors.get(path);
    }
  });
}

/* Signed URLs for these photo paths, using the cache. Resolves to a Map
   path -> url (missing entries couldn't be signed); never throws. Also
   used by the printable work order. */
async function signOrderPhotoUrls(paths) {
  const soon = Date.now() + 5 * 60 * 1000;
  const need = [...new Set(paths)].filter((p) => !orderPhotoUrlErrors.has(p) && !((orderPhotoUrlCache.get(p) || {}).expires > soon));
  let error = null;
  if (need.length) {
    let data = null;
    try {
      ({ data, error } = await getSupabaseClient().storage.from(ORDER_PHOTOS_BUCKET).createSignedUrls(need, ORDER_PHOTO_URL_TTL));
    } catch (err) {
      error = err;
    }
    if (!error) {
      const expires = Date.now() + ORDER_PHOTO_URL_TTL * 1000;
      (data || []).forEach((item) => {
        if (item && item.signedUrl && !item.error) orderPhotoUrlCache.set(item.path, { url: item.signedUrl, expires });
        else if (item && item.path) orderPhotoUrlErrors.set(item.path, String(item.error || "Couldn't load this photo"));
      });
    }
  }
  const urls = new Map();
  paths.forEach((p) => { const c = orderPhotoUrlCache.get(p); if (c) urls.set(p, c.url); });
  return { urls, error };
}

/* Signs every photo under `root` that doesn't have a fresh URL yet, in one
   request. A failed request shows a message instead of thumbnails; the
   order itself is unaffected. */
async function loadOrderAttachmentThumbs(root) {
  if (!root) return;
  const paths = [...new Set(Array.from(root.querySelectorAll(".order-attachment[data-path]"), (a) => a.dataset.path))];
  if (!paths.length) return;
  const { error } = await signOrderPhotoUrls(paths);
  if (error) {
    const message = /bucket not found/i.test(error.message || "")
      ? `${ORDER_PHOTOS_SQL_HINT}, ${ORDERS_SQL_HINT}.`
      : `Couldn't load photos: ${error.message || error}`;
    root.querySelectorAll(".order-attachments").forEach((wrap) => {
      wrap.querySelectorAll(".order-attachment[data-path]").forEach((a) => {
        if (!orderPhotoUrlCache.has(a.dataset.path)) { a.textContent = "Not loaded"; a.classList.add("is-error"); }
      });
      const status = wrap.querySelector(".order-attachments-status");
      status.textContent = message;
      status.hidden = false;
    });
    return;
  }
  applyOrderAttachmentUrls(root);
}

/* ----- Live updates ----- */

let ordersRealtimeChannel = null;

let ordersRealtimeFailed = false;

let ordersRealtimeTimer = null;

/* Subscribes once to inserts/updates/deletes on orders. Realtime still
   applies RLS, so this only receives rows the admin may read. If Realtime
   isn't enabled for the table (or the project), the channel errors and we
   quietly stay on manual refreshes. */
function startOrdersRealtime() {
  if (ordersRealtimeChannel || ordersRealtimeFailed) return;
  const client = getSupabaseClient();
  if (!client || typeof client.channel !== "function") return;
  try {
    ordersRealtimeChannel = client
      .channel("admin-orders-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, handleOrdersRealtimeChange)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          renderOrdersNotices();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          ordersRealtimeFailed = true;
          stopOrdersRealtime("unavailable");
        }
      });
  } catch (err) {
    ordersRealtimeFailed = true;
    ordersRealtimeChannel = null;
    }
}

function stopOrdersRealtime() {
  const client = getSupabaseClient();
  const channel = ordersRealtimeChannel;
  ordersRealtimeChannel = null;
  if (channel && client) {
    try { client.removeChannel(channel); } catch (e) { /* ignore */ }
  }
}

function handleOrdersRealtimeChange(payload) {
  clearTimeout(ordersRealtimeTimer);
  ordersRealtimeTimer = setTimeout(async () => {
    await refreshOrderList();
    // Refresh the open drawer too, unless the owner is mid-edit there.
    const changedId = payload && (payload.new || payload.old) ? String((payload.new && payload.new.id) || (payload.old && payload.old.id)) : "";
    if (orderDrawerOrder && changedId === String(orderDrawerOrder.id)) {
      if (payload.eventType === "DELETE") return;
      const drawer = document.getElementById("orderDrawer");
      const editing = orderDrawerDirty || (drawer && drawer.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
      const { data } = await getSupabaseClient().from("orders").select("*").eq("id", changedId).maybeSingle();
      if (!data || !orderDrawerOrder || String(orderDrawerOrder.id) !== changedId) return;
      if (editing) {
        orderDrawerOrder = { ...orderDrawerOrder, status: data.status, payment_status: data.payment_status };
        renderOrderDrawerHeader();
        loadOrderTimeline(orderDrawerOrder);
      } else {
        orderDrawerOrder = data;
        renderOrderDrawer();
      }
    }
  }, 700);
}

registerAdminTab("orders", { panelId: "ordersPanel", onEnter: async (params) => {
  if (params && params.orderId) {
    await detectOrdersSchema();
    openOrderDrawer(String(params.orderId));
  } else {
    await closeOrderDrawer();
  }
  refreshOrderList();
} });

registerAdminDirtyCheck(() => orderDrawerDirty || orderNoteDrafts.size > 0);

onAdminInit((client) => {
  document.getElementById("orderShow").addEventListener("change", (e) => {
    ordersShow = e.target.value;
    resetOrdersPagingAndRefresh();
  });
  let orderSearchDebounce = null;
  document.getElementById("orderSearch").addEventListener("input", (e) => {
    clearTimeout(orderSearchDebounce);
    orderSearchDebounce = setTimeout(() => {
      ordersSearchQuery = e.target.value;
      resetOrdersPagingAndRefresh();
    }, 300);
  });
  document.getElementById("orderList").addEventListener("click", (e) => {
    // Anywhere on the row opens the order; the name is the keyboard target.
    const row = e.target.closest("tr[data-id]");
    if (row) adminNavigate("orders", { orderId: row.dataset.id });
    if (e.target.closest("[data-orders-retry]")) refreshOrderList();
  });
  document.getElementById("ordersPager").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-page]");
    if (!btn || btn.disabled) return;
    ordersPage = Math.max(0, ordersPage + (btn.dataset.page === "next" ? 1 : -1));
    refreshOrderList({ skipCounts: true }).then(() => window.scrollTo(0, 0));
  });
  document.getElementById("orderBackBtn").addEventListener("click", () => adminNavigate("orders"));
  document.getElementById("orderDrawer").addEventListener("click", (e) => {
    const retry = e.target.closest("[data-order-drawer-retry]");
    if (retry) openOrderDrawer(retry.dataset.orderDrawerRetry);
    const thumb = e.target.closest(".order-attachment[href]");
    if (thumb) openOrderPhotoLightbox(e, thumb);
  });

  // Stop listening when the session ends; the next login starts again.
  client.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") {
      ordersRealtimeFailed = false;
      stopOrdersRealtime();
      closeOrderDrawer(true);
    }
  });
});
