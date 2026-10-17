/* Settings > Reviews page. Two plain site_settings keys, saved on their own
   (this page has its own Save button, separate from the main Settings form):

     review_google_url      the link customers use to leave a Google review.
                            Filled into the {review_link} placeholder of the
                            Orders "Thank you + review request" message
                            (js/admin-orders-messages.js).
     reviews_show_section   'auto' (default: the home page shows the reviews
                            section when at least one review is published)
                            or 'hide' (never show it).

   An empty link or 'auto' deletes the row, so the defaults need no data.
   Added to the Settings tab through window.addSettingsSection() from
   js/admin-content-ui.js. */
(function () {
  const URL_KEY = "review_google_url";
  const SHOW_KEY = "reviews_show_section";
  const SECTION_ID = "reviews-settings";
  let baseline = null; // { url, show } as last loaded/saved
  let wired = false;

  const $ = (id) => document.getElementById(id);

  function values() {
    return { url: $("rs-url").value.trim(), show: $("rs-show").value };
  }

  function isDirty() {
    return wired && baseline !== null && JSON.stringify(values()) !== JSON.stringify(baseline);
  }

  function setStatus(message, kind) {
    const el = $("rsStatus");
    if (!el) return;
    el.textContent = message || "";
    el.className = `form-status${kind ? " " + kind : ""}`;
  }

  function build() {
    const card = document.createElement("div");
    card.className = "rv-settings";
    card.innerHTML = `
      <h2>Reviews</h2>
      <p class="panel-subtitle">Settings for the reviews section on the home page and for asking customers for reviews. Add and publish the reviews themselves on the Reviews tab.</p>
      <form id="rsForm" novalidate>
        <div class="field">
          <label for="rs-url">Google review link</label>
          <input id="rs-url" type="url" inputmode="url" maxlength="500" autocomplete="off" placeholder="https://g.page/r/..."/>
          <p class="field-note">The link customers open to leave you a Google review. In your Google Business Profile, choose "Ask for reviews" and copy the link. It goes into the Thank-you message in the Orders tab. Leave empty to leave the review request out of that message.</p>
        </div>
        <div class="field">
          <label for="rs-show">Reviews section on the home page</label>
          <select id="rs-show">
            <option value="auto">Automatic: show when at least one review is published</option>
            <option value="hide">Always hide</option>
          </select>
          <p class="field-note">The section never shows without at least one real, published review.</p>
        </div>
        <div class="form-status" id="rsStatus" role="status" aria-live="polite"></div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary" id="rsSaveBtn" disabled>Save</button>
        </div>
      </form>
    `;
    return card;
  }

  async function load() {
    const client = getSupabaseClient();
    if (!client) return;
    const { data, error } = await client.from("site_settings").select("key,value").in("key", [URL_KEY, SHOW_KEY]);
    if (error) {
      setStatus("Couldn't load these settings: " + error.message, "error");
      return;
    }
    const map = {};
    (data || []).forEach((r) => { map[r.key] = r.value == null ? "" : String(r.value); });
    $("rs-url").value = map[URL_KEY] || "";
    $("rs-show").value = map[SHOW_KEY] === "hide" ? "hide" : "auto";
    baseline = values();
    $("rsSaveBtn").disabled = false;
    setStatus("");
  }

  async function save(e) {
    e.preventDefault();
    const v = values();
    if (v.url && !/^https:\/\//i.test(v.url)) {
      setStatus("The Google review link must start with https://", "error");
      $("rs-url").focus();
      return;
    }
    const client = getSupabaseClient();
    const btn = $("rsSaveBtn");
    btn.disabled = true;
    setStatus("Saving...");
    try {
      const upserts = [];
      const removals = [];
      if (v.url) upserts.push({ key: URL_KEY, value: v.url }); else removals.push(URL_KEY);
      if (v.show === "hide") upserts.push({ key: SHOW_KEY, value: "hide" }); else removals.push(SHOW_KEY);
      if (upserts.length) {
        const { error } = await mustAffect(client.from("site_settings").upsert(upserts, { onConflict: "key" }));
        if (error) throw error;
      }
      if (removals.length) {
        const { error } = await client.from("site_settings").delete().in("key", removals);
        if (error) throw error;
      }
      baseline = v;
      if (window.AdminReviews) window.AdminReviews.setGoogleReviewUrl(v.url);
      setStatus("Saved.", "success");
      adminToast("Review settings saved.", { kind: "success" });
    } catch (err) {
      setStatus(err.message || "Something went wrong saving these settings.", "error");
    } finally {
      btn.disabled = false;
    }
  }

  registerAdminDirtyCheck(isDirty);

  onAdminInit(() => {
    if (typeof window.addSettingsSection !== "function") return;
    const card = build();
    window.addSettingsSection(SECTION_ID, "Reviews", card, { group: "business" });
    wired = true;
    $("rsForm").addEventListener("submit", save);
    // site_settings is publicly readable, so this can load straight away;
    // a failed first try is retried when the Settings tab is opened.
    load();
    document.addEventListener("click", (e) => {
      if (baseline === null && e.target.closest('[data-tab="business"], [data-settings-page]')) load();
    });
  });
})();
