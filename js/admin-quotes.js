/* Quote follow-up actions for the Overview card "Quotes waiting for a
   reply" (the card itself is rendered by js/admin-overview.js, which calls
   into here). Quoted orders with no movement for quote_followup_days (Settings,
   Payments; default 3) are listed oldest first.

   - sendFollowUp(order): opens the order in the Orders tab with the
     "Quote follow-up" message template ready (wording in Settings, or
     Orders, Message templates); the usual WhatsApp / email / copy buttons
     send it and log it in the timeline.
   - markLost(order): after a confirmation, sets the order to Cancelled and
     adds a note to its timeline.

   Exposes window.AdminQuotes = { followupDays, sendFollowUp, markLost,
   DEFAULT_FOLLOWUP_DAYS }. Uses js/admin-payments-core.js, js/admin-core.js,
   js/admin-ui.js and the helpers in js/admin-orders.js. */
(function () {
  const DEFAULT_FOLLOWUP_DAYS = 3;

  /* quote_followup_days from a site_settings map, within 1..60. */
  function followupDays(settings) {
    const n = Number(settings && settings.quote_followup_days);
    return Number.isInteger(n) && n >= 1 && n <= 60 ? n : DEFAULT_FOLLOWUP_DAYS;
  }

  function sendFollowUp(order) {
    if (window.AdminOrderMessages) window.AdminOrderMessages.requestTemplate(order.id, "followup");
    window.adminNavigate("orders", { orderId: String(order.id) });
  }

  /* Resolves true when the order was marked lost. */
  async function markLost(order, days) {
    const name = order.name || "this customer";
    const ok = await adminConfirm({
      title: "Mark this quote as lost?",
      message: `${name}'s order will be set to Cancelled and leave this list. You can change the status back in the order.`,
      confirmLabel: "Mark lost",
      danger: true
    });
    if (!ok) return false;
    const { error } = await mustAffect(getSupabaseClient().from("orders").update({ status: "cancelled" }).eq("id", order.id));
    if (error) {
      adminToast("Couldn't mark it lost: " + error.message, { kind: "error" });
      return false;
    }
    if (typeof logOrderEvent === "function") {
      await logOrderEvent(order.id, { kind: "note", note: `Quote marked lost${days ? ` after ${days} day${days === 1 ? "" : "s"} without a reply` : ""}.` });
    }
    adminToast(`${name}'s quote marked lost.`, { kind: "success" });
    return true;
  }

  window.AdminQuotes = { followupDays, sendFollowUp, markLost, DEFAULT_FOLLOWUP_DAYS };
})();
