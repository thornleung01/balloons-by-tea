/* Message templates for the admin Orders tab: Quote, Confirmation,
   Reminder and Thank-you. The owner edits them in the "Message templates"
   box at the bottom of the Orders tab; they're stored in site_settings
   (keys msg_template_quote / _confirmation / _reminder / _thankyou, plus
   msg_business_name). site_settings is publicly readable, so templates
   must not contain anything private — they're the same words customers
   receive anyway.

   In an order's drawer the owner picks a template, can tweak the filled-in
   text, then opens WhatsApp, opens their email app, or copies it. Each
   send is recorded in the order's timeline (order_events, kind 'message').

   Placeholders: {name} (first name), {full_name}, {date}, {time}, {items},
   {total}, {deposit}, {balance}, {ref}, {business}, {link} (the customer's
   order page; a line containing it is dropped when the order has no link).

   Exposes window.AdminOrderMessages = { buildPanel, renderEditor,
   templateLabel, fillTemplate }. Uses helpers from js/admin-core.js and
   js/admin-orders.js. */
(function () {
  const TEMPLATES = [
    {
      key: "quote",
      label: "Quote",
      subject: "Your balloon quote from {business}",
      text: "Hi {name}! Thank you for reaching out to {business}.\n\nHere's your quote for {date}:\n{items}\n\nTotal: {total}\nA deposit of {deposit} holds your date.\n\nLet us know if you'd like to go ahead, or if you'd like any changes!"
    },
    {
      key: "confirmation",
      label: "Confirmation",
      subject: "Your order {ref} is confirmed",
      text: "Hi {name}, your balloon order {ref} with {business} is confirmed for {date}, {time}.\n\n{items}\n\nTotal: {total}\nBalance due: {balance}\n\nTrack your order: {link}\n\nThank you, we can't wait!"
    },
    {
      key: "reminder",
      label: "Reminder (event is tomorrow)",
      subject: "See you tomorrow!",
      text: "Hi {name}! Just a friendly reminder that your balloons from {business} are booked for tomorrow, {date}, {time}.\n\nBalance due: {balance}\n\nReply here if anything has changed. See you soon!"
    },
    {
      key: "thankyou",
      label: "Thank you + review request",
      subject: "Thank you from {business}",
      text: "Hi {name}, thank you so much for choosing {business}! We hope you loved your balloons.\n\nIf you have a minute, a quick review would mean the world to us: {review_link}\n\nPhotos from the day are always welcome too!"
    }
  ];
  // Payments migration area (js/admin-payments.js): payment instructions and
  // the quote follow-up reminder reuse the same send flow.
  TEMPLATES.push(
    {
      key: "payment",
      label: "Payment instructions",
      subject: "Payment details for your order {ref}",
      text: "Hi {name}! Here is how to pay for your balloons from {business}.\n\nSend {amount} by e-transfer to {etransfer_email}.\nPlease put this reference in the e-transfer message: {reference}\n\nOrder total: {total}\nBalance after this payment: {balance_after}\n\nThank you! Let us know once it is sent."
    },
    {
      key: "followup",
      label: "Quote follow-up",
      subject: "Checking in on your balloon quote",
      text: "Hi {name}! Just checking in on the quote we sent for {date} ({total}). Do you have any questions, or would you like anything changed?\n\nWe'd love to hold your date. Just reply here and we'll take care of the rest."
    }
  );
  const BUSINESS_KEY = "msg_business_name";
  const DEFAULT_BUSINESS = "Balloons by Tea";
  const settingKey = (key) => `msg_template_${key}`;
  // Settings > Reviews (js/admin-reviews-settings.js). Read-only here: it fills {review_link}.
  const REVIEW_URL_KEY = "review_google_url";
  const ALL_KEYS = [BUSINESS_KEY, ...TEMPLATES.map((t) => settingKey(t.key))];
  // Read-only here: edited in Settings, Payments (js/admin-payments-settings.js). The e-transfer email fills {etransfer_email}.
  const PAYMENT_SETTING_KEYS = ["payment_etransfer_email", "payment_instructions"];
  const LOAD_KEYS = [...ALL_KEYS, REVIEW_URL_KEY, ...PAYMENT_SETTING_KEYS];

  // Chips in the template editor (insert at the cursor).
  const PLACEHOLDERS = [
    { key: "name", hint: "Customer's first name" },
    { key: "full_name", hint: "Customer's full name" },
    { key: "date", hint: "Event date" },
    { key: "time", hint: "Event time" },
    { key: "items", hint: "Items ordered" },
    { key: "colours", hint: "Balloon colours chosen" },
    { key: "total", hint: "Order total" },
    { key: "deposit", hint: "Deposit amount" },
    { key: "balance", hint: "Balance still due" },
    { key: "ref", hint: "Order reference" },
    { key: "business", hint: "Your business name" },
    { key: "review_link", hint: "Your Google review link (Settings > Reviews). Left out if not set" },
    { key: "link", hint: "Link to the customer's order page" }
,
    { key: "reference", hint: "E-transfer payment reference, like BT-7K3Q9" },
    { key: "amount", hint: "Amount to pay now (deposit, or the balance)" },
    { key: "etransfer_email", hint: "Your e-transfer email (Settings, Payments)" },
    { key: "balance_after", hint: "Balance left after paying the amount" }
  ];

  // A made-up order for the editor's live preview.
  function sampleOrder() {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return {
      name: "Jamie Rivera", kind: "checkout", status: "quoted",
      event_on: ordersLocalIso(d), event_time: "14:00",
      items: [{ name: "Pastel balloon arch", qty: 1 }, { name: "Number balloons", qty: 2 }],
      total_amount: 240, deposit_amount: 60, amount_paid: 60,
      summary: "Ref: AUR-SAMPLE", public_token: "sample-link", payment_reference: "BT-7K3Q9"
    };
  }

  // { id, key }: the next drawer opened for this order starts on this template.
  let requestedTemplate = null;
  function requestTemplate(orderId, key) { requestedTemplate = { id: orderId, key, at: Date.now() }; }
  function chooseTemplate(key) {
    const sec = document.getElementById("orderDrawerMessages");
    if (sec && sec._msgChoose) sec._msgChoose(key);
  }

  let saved = null; // key -> value from site_settings, once loaded
  let loading = null;

  function loadSaved(force) {
    if (saved && !force) return Promise.resolve(saved);
    if (loading && !force) return loading;
    loading = getSupabaseClient().from("site_settings").select("key,value").in("key", LOAD_KEYS).then(({ data, error }) => {
      loading = null;
      const map = {};
      if (!error) (data || []).forEach((r) => { map[r.key] = r.value == null ? "" : String(r.value); });
      saved = map;
      return { map, error };
    }).then((res) => (res.error ? Promise.reject(res.error) : res.map)).catch((err) => {
      saved = saved || {};
      console.warn("[Orders] Couldn't load message templates; using the defaults.", err);
      return saved;
    });
    return loading;
  }

  function templateText(key) {
    const t = TEMPLATES.find((x) => x.key === key);
    const custom = saved && saved[settingKey(key)];
    if (custom && custom.trim()) return custom;
    return t ? t.text : "";
  }

  function businessName() {
    const v = saved && saved[BUSINESS_KEY];
    return v && v.trim() ? v.trim() : DEFAULT_BUSINESS;
  }

  function templateLabel(key) {
    const t = TEMPLATES.find((x) => x.key === key);
    return t ? t.label : String(key || "message");
  }

  function reviewLink() {
    const v = saved && saved[REVIEW_URL_KEY];
    return v && v.trim() ? v.trim() : "";
  }

  /* With no review link saved, the sentence holding {review_link} is dropped
     (and a line left empty by that) so the message never has a dangling colon. */
  function dropEmptyReviewLink(text, link) {
    if (link || !text.includes("{review_link}")) return text;
    return text.split("\n").map((line) => {
      if (!line.includes("{review_link}")) return line;
      return line.split(/(?<=[.!?])\s+/).filter((s) => !s.includes("{review_link}")).join(" ");
    }).join("\n").replace(/\n{3,}/g, "\n\n");
  }

  /* Replaces {placeholders} with this order's details. Unknown
     placeholders are left as typed so a typo is visible. */
  function fillTemplate(text, order) {
    const iso = orderEventIso(order);
    const total = orderTotalAmount(order);
    const balance = orderBalance(order);
    const deposit = orderAmountNumber(order.deposit_amount);
    const fullName = String(order.name || "").trim();
    const core = window.AdminPaymentsCore;
    const dueNow = core ? core.amountDueNowCents(order) : null;
    const values = {
      name: fullName.split(/\s+/)[0] || "there",
      full_name: fullName || "there",
      date: iso ? friendlyOrderDay(iso) : (String(order.event_date || "").trim() || "your event date"),
      time: formatOrderTime(orderEventTime(order)) || "time to be confirmed",
      items: orderItemsText(order) || "your balloon order",
      colours: (window.AuraColours && AuraColours.orderColoursText(order)) || "to be confirmed",
      total: total !== null ? formatOrderMoney(total) : (String(order.total || "").trim() || "to be confirmed"),
      deposit: deposit !== null ? formatOrderMoney(deposit) : "to be confirmed",
      balance: balance !== null ? formatOrderMoney(balance) || ORDERS_CURRENCY + "0" : "to be confirmed",
      ref: orderRef(order) || "",
      business: businessName(),
      reference: order.payment_reference || orderRef(order) || "your order reference",
      amount: dueNow !== null ? formatOrderMoney(dueNow / 100) || ORDERS_CURRENCY + "0" : "the amount we agreed",
      etransfer_email: (saved && String(saved.payment_etransfer_email || "").trim()) || "our e-transfer email",
      balance_after: dueNow !== null && balance !== null ? formatOrderMoney(Math.max(0, balance - dueNow / 100)) || ORDERS_CURRENCY + "0" : "to be confirmed"
,
      // The customer's order page, or "" when the order has no (or a revoked) link.
      review_link: reviewLink(),
      // The customer's order page, or "" when the order has no (or a revoked) link.
      link: typeof adminOrderLinkUrl === "function" ? adminOrderLinkUrl(order) : ""
    };
    // No link: drop any line that only exists to show it ("Track your order: {link}").
    if (!values.link) text = String(text || "").replace(/^[^\n]*\{link\}[^\n]*\n?/gm, "");
    return dropEmptyReviewLink(String(text || ""), values.review_link)
      .replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(values, k) ? values[k] : m))
      .replace(/[ \t]+\n/g, "\n")
      .replace(/ {2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function suggestedTemplate(order) {
    const iso = orderEventIso(order);
    const tomorrow = ordersNextIso(ordersTodayIso());
    const status = order.status || "new";
    if (status === "fulfilled") return "thankyou";
    if (iso && iso === tomorrow) return "reminder";
    if (status === "quoted") return "confirmation";
    return "quote";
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
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  /* Fills `section` (in the order drawer) with the template picker,
     editable preview, and send buttons. */
  function buildPanel(section, order) {
    const wrap = document.createElement("div");
    wrap.className = "order-messages";
    const id = `odMsg-${order.id}`;
    wrap.innerHTML = `
      <label class="order-inline-field order-msg-picker" for="${id}-tpl">Template
        <select id="${id}-tpl" class="order-status-select">
          ${TEMPLATES.map((t) => `<option value="${t.key}">${escapeHtml(t.label)}</option>`).join("")}
        </select>
      </label>
      <label class="order-msg-label" for="${id}-text">Message preview (you can edit it before sending)</label>
      <textarea id="${id}-text" class="order-admin-notes-input order-message-text" rows="7"></textarea>
      <div class="order-msg-actions" role="group" aria-label="Send this message">
        <button type="button" class="orders-export-btn" data-send="whatsapp">Open in WhatsApp</button>
        <button type="button" class="orders-export-btn" data-send="email">Open in email</button>
        <button type="button" class="orders-export-btn" data-send="copy">Copy text</button>
      </div>
      <p class="form-status" role="status" aria-live="polite"></p>`;
    section.appendChild(wrap);

    const select = wrap.querySelector("select");
    const textarea = wrap.querySelector("textarea");
    const status = wrap.querySelector(".form-status");
    const number = whatsAppNumber(order.phone);
    const waBtn = wrap.querySelector('[data-send="whatsapp"]');
    const emailBtn = wrap.querySelector('[data-send="email"]');
    if (!number) { waBtn.disabled = true; waBtn.title = "No full phone number on this order"; }
    if (!order.email) { emailBtn.disabled = true; emailBtn.title = "No email on this order"; }

    let edited = false;
    const fill = () => {
      textarea.value = fillTemplate(templateText(select.value), order);
      edited = false;
    };
    textarea.addEventListener("input", () => { edited = true; });
    // The drawer renders twice while it loads, so the request stays valid for a few seconds.
    const requested = requestedTemplate && String(requestedTemplate.id) === String(order.id) && Date.now() - requestedTemplate.at < 6000 ? requestedTemplate.key : "";
    select.value = requested || suggestedTemplate(order);
    textarea.value = "Loading...";
    loadSaved().then(fill);
    // Lets other panels ("Send payment instructions") pick a template and
    // bring the message box into view.
    section._msgChoose = (key) => {
      if (!TEMPLATES.some((t) => t.key === key)) return;
      select.value = key;
      fill();
      wrap.scrollIntoView({ block: "center", behavior: "smooth" });
      textarea.focus({ preventScroll: true });
    };
    if (requested) setTimeout(() => section._msgChoose && section._msgChoose(requested), 400);
    select.addEventListener("change", async () => {
      if (edited && !(await adminConfirm({ title: "Replace your edited message?", message: "Replace your edited message with this template? Your changes to the message will be lost.", confirmLabel: "Replace message", danger: true }))) return;
      fill();
    });

    const setStatus = (text, kind) => {
      status.textContent = text;
      status.className = "form-status" + (kind ? " " + kind : "");
    };

    wrap.querySelectorAll("[data-send]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const text = textarea.value.trim();
        if (!text) return setStatus("The message is empty.", "error");
        const channel = btn.dataset.send;
        const tpl = TEMPLATES.find((t) => t.key === select.value);
        if (channel === "whatsapp") {
          window.open(`https://wa.me/${number}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
        } else if (channel === "email") {
          const subject = fillTemplate(tpl ? tpl.subject : "", order);
          const a = document.createElement("a");
          a.href = `mailto:${encodeURIComponent(order.email).replace(/%40/g, "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
          a.rel = "noopener";
          document.body.appendChild(a);
          a.click();
          a.remove();
        } else {
          const ok = await copyText(text);
          if (!ok) return setStatus("Couldn't copy. Select the text and copy it by hand.", "error");
        }
        setStatus(channel === "copy" ? "Copied. Logged in the timeline." : "Opened. Logged in the timeline.", "success");
        const err = await logOrderEvent(order.id, { kind: "message", from_value: channel, to_value: select.value, note: text.slice(0, 300) });
        if (err && !isMissingTableError(err, "order_events")) setStatus("Sent, but couldn't add it to the timeline: " + (err.message || err), "error");
        if (orderDrawerOrder && String(orderDrawerOrder.id) === String(order.id)) loadOrderTimeline(orderDrawerOrder);
      });
    });
  }

  /* ----- Template editor (bottom of the Orders tab) ----- */

  let editorBaseline = null;

  function editorValues() {
    const values = {};
    ALL_KEYS.forEach((k) => {
      const el = document.getElementById(`msgtpl-${k}`);
      if (el) values[k] = el.value;
    });
    return values;
  }

  function editorDirty() {
    if (!editorBaseline) return false;
    const now = editorValues();
    return ALL_KEYS.some((k) => k in now && now[k] !== editorBaseline[k]);
  }

  async function renderEditor(container) {
    if (!container || container.dataset.ready) return;
    container.dataset.ready = "1";
    container.innerHTML = `
      <details class="order-templates-editor">
        <summary>Message templates</summary>
        <p class="panel-subtitle">Used by "Send a message" on each order. Click a placeholder to insert it where your cursor is. Leave a box empty to use the built-in wording. Templates are stored with your site settings, which anyone can technically read, so keep them to the words you'd send customers.</p>
        <div class="field msgtpl-business">
          <label for="msgtpl-${BUSINESS_KEY}">Business name (used for {business})</label>
          <input type="text" id="msgtpl-${BUSINESS_KEY}" maxlength="120" placeholder="${escapeHtml(DEFAULT_BUSINESS)}"/>
        </div>
        ${TEMPLATES.map((t) => `
          <div class="msgtpl-card" data-tpl-card="${t.key}">
            <div class="msgtpl-head">
              <label for="msgtpl-${settingKey(t.key)}">${escapeHtml(t.label)}</label>
              <button type="button" class="orders-link-btn" data-reset-template="${t.key}">Reset to default wording</button>
            </div>
            <div class="msgtpl-chips" role="group" aria-label="Insert a placeholder into ${escapeHtml(t.label)}">
              ${PLACEHOLDERS.map((p) => `<button type="button" class="msgtpl-chip" data-insert="{${p.key}}" title="${escapeHtml(p.hint)}">{${p.key}}</button>`).join("")}
            </div>
            <textarea id="msgtpl-${settingKey(t.key)}" rows="6" maxlength="4000" placeholder="${escapeHtml(t.text)}"></textarea>
            <div class="msgtpl-preview">
              <span class="msgtpl-preview-label">Preview with sample order</span>
              <div class="msgtpl-preview-text" data-preview-for="${t.key}" aria-live="off"></div>
            </div>
          </div>`).join("")}
        <div class="order-drawer-actions">
          <button type="button" class="btn btn-primary" id="msgTemplatesSave">Save templates</button>
          <span class="form-status" id="msgTemplatesStatus" role="status" aria-live="polite"></span>
        </div>
      </details>`;

    const statusEl = document.getElementById("msgTemplatesStatus");
    const setStatus = (text, kind) => { statusEl.textContent = text; statusEl.className = "form-status" + (kind ? " " + kind : ""); };
    const map = await loadSaved(true);
    ALL_KEYS.forEach((k) => {
      const el = document.getElementById(`msgtpl-${k}`);
      if (el) el.value = map[k] || "";
    });
    editorBaseline = editorValues();

    // Live preview: the box's text (or the built-in wording when empty) filled
    // with a sample order, so {placeholders} show what customers will read.
    const businessEl = document.getElementById(`msgtpl-${BUSINESS_KEY}`);
    const renderPreview = (t) => {
      const box = document.getElementById(`msgtpl-${settingKey(t.key)}`);
      const out = container.querySelector(`[data-preview-for="${t.key}"]`);
      if (!box || !out) return;
      const biz = (businessEl.value || "").trim() || DEFAULT_BUSINESS;
      const raw = box.value.trim() ? box.value : t.text;
      out.textContent = fillTemplate(raw.replace(/\{business\}/g, biz), sampleOrder());
    };
    const renderAllPreviews = () => TEMPLATES.forEach(renderPreview);
    renderAllPreviews();
    businessEl.addEventListener("input", renderAllPreviews);
    TEMPLATES.forEach((t) => document.getElementById(`msgtpl-${settingKey(t.key)}`).addEventListener("input", () => renderPreview(t)));

    container.querySelectorAll("[data-insert]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const card = chip.closest("[data-tpl-card]");
        const el = document.getElementById(`msgtpl-${settingKey(card.dataset.tplCard)}`);
        const start = el.selectionStart == null ? el.value.length : el.selectionStart;
        const end = el.selectionEnd == null ? start : el.selectionEnd;
        el.setRangeText(chip.dataset.insert, start, end, "end");
        el.focus();
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });

    container.querySelectorAll("[data-reset-template]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const t = TEMPLATES.find((x) => x.key === btn.dataset.resetTemplate);
        const el = document.getElementById(`msgtpl-${settingKey(t.key)}`);
        if (el.value.trim() && !(await adminConfirm({ title: "Reset this template?", message: "Replace this template with the built-in wording? Your current wording in this box will be lost.", confirmLabel: "Use built-in wording", danger: true }))) return;
        el.value = t.text;
        renderPreview(t);
      });
    });
    document.getElementById("msgTemplatesSave").addEventListener("click", async () => {
      const values = editorValues();
      const rows = ALL_KEYS.filter((k) => values[k] !== editorBaseline[k]).map((k) => ({ key: k, value: values[k].trim() }));
      if (!rows.length) return setStatus("No changes to save.", "");
      const btn = document.getElementById("msgTemplatesSave");
      btn.disabled = true;
      setStatus("Saving...", "");
      const { error } = await mustAffect(getSupabaseClient().from("site_settings").upsert(rows, { onConflict: "key" }));
      btn.disabled = false;
      if (error) return setStatus("Couldn't save: " + error.message, "error");
      rows.forEach((r) => { saved[r.key] = r.value; editorBaseline[r.key] = values[r.key]; });
      setStatus("Saved", "success");
    });
  }

  registerAdminDirtyCheck(editorDirty);

  window.AdminOrderMessages = { buildPanel, renderEditor, templateLabel, fillTemplate, requestTemplate, chooseTemplate, loadSettings: loadSaved, _TEMPLATES: TEMPLATES };
})();
