/* Customer reviews on the Website screen (reviews table): add, change, show or
   hide, feature, delete. Only reviews the owner has received; the website
   shows the ones marked "Show". Uses js/admin-core.js and
   js/admin-website.js. */
(function () {
  const TABLE = "reviews";
  let rows = [];
  let editing = null;
  let form = null;

  const status = (message, kind) => setListStatus("reviewStatus", message, kind);

  function render() {
    const list = document.getElementById("reviewList");
    if (!rows.length) {
      list.innerHTML = adminEmptyHtml("No reviews yet", "Add what customers have told you. The website only shows the section once there is one.");
      return;
    }
    list.innerHTML = rows.map((r) => `
      <div class="admin-item-row" data-id="${r.id}">
        <div class="admin-item-body">
          <div class="site-row-name">${escapeHtml(r.author_name)}${r.rating ? ` <span class="muted">${"★".repeat(r.rating)}</span>` : ""}</div>
          <div class="site-row-preview">${escapeHtml(r.body)}</div>
        </div>
        <div class="admin-item-actions">
          <label class="check"><input type="checkbox" class="review-published" ${r.published ? "checked" : ""}/> Show</label>
          <label class="check"><input type="checkbox" class="review-featured" ${r.featured ? "checked" : ""}/> Feature</label>
          <button type="button" class="btn btn-sm edit-btn">Edit</button>
          <button type="button" class="btn btn-sm danger delete-btn">Delete</button>
        </div>
      </div>`).join("");
    list.querySelectorAll("[data-id]").forEach((el) => {
      const row = rows.find((r) => String(r.id) === el.dataset.id);
      el.querySelector(".review-published").addEventListener("change", (e) => setFlag(row, "published", e.target));
      el.querySelector(".review-featured").addEventListener("change", (e) => setFlag(row, "featured", e.target));
      el.querySelector(".edit-btn").addEventListener("click", async () => {
        if (form.dirty() && !(await confirmDiscard())) return;
        fill(row);
      });
      el.querySelector(".delete-btn").addEventListener("click", () => remove(row));
    });
  }

  async function refresh() {
    const list = document.getElementById("reviewList");
    if (!list.children.length) list.innerHTML = adminSkeletonList(3);
    const { data, error } = await getSupabaseClient().from(TABLE).select("*").order("created_at", { ascending: false });
    const missing = error && isMissingTableError(error, TABLE);
    document.getElementById("reviewForm").hidden = !!missing;
    if (missing) {
      list.innerHTML = adminErrorHtml("Reviews aren't set up yet. Run supabase-all.sql in your Supabase SQL Editor, then reopen this screen.");
      return;
    }
    if (error) {
      list.innerHTML = adminErrorHtml("Couldn't load the reviews: " + error.message, "Try again");
      list.querySelector("[data-retry]").addEventListener("click", refresh);
      return;
    }
    rows = data || [];
    render();
  }

  async function setFlag(row, column, box) {
    box.disabled = true;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).update({ [column]: box.checked }).eq("id", row.id));
    box.disabled = false;
    if (error) {
      box.checked = !box.checked;
      return status("Couldn't update: " + error.message, "error");
    }
    row[column] = box.checked;
    status("Saved.", "success");
  }

  function fill(row) {
    editing = row;
    document.getElementById("reviewForm").reset();
    document.getElementById("rev-name").value = row ? row.author_name : "";
    document.getElementById("rev-detail").value = row ? row.author_detail || "" : "";
    document.getElementById("rev-rating").value = row && row.rating ? String(row.rating) : "";
    document.getElementById("rev-body").value = row ? row.body : "";
    document.getElementById("reviewFormTitle").textContent = row ? "Edit review" : "Add review";
    document.getElementById("saveReviewBtn").textContent = row ? "Save review" : "Add review";
    document.getElementById("cancelReviewBtn").hidden = !row;
    status("");
    form.clean();
    if (row) document.getElementById("rev-name").focus();
  }

  async function save(e) {
    e.preventDefault();
    const button = document.getElementById("saveReviewBtn");
    if (button.disabled) return;
    const payload = {
      author_name: document.getElementById("rev-name").value.trim(),
      author_detail: document.getElementById("rev-detail").value.trim() || null,
      rating: Number(document.getElementById("rev-rating").value) || null,
      body: document.getElementById("rev-body").value.trim()
    };
    if (!payload.author_name || !payload.body) return status("The name and the review are both needed.", "error");
    button.disabled = true;
    status("Saving...");
    const client = getSupabaseClient();
    const old = editing;
    const { error } = old
      ? await mustAffect(client.from(TABLE).update(payload).eq("id", old.id))
      : await client.from(TABLE).insert(Object.assign(payload, { source: "manual", published: true, featured: false }));
    button.disabled = false;
    if (error) return status("Couldn't save: " + error.message, "error");
    fill(null);
    await refresh();
    status(old ? "Review saved." : "Review added. It shows on the website now.", "success");
  }

  async function remove(row) {
    if (!(await adminConfirm({ title: `Delete the review from ${row.author_name}?`, message: "This can't be undone. To take it off the website but keep it, untick Show instead.", confirmLabel: "Delete review", danger: true }))) return;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).delete().eq("id", row.id));
    if (error) return adminToast("Couldn't delete: " + error.message, { kind: "error" });
    if (editing && editing.id === row.id) fill(null);
    await refresh();
  }

  window.refreshReviewList = refresh;

  onAdminInit(() => {
    form = trackForm("reviewForm");
    form.clean();
    document.getElementById("reviewForm").addEventListener("submit", save);
    document.getElementById("cancelReviewBtn").addEventListener("click", async () => {
      if (form.dirty() && !(await confirmDiscard())) return;
      fill(null);
    });
  });
})();
