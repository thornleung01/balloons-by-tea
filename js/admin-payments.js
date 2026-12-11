/* Payments for one order (needs the Orders v2 SQL; the payment method
   columns come from supabase-migrations/80-payments.sql but are optional).

   Amount, method, date and note, a deposit fill, "Mark paid in full", the
   list of recorded payments and "Undo last payment". Each payment is an
   order_events row (kind 'payment', see js/admin-payments-core.js for the
   format) and orders.amount_paid is the running sum. All money is integer
   cents.

   Exposes window.AdminPayments = { buildPanel, recordPayment }. Uses helpers
   from js/admin-core.js, js/admin-ui.js, js/admin-orders.js and
   js/admin-payments-core.js. */
(function () {
  const Core = window.AdminPaymentsCore;
  if (!Core) return;

  const SETTING_KEYS = ["payment_deposit_percent"];
  const DEFAULT_DEPOSIT_PERCENT = 50;
  let settingsCache = null;

  const $ = (id) => document.getElementById(id);
  const money = (cents) => formatOrderMoney(Core.centsToNumber(cents)) || ORDERS_CURRENCY + "0";

  /* ----- Settings (site_settings) ----- */

  async function loadSettings(force) {
    if (settingsCache && !force) return settingsCache;
    const map = {};
    try {
      const { data, error } = await getSupabaseClient().from("site_settings").select("key,value").in("key", SETTING_KEYS);
      if (!error) (data || []).forEach((r) => { map[r.key] = r.value == null ? "" : String(r.value); });
    } catch (err) { /* defaults below */ }
    settingsCache = map;
    return map;
  }

  async function depositPercent() {
    const s = await loadSettings();
    return Core.percentOrDefault(s.payment_deposit_percent, DEFAULT_DEPOSIT_PERCENT);
  }

  /* ----- Writing a payment ----- */

  function localNoonIso(dateIso) {
    const d = new Date(`${dateIso}T12:00:00`);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }

  /* Re-reads the order's money fields so the new total is based on what is
     in the database now, not on what this page loaded earlier. */
  async function freshMoney(orderId) {
    const { data, error } = await getSupabaseClient().from("orders")
      .select("id,total_amount,amount_paid,deposit_amount,payment_status,status").eq("id", orderId).maybeSingle();
    if (error) return { error };
    if (!data) return { error: { message: "This order no longer exists." } };
    return { row: data };
  }

  /* Updates the order; if payment_method / payment_received_at don't exist
     yet (80-payments.sql not run) it saves again without them. The write only
     succeeds when amount_paid is still what we read, so two people recording
     at once can't overwrite each other. */
  async function writeOrder(orderId, changes, previousPaid) {
    const client = getSupabaseClient();
    const run = (payload) => client.from("orders").update(payload).eq("id", orderId).eq("amount_paid", previousPaid).select();
    let { data, error } = await run(changes);
    if (error && isMissingColumnError(error)) {
      const slim = Object.assign({}, changes);
      delete slim.payment_method;
      delete slim.payment_received_at;
      ({ data, error } = await run(slim));
    }
    if (error) return { error };
    if (!data || !data.length) return { error: { message: "This order changed while you were saving (or your login expired). Reopen it and try again." } };
    return { row: data[0] };
  }

  /* Syncs the open order's fields and header after a payment changed. */
  function syncDrawer(orderId, row) {
    patchLoadedOrder(orderId, row);
    if (!orderDrawerOrder || String(orderDrawerOrder.id) !== String(orderId)) return;
    const deposit = $("odDeposit");
    if (deposit && row.deposit_amount !== undefined) deposit.value = moneyInputValue(row.deposit_amount);
    renderOrderDrawerHeader();
    loadOrderTimeline(orderDrawerOrder);
  }

  /* opts: { amountCents, method, date (YYYY-MM-DD), note, setDeposit }.
     Resolves { ok, row, timelineError } or { ok: false, error }. */
  async function recordPayment(orderId, opts) {
    const amount = opts.amountCents;
    if (!amount || amount <= 0) return { ok: false, error: { message: "Enter an amount above zero." } };
    const method = Core.METHODS[opts.method] ? opts.method : "other";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(opts.date || "") ? opts.date : ordersTodayIso();
    const fresh = await freshMoney(orderId);
    if (fresh.error) return { ok: false, error: fresh.error };
    const c = Core.orderCents(fresh.row);
    const newPaid = c.paid + amount;
    const changes = {
      amount_paid: Core.centsToNumber(newPaid),
      payment_status: Core.paymentStatusFor(newPaid, c.total),
      payment_method: method,
      payment_received_at: localNoonIso(date)
    };
    if (opts.setDeposit && c.deposit === null) changes.deposit_amount = Core.centsToNumber(amount);
    const saved = await writeOrder(orderId, changes, fresh.row.amount_paid);
    if (saved.error) return { ok: false, error: saved.error };
    const err = await logOrderEvent(orderId, {
      kind: "payment",
      from_value: `received:${method}:${date}`,
      to_value: (amount / 100).toFixed(2),
      note: String(opts.note || "").trim().slice(0, 500)
    });
    syncDrawer(orderId, saved.row);
    return { ok: true, row: saved.row, timelineError: err && !isMissingTableError(err, "order_events") ? err : null, timelineMissing: Boolean(err) };
  }

  async function fetchPaymentEvents(orderIds) {
    const ids = [].concat(orderIds);
    const { data, error } = await getSupabaseClient().from("order_events").select("*")
      .in("order_id", ids).eq("kind", "payment").order("created_at", { ascending: true }).limit(500);
    if (error) return { error, events: [] };
    return { events: (data || []).filter(Core.isPaymentEvent) };
  }

  /* Reverses the order's most recent recorded payment. */
  async function undoLastPayment(orderId, payment) {
    const fresh = await freshMoney(orderId);
    if (fresh.error) return { ok: false, error: fresh.error };
    const c = Core.orderCents(fresh.row);
    const newPaid = Math.max(0, c.paid - payment.amountCents);
    const changes = { amount_paid: Core.centsToNumber(newPaid), payment_status: Core.paymentStatusFor(newPaid, c.total) };
    // Earlier payments that are still in force decide the method / date shown.
    const { events } = await fetchPaymentEvents(orderId);
    const remaining = Core.parsePaymentEvents(events).active.filter((p) => String(p.id) !== String(payment.id));
    const prev = remaining[remaining.length - 1];
    changes.payment_method = prev ? prev.method : null;
    changes.payment_received_at = prev && prev.date ? localNoonIso(prev.date) : null;
    const saved = await writeOrder(orderId, changes, fresh.row.amount_paid);
    if (saved.error) return { ok: false, error: saved.error };
    const err = await logOrderEvent(orderId, {
      kind: "payment",
      from_value: `reversed:${payment.id}`,
      to_value: (payment.amountCents / 100).toFixed(2),
      note: `Reversed the ${Core.methodLabel(payment.method).toLowerCase()} payment from ${payment.date || "an earlier date"}`
    });
    syncDrawer(orderId, saved.row);
    return { ok: true, row: saved.row, timelineError: err };
  }

  /* ----- Drawer panel ----- */

  function overpayText(order, amountCents) {
    const balance = Core.balanceCents(order);
    if (balance === null || amountCents === null || amountCents <= balance) return "";
    const over = amountCents - balance;
    return balance === 0
      ? `Nothing is owing on this order. This would leave it ${money(over)} overpaid.`
      : `This is ${money(over)} more than the balance of ${money(balance)}.`;
  }

  function buildPanel(section, order) {
    const id = String(order.id);
    const uid = `pay-${id}`;
    const wrap = document.createElement("div");
    wrap.className = "pay-panel";
    wrap.innerHTML = `
      <p class="pay-summary" data-pay-summary></p>
      <p><button type="button" class="btn" data-pay-quick="balance">Mark paid in full</button></p>
      <form class="pay-form" novalidate>
        <div class="inline-fields">
          <label for="${uid}-amount">Amount (${ORDERS_CURRENCY})<input type="number" inputmode="decimal" min="0" step="0.01" id="${uid}-amount" class="pay-amount" placeholder="0.00"/></label>
          <label for="${uid}-method">Method
            <select id="${uid}-method" class="pay-method">
              <option value="etransfer">E-transfer</option>
              <option value="cash">Cash</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label for="${uid}-date">Date received<input type="date" id="${uid}-date" class="pay-date" value="${escapeHtml(ordersTodayIso())}"/></label>
          <label for="${uid}-note">Note (optional)<input type="text" id="${uid}-note" class="pay-note" maxlength="300" placeholder="e.g. second half"/></label>
          <button type="submit" class="btn btn-primary" data-pay-submit>Record payment</button>
        </div>
        <p><button type="button" class="link" data-pay-quick="deposit">Fill in the deposit</button></p>
        <p class="pay-warning a-inline-error" data-pay-warning role="status" aria-live="polite" hidden></p>
        <span class="form-status" data-pay-status role="status" aria-live="polite"></span>
      </form>
      <div class="pay-history" data-pay-history></div>`;
    section.appendChild(wrap);

    const form = wrap.querySelector("form");
    const amountEl = wrap.querySelector(".pay-amount");
    const methodEl = wrap.querySelector(".pay-method");
    const dateEl = wrap.querySelector(".pay-date");
    const noteEl = wrap.querySelector(".pay-note");
    const warnEl = wrap.querySelector("[data-pay-warning]");
    const statusEl = wrap.querySelector("[data-pay-status]");
    const submitBtn = wrap.querySelector("[data-pay-submit]");
    const quickBtns = wrap.querySelectorAll("[data-pay-quick]");
    let shortcut = "";
    let percent = DEFAULT_DEPOSIT_PERCENT;

    const current = () => (orderDrawerOrder && String(orderDrawerOrder.id) === id ? orderDrawerOrder : order);
    const setStatus = (text, kind) => { statusEl.textContent = text; statusEl.className = "form-status" + (kind ? " " + kind : ""); };

    const refreshSummary = () => {
      const o = current();
      const c = Core.orderCents(o);
      const summary = wrap.querySelector("[data-pay-summary]");
      if (c.total === null) {
        summary.textContent = `No price set yet. Paid so far ${money(c.paid)}.`;
      } else {
        summary.textContent = `${money(c.paid)} of ${money(c.total)}. ${c.paid >= c.total ? "Paid in full." : `${money(c.total - c.paid)} still owing.`}`;
      }
      quickBtns.forEach((b) => {
        b.disabled = c.total === null;
        b.title = c.total === null ? "Set the price first" : "";
      });
      const dep = wrap.querySelector('[data-pay-quick="deposit"]');
      dep.textContent = `Fill in the ${percent}% deposit`;
    };
    const refreshWarning = () => {
      const text = overpayText(current(), Core.toCents(amountEl.value));
      warnEl.hidden = !text;
      warnEl.textContent = text;
    };
    refreshSummary();
    depositPercent().then((p) => { percent = p; refreshSummary(); });

    amountEl.addEventListener("input", () => { shortcut = ""; refreshWarning(); });

    quickBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const c = Core.orderCents(current());
        if (c.total === null) return;
        const balance = Math.max(0, c.total - c.paid);
        if (btn.dataset.payQuick === "deposit") {
          const cents = Math.max(0, Core.depositCents(c.total, percent) - c.paid);
          if (cents === 0) { setStatus(`The ${percent}% deposit is already covered.`, ""); return; }
          amountEl.value = (cents / 100).toFixed(2);
          shortcut = "deposit";
          setStatus("Check the amount, then press Record payment.", "");
          refreshWarning();
          submitBtn.focus();
          return;
        }
        if (balance === 0) { setStatus("Nothing is owing on this order.", ""); return; }
        if (!(await adminConfirm({ title: "Mark paid in full?", message: `This records ${money(balance)} as received (${Core.methodLabel(methodEl.value).toLowerCase()}).`, confirmLabel: "Mark paid" }))) return;
        amountEl.value = (balance / 100).toFixed(2);
        shortcut = "";
        form.requestSubmit();
      });
    });


    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const cents = Core.toCents(amountEl.value);
      if (!cents || cents <= 0) { setStatus("Enter an amount above zero.", "error"); amountEl.focus(); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateEl.value)) { setStatus("Pick the date the money arrived.", "error"); dateEl.focus(); return; }
      const over = overpayText(current(), cents);
      if (over) {
        const ok = await adminConfirm({ title: "Record more than is owing?", message: `${over} Record it anyway?`, confirmLabel: "Record anyway", danger: true });
        if (!ok) return;
      }
      submitBtn.disabled = true;
      setStatus("Saving...", "");
      const res = await recordPayment(id, { amountCents: cents, method: methodEl.value, date: dateEl.value, note: noteEl.value, setDeposit: shortcut === "deposit" });
      submitBtn.disabled = false;
      if (!res.ok) { setStatus("Couldn't save: " + res.error.message, "error"); return; }
      adminToast(`Recorded ${money(cents)} ${Core.methodLabel(methodEl.value).toLowerCase()}.`, { kind: "success" });
      if (res.timelineMissing) adminToast("The payment is saved, but it couldn't be added to the timeline, so it can't be undone from here.", { kind: "error" });
      if (!$(`${uid}-amount`)) return; // drawer closed while saving
      amountEl.value = "";
      noteEl.value = "";
      shortcut = "";
      setStatus("Saved", "success");
      refreshSummary();
      refreshWarning();
      loadHistory();
      refreshOrderList({ skipCounts: false });
    });

    /* Recorded payments + undo. */
    const historyEl = wrap.querySelector("[data-pay-history]");
    async function loadHistory() {
      historyEl.innerHTML = `<span class="a-skeleton a-skeleton--line pay-skel" aria-hidden="true"></span>`;
      const { events, error } = await fetchPaymentEvents(id);
      if (!historyEl.isConnected) return;
      if (error) {
        historyEl.innerHTML = isMissingTableError(error, "order_events")
          ? `<p class="field-note">Payment history needs the Orders v2 SQL.</p>`
          : `<p class="a-inline-error" role="alert">Couldn't load recorded payments: ${escapeHtml(error.message)}</p>`;
        return;
      }
      const parsed = Core.parsePaymentEvents(events);
      if (!parsed.payments.length) {
        historyEl.innerHTML = `<p class="field-note">No payments recorded here yet.</p>`;
        return;
      }
      historyEl.innerHTML = `<h4 class="pay-history-title">Recorded payments</h4>
        <ul class="pay-list">${parsed.payments.slice().reverse().map((p) => `
          <li class="pay-item${p.reversed ? " is-reversed" : ""}">
            <span class="pay-item-main"><strong>${escapeHtml(money(p.amountCents))}</strong> ${escapeHtml(Core.methodLabel(p.method))}${p.date ? `, ${escapeHtml(p.date)}` : ""}${p.note ? ` <span class="pay-item-note">${escapeHtml(p.note)}</span>` : ""}</span>
            ${p.reversed ? `<span class="a-badge a-badge--neutral a-badge--outline">Reversed</span>` : ""}
          </li>`).join("")}</ul>
        ${parsed.last ? `<button type="button" class="btn" data-pay-undo>Undo last payment</button>` : ""}`;
      const undo = historyEl.querySelector("[data-pay-undo]");
      if (undo) undo.addEventListener("click", async () => {
        const last = parsed.last;
        const ok = await adminConfirm({
          title: "Undo the last payment?",
          message: `This takes ${money(last.amountCents)} (${Core.methodLabel(last.method).toLowerCase()}${last.date ? `, ${last.date}` : ""}) off what has been paid. It stays in the history as reversed.`,
          confirmLabel: "Undo payment", danger: true
        });
        if (!ok) return;
        undo.disabled = true;
        const res = await undoLastPayment(id, last);
        if (!res.ok) { undo.disabled = false; setStatus("Couldn't undo: " + res.error.message, "error"); return; }
        adminToast("Payment reversed.", { kind: "success" });
        if (!$(`${uid}-amount`)) return;
        setStatus("", "");
        refreshSummary();
        refreshWarning();
        loadHistory();
        refreshOrderList();
      });
    }
    loadHistory();
  }

  window.AdminPayments = { buildPanel, recordPayment };
})();
