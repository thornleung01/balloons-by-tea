/* Payments for the admin Orders tab (needs the Orders v2 SQL; the payment
   reference and payment method columns come from
   supabase-migrations/80-payments.sql but are optional here).

   - "Record payment" panel in the order drawer: amount, method, date, note,
     quick fills (Deposit N%, Balance received, Paid in full cash), an
     over-payment warning, the list of recorded payments and "Undo last
     payment". Each payment is an order_events row (kind 'payment', see
     js/admin-payments-core.js for the format) and orders.amount_paid is the
     running sum. All money is integer cents.
   - "Awaiting payment" extras on list rows (days until the event, a
     Record payment button).
   - "Match e-transfers": paste text from the bank, find payment references
     and amounts, propose matches. Nothing is saved without a click.

   Exposes window.AdminPayments = { buildPanel, rowExtras, openRecord,
   recordPayment, loadSettings }. Uses helpers from js/admin-core.js,
   js/admin-ui.js, js/admin-orders.js and js/admin-payments-core.js. */
(function () {
  const Core = window.AdminPaymentsCore;
  if (!Core) return;

  const SETTING_KEYS = ["payment_deposit_percent", "payment_etransfer_email", "payment_instructions", "quote_followup_days"];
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

  /* Syncs the open drawer's editors and header after a payment changed. */
  function syncDrawer(orderId, row) {
    patchLoadedOrder(orderId, row);
    if (!orderDrawerOrder || String(orderDrawerOrder.id) !== String(orderId)) return;
    const paid = $("odPaid");
    const status = $("odPayStatus");
    const deposit = $("odDeposit");
    if (paid) paid.value = moneyInputValue(row.amount_paid) || "0";
    if (status && row.payment_status) status.value = row.payment_status;
    if (deposit && row.deposit_amount !== undefined) deposit.value = moneyInputValue(row.deposit_amount);
    updateDrawerBalance();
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
      <div class="pay-quick" role="group" aria-label="Quick amounts">
        <button type="button" class="orders-export-btn" data-pay-quick="deposit">Deposit</button>
        <button type="button" class="orders-export-btn" data-pay-quick="balance">Balance received</button>
        <button type="button" class="orders-export-btn" data-pay-quick="cash">Paid in full (cash)</button>
      </div>
      <form class="pay-form" novalidate>
        <div class="order-money-grid">
          <label for="${uid}-amount">Amount<span class="order-money-field"><span aria-hidden="true">${ORDERS_CURRENCY}</span><input type="number" inputmode="decimal" min="0" step="0.01" id="${uid}-amount" class="pay-amount" placeholder="0.00"/></span></label>
          <label for="${uid}-method">Method
            <select id="${uid}-method" class="pay-method">
              <option value="etransfer">E-transfer</option>
              <option value="cash">Cash</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label for="${uid}-date">Date received<input type="date" id="${uid}-date" class="pay-date" value="${escapeHtml(ordersTodayIso())}"/></label>
          <label for="${uid}-note">Note (optional)<input type="text" id="${uid}-note" class="pay-note" maxlength="300" placeholder="e.g. second half"/></label>
        </div>
        <p class="pay-warning a-inline-error" data-pay-warning role="status" aria-live="polite" hidden></p>
        <div class="order-drawer-actions">
          <button type="submit" class="btn btn-primary order-drawer-save" data-pay-submit>Record payment</button>
          <button type="button" class="orders-export-btn" data-pay-instructions>Send payment instructions</button>
          <span class="form-status" data-pay-status role="status" aria-live="polite"></span>
        </div>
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
        summary.textContent = `No total yet. Paid so far ${money(c.paid)}. Set the order total above to see the balance.`;
      } else {
        summary.textContent = `Paid ${money(c.paid)} of ${money(c.total)}. Balance ${money(Math.max(0, c.total - c.paid))}.`;
      }
      quickBtns.forEach((b) => {
        b.disabled = c.total === null;
        b.title = c.total === null ? "No total yet" : "";
      });
      const dep = wrap.querySelector('[data-pay-quick="deposit"]');
      dep.textContent = `Deposit ${percent}%`;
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
      btn.addEventListener("click", () => {
        const o = current();
        const c = Core.orderCents(o);
        if (c.total === null) return;
        const balance = Math.max(0, c.total - c.paid);
        const kind = btn.dataset.payQuick;
        let cents;
        if (kind === "deposit") {
          const target = Core.depositCents(c.total, percent);
          cents = Math.max(0, target - c.paid);
          if (cents === 0) { setStatus(`The ${percent}% deposit is already covered.`, ""); return; }
          shortcut = "deposit";
        } else {
          cents = balance;
          if (cents === 0) { setStatus("Nothing is owing on this order.", ""); return; }
          shortcut = "";
        }
        amountEl.value = (cents / 100).toFixed(2);
        if (kind === "cash") methodEl.value = "cash";
        else if (methodEl.value === "cash") methodEl.value = "etransfer";
        if (kind === "deposit") shortcut = "deposit";
        setStatus("Check the amount, then press Record payment.", "");
        refreshWarning();
        submitBtn.focus();
      });
    });

    wrap.querySelector("[data-pay-instructions]").addEventListener("click", () => {
      if (window.AdminOrderMessages) window.AdminOrderMessages.chooseTemplate("payment");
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
        historyEl.innerHTML = `<p class="field-note">No payments recorded here yet. Amounts you type in the figures above are not listed.</p>`;
        return;
      }
      historyEl.innerHTML = `<h4 class="pay-history-title">Recorded payments</h4>
        <ul class="pay-list">${parsed.payments.slice().reverse().map((p) => `
          <li class="pay-item${p.reversed ? " is-reversed" : ""}">
            <span class="pay-item-main"><strong>${escapeHtml(money(p.amountCents))}</strong> ${escapeHtml(Core.methodLabel(p.method))}${p.date ? `, ${escapeHtml(p.date)}` : ""}${p.note ? ` <span class="pay-item-note">${escapeHtml(p.note)}</span>` : ""}</span>
            ${p.reversed ? `<span class="a-badge a-badge--neutral a-badge--outline order-badge">Reversed</span>` : ""}
          </li>`).join("")}</ul>
        ${parsed.last ? `<button type="button" class="orders-export-btn" data-pay-undo>Undo last payment</button>` : ""}`;
      const undo = historyEl.querySelector("[data-pay-undo]");
      if (undo) undo.addEventListener("click", async () => {
        const last = parsed.last;
        const ok = await adminConfirm({
          title: "Undo the last payment?",
          message: `This takes ${money(last.amountCents)} (${Core.methodLabel(last.method).toLowerCase()}${last.date ? `, ${last.date}` : ""}) off what has been paid. It stays in the timeline as reversed.`,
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

  /* ----- "Awaiting payment" list rows ----- */

  function rowExtras(order) {
    if (typeof ordersPaymentFilter === "undefined" || ordersPaymentFilter !== "awaiting") return "";
    const days = Core.daysUntil(orderEventIso(order), ordersTodayIso());
    const label = Core.daysUntilLabel(days);
    const tone = Core.eventUrgency(days);
    const badge = label ? `<span class="a-badge ${tone ? `a-badge--${tone}` : "a-badge--neutral"} order-badge">${escapeHtml(label)}</span>` : "";
    return `${badge}<button type="button" class="orders-link-btn order-row-pay" data-record-pay="${escapeHtml(String(order.id))}">Record payment</button>`;
  }

  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 80));
    }
    return null;
  }

  /* Opens the order and puts the cursor in the amount box. */
  async function openRecord(orderId, opener) {
    // The drawer renders from the loaded row first and again once the fresh
    // row arrives; wait for the second render before touching the form.
    await openOrderDrawer(String(orderId), opener);
    const input = await waitFor(() => {
      const el = document.querySelector("#orderDrawerRecordPay .pay-amount");
      return el && orderDrawerOrder && String(orderDrawerOrder.id) === String(orderId) ? el : null;
    }, 4000);
    if (!input) return;
    const o = orderDrawerOrder;
    const balance = Core.balanceCents(o);
    if (balance) input.value = (balance / 100).toFixed(2);
    input.scrollIntoView({ block: "center", behavior: "smooth" });
    input.focus({ preventScroll: true });
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  /* ----- Match e-transfers ----- */

  const matchState = { matches: [], unmatched: [] };

  function matchItemHtml(m, i) {
    const o = m.order;
    const balance = m.balanceCents;
    const amountVal = m.amountCents === null ? "" : (m.amountCents / 100).toFixed(2);
    const checked = !m.warnings.length && m.amountCents !== null;
    return `<li class="pay-match" data-match="${i}">
      <label class="pay-match-pick">
        <input type="checkbox" ${checked ? "checked" : ""} aria-label="Record this payment for ${escapeHtml(o.name || "customer")}"/>
        <span class="pay-match-main">
          <strong>${escapeHtml(o.name || "(no name)")}</strong>
          <span class="order-row-ref">${escapeHtml(m.code)}</span>
          ${balance === null ? `<span class="a-badge a-badge--neutral order-badge">No total yet</span>` : `<span class="a-badge a-badge--status-balance order-badge">Balance ${escapeHtml(money(balance))}</span>`}
        </span>
      </label>
      <label class="pay-match-amount">Amount<span class="order-money-field"><span aria-hidden="true">${ORDERS_CURRENCY}</span><input type="number" inputmode="decimal" min="0" step="0.01" value="${escapeHtml(amountVal)}" data-match-amount/></span></label>
      <button type="button" class="orders-export-btn" data-match-record>Record</button>
      ${m.warnings.length ? `<ul class="pay-match-warn">${m.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>` : ""}
      <span class="form-status" data-match-status role="status" aria-live="polite"></span>
      <p class="pay-match-text">${escapeHtml(m.entry.text)}</p>
    </li>`;
  }

  async function findMatches(root) {
    const text = root.querySelector("[data-match-text]").value;
    const out = root.querySelector("[data-match-results]");
    const entries = Core.parsePasted(text);
    if (!entries.length) {
      out.innerHTML = `<div class="a-empty pay-empty"><p class="a-empty-title">${text.trim() ? "No references or amounts found" : "Nothing pasted yet"}</p><p class="a-empty-text">${text.trim() ? "Look for lines that contain a reference like BT-7K3Q9 or a dollar amount." : "Paste lines from your bank or e-transfer emails above, then press Find matches."}</p></div>`;
      return;
    }
    out.innerHTML = `<div role="status"><span class="a-visually-hidden">Looking up orders</span><span class="a-skeleton a-skeleton--block"></span></div>`;
    const codes = Array.from(new Set(entries.flatMap((e) => [e.code, e.alt]).filter(Boolean)));
    let orders = [];
    if (codes.length) {
      const { data, error } = await getSupabaseClient().from("orders")
        .select("id,name,status,payment_reference,total_amount,amount_paid,deposit_amount,payment_status")
        .in("payment_reference", codes);
      if (error) {
        out.innerHTML = isMissingColumnError(error, "payment_reference")
          ? `<p class="orders-notice">Matching by reference needs supabase-migrations/80-payments.sql, ${escapeHtml(ORDERS_SQL_HINT)}.</p>`
          : `<div class="a-panel-error" role="alert"><h3 class="a-panel-error-title">Couldn't look up the orders</h3><p class="a-panel-error-text">${escapeHtml(error.message)}</p></div>`;
        return;
      }
      orders = data || [];
    }
    const res = Core.matchEntries(entries, orders);
    // Same amount already recorded for that order on the same day?
    if (res.matches.length) {
      const { events } = await fetchPaymentEvents(Array.from(new Set(res.matches.map((m) => m.order.id))));
      const today = ordersTodayIso();
      res.matches.forEach((m) => {
        const prior = Core.parsePaymentEvents(events.filter((ev) => String(ev.order_id) === String(m.order.id))).active;
        if (m.amountCents !== null && prior.some((p) => p.amountCents === m.amountCents && p.date === today)) m.warnings.push("A payment of this amount was already recorded today.");
      });
    }
    matchState.matches = res.matches;
    matchState.unmatched = res.unmatched;
    const readyCount = res.matches.filter((m) => !m.warnings.length && m.amountCents !== null).length;
    out.innerHTML = `
      ${res.matches.length ? `
        <h4 class="pay-match-title">Matched to an order (${res.matches.length})</h4>
        <p class="field-note">Rows with a warning are not ticked. Check the amount, tick the ones you want, then record.</p>
        <ul class="pay-match-list">${res.matches.map(matchItemHtml).join("")}</ul>
        <div class="order-drawer-actions">
          <button type="button" class="btn btn-primary order-drawer-save" data-match-record-all>Record ticked payments</button>
          <span class="form-status" data-match-all-status role="status" aria-live="polite">${readyCount} ready to record</span>
        </div>` : `<p class="field-note">No pasted line carries a reference that belongs to an order.</p>`}
      ${res.unmatched.length ? `
        <h4 class="pay-match-title">Not matched (${res.unmatched.length})</h4>
        <ul class="pay-unmatched">${res.unmatched.map((e) => `<li>
          <span class="pay-unmatched-text">${escapeHtml(e.text)}</span>
          <span class="a-badge a-badge--neutral order-badge">${e.code ? escapeHtml(e.code) + " not found" : "No reference"}</span>
          ${e.amountCents !== null ? `<span class="pay-unmatched-amount">${escapeHtml(money(e.amountCents))}</span>` : ""}
        </li>`).join("")}</ul>
        <p class="field-note">Find these orders by name in the list below and use Record payment in the order.</p>` : ""}`;
  }

  function matchRowAmount(li) {
    return Core.toCents(li.querySelector("[data-match-amount]").value);
  }

  async function recordMatchRow(li, date) {
    const m = matchState.matches[Number(li.dataset.match)];
    const status = li.querySelector("[data-match-status]");
    const btn = li.querySelector("[data-match-record]");
    const cents = matchRowAmount(li);
    if (!cents || cents <= 0) { status.textContent = "Enter an amount."; status.className = "form-status error"; return false; }
    btn.disabled = true;
    status.textContent = "Saving...";
    status.className = "form-status";
    const res = await recordPayment(m.order.id, { amountCents: cents, method: "etransfer", date, note: `Matched from pasted text (${m.code})` });
    if (!res.ok) {
      btn.disabled = false;
      status.textContent = "Couldn't save: " + res.error.message;
      status.className = "form-status error";
      return false;
    }
    li.classList.add("is-done");
    li.querySelector('input[type="checkbox"]').checked = false;
    li.querySelector('input[type="checkbox"]').disabled = true;
    btn.textContent = "Recorded";
    status.textContent = `Recorded ${money(cents)}`;
    status.className = "form-status success";
    m.order.amount_paid = res.row.amount_paid;
    return true;
  }

  function wireMatchTool(root) {
    root.querySelector("[data-match-find]").addEventListener("click", () => findMatches(root));
    root.querySelector("[data-match-clear]").addEventListener("click", () => {
      root.querySelector("[data-match-text]").value = "";
      root.querySelector("[data-match-results]").innerHTML = "";
      matchState.matches = [];
      matchState.unmatched = [];
      root.querySelector("[data-match-text]").focus();
    });
    const results = root.querySelector("[data-match-results]");
    const dateEl = root.querySelector("[data-match-date]");
    results.addEventListener("click", async (e) => {
      const one = e.target.closest("[data-match-record]");
      const all = e.target.closest("[data-match-record-all]");
      if (one) {
        const li = one.closest("[data-match]");
        const m = matchState.matches[Number(li.dataset.match)];
        const cents = matchRowAmount(li);
        const over = overpayText(m.order, cents);
        if (over && !(await adminConfirm({ title: "Record more than is owing?", message: `${over} Record it anyway?`, confirmLabel: "Record anyway", danger: true }))) return;
        if (await recordMatchRow(li, dateEl.value || ordersTodayIso())) refreshOrderList();
      }
      if (all) {
        const rows = Array.from(results.querySelectorAll("[data-match]")).filter((li) => li.querySelector('input[type="checkbox"]').checked && !li.classList.contains("is-done"));
        const status = results.querySelector("[data-match-all-status]");
        if (!rows.length) { status.textContent = "Tick at least one payment."; status.className = "form-status error"; return; }
        const lines = rows.map((li) => {
          const m = matchState.matches[Number(li.dataset.match)];
          return `${m.order.name || "Customer"} (${m.code}): ${money(matchRowAmount(li) || 0)}`;
        });
        const overs = rows.filter((li) => overpayText(matchState.matches[Number(li.dataset.match)].order, matchRowAmount(li)));
        const ok = await adminConfirm({
          title: `Record ${rows.length} payment${rows.length === 1 ? "" : "s"}?`,
          message: `${lines.join("\n")}${overs.length ? `\n\n${overs.length} of these are more than the balance owing.` : ""}`,
          confirmLabel: "Record payments", danger: overs.length > 0
        });
        if (!ok) return;
        all.disabled = true;
        let done = 0;
        for (const li of rows) { if (await recordMatchRow(li, dateEl.value || ordersTodayIso())) done++; }
        all.disabled = false;
        status.textContent = `Recorded ${done} of ${rows.length}.`;
        status.className = "form-status " + (done === rows.length ? "success" : "error");
        refreshOrderList();
      }
    });
  }

  function renderMatchTool() {
    const root = $("ordersMatchTool");
    if (!root || root.dataset.ready) return;
    root.dataset.ready = "1";
    root.innerHTML = `
      <h3 class="pay-match-heading">Match e-transfers</h3>
      <p class="field-note">Paste lines from your bank or e-transfer emails. Payment references like BT-7K3Q9 are found and matched to orders. Nothing is saved until you press Record.</p>
      <label class="pay-match-label" for="payMatchText">Pasted text</label>
      <textarea id="payMatchText" class="order-admin-notes-input pay-match-text-input" rows="6" data-match-text spellcheck="false" placeholder="Jamie sent you $60.00. Message: BT-7K3Q9"></textarea>
      <div class="order-drawer-actions">
        <button type="button" class="btn btn-primary order-drawer-save" data-match-find>Find matches</button>
        <button type="button" class="orders-export-btn" data-match-clear>Clear</button>
        <label class="pay-match-date">Date received <input type="date" data-match-date value="${escapeHtml(ordersTodayIso())}"/></label>
      </div>
      <div data-match-results aria-live="polite"></div>`;
    wireMatchTool(root);
  }

  function toggleMatchTool() {
    const root = $("ordersMatchTool");
    const btn = $("ordersMatchBtn");
    if (!root || !btn) return;
    renderMatchTool();
    root.hidden = !root.hidden;
    btn.setAttribute("aria-expanded", String(!root.hidden));
    if (!root.hidden) {
      const t = root.querySelector("[data-match-text]");
      if (t) { t.scrollIntoView({ block: "nearest" }); t.focus({ preventScroll: true }); }
    }
  }

  onAdminInit(() => {
    const btn = $("ordersMatchBtn");
    if (btn) btn.addEventListener("click", toggleMatchTool);
    const list = $("orderList");
    if (list) {
      list.addEventListener("click", (e) => {
        const pay = e.target.closest("[data-record-pay]");
        if (pay) openRecord(pay.dataset.recordPay, pay);
      });
    }
  });

  window.AdminPayments = { buildPanel, rowExtras, openRecord, recordPayment, loadSettings };
})();
