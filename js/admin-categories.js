/* Categories on the Website screen (collections table): name, tagline, photo,
   order. The four built-in ones can't be deleted; an added one can be deleted
   when no product uses it. Uses js/admin-core.js and js/admin-website.js. */
(function () {
  const TABLE = "collections";
  const BUILT_IN = ["anniversary", "birthday", "kids", "other-occasions"];
  let rows = [];
  let editing = null;
  let form = null;

  const status = (message, kind) => setListStatus("categoryStatus", message, kind);
  const titleSlug = (slug) => `shop-card-title:${slug}`;
  const headingPage = (c) => (c.is_legacy ? c.slug : "category:" + c.slug);
  const covering = (c) => coveringEdits(titleSlug(c.slug), "home").concat(coveringEdits("collection-heading", headingPage(c)));

  function newSlug(title) {
    const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "category";
    const taken = new Set(rows.map((c) => c.slug).concat(BUILT_IN, "all", "category-template"));
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    return slug;
  }

  /* The product screen shows category names and offers them in its dropdown. */
  async function syncProductScreen() {
    const wasClean = !itemFormIsDirty();
    await loadCollectionsCache();
    if (wasClean) markItemFormClean();
  }

  async function copyFromWebsite() {
    await loadWebsiteEdits();
    const doc = await readBuiltInPage("index.html");
    const cards = Array.from(doc.querySelectorAll(".shop-grid .shop-card")).map((card, i) => {
      const link = card.querySelector("h3 a");
      const slug = link.getAttribute("href").replace(/\.html$/, "");
      return { slug, title: link.textContent.trim(), tagline: "", card_image_url: `images/card-${slug}.png`, is_legacy: true, sort_order: i };
    });
    await insertIntoEmptyList(TABLE, cards);
    await syncProductScreen();
    await refresh();
    status("Copied from the website.", "success");
  }

  function render(counts) {
    const list = document.getElementById("categoryList");
    if (!rows.length) {
      list.innerHTML = adminEmptyHtml("No categories in this list yet", "The website is showing its built-in categories.");
      offerWebsiteCopy(list, copyFromWebsite);
      return;
    }
    list.innerHTML = rows.map((c, i) => {
      const used = counts[c.slug] || 0;
      const reason = c.is_legacy ? "Built in" : used ? `${used} product${used === 1 ? "" : "s"}` : "";
      return `
      <div class="admin-item-row draggable-row" data-id="${c.id}" data-index="${i}" draggable="true">
        <div class="row-ctl"><span class="drag-handle" aria-hidden="true" title="Drag to reorder">&#8942;&#8942;</span></div>
        <div class="admin-item-thumb">${c.card_image_url ? `<img src="${escapeHtml(c.card_image_url)}" alt=""/>` : ""}</div>
        <div class="admin-item-body">
          <div class="site-row-name">${escapeHtml(c.title)}</div>
          <div class="site-row-meta muted">${escapeHtml([reason, c.tagline].filter(Boolean).join(" · "))}</div>
          ${coveringNoteHtml(covering(c))}
        </div>
        <div class="admin-item-actions">
          <button type="button" class="btn btn-sm edit-btn">Edit</button>
          ${c.is_legacy || used ? "" : '<button type="button" class="btn btn-sm danger delete-btn">Delete</button>'}
        </div>
      </div>`;
    }).join("");
    list.querySelectorAll("[data-id]").forEach((el) => {
      const row = rows.find((c) => String(c.id) === el.dataset.id);
      el.querySelector(".edit-btn").addEventListener("click", async () => {
        if (form.dirty() && !(await confirmDiscard())) return;
        fill(row);
      });
      const del = el.querySelector(".delete-btn");
      if (del) del.addEventListener("click", () => remove(row));
    });
    wireUpRowReorder(list, ".draggable-row", rows, (cache) => persistSortOrder(TABLE, cache, refresh));
  }

  async function refresh() {
    const client = getSupabaseClient();
    const list = document.getElementById("categoryList");
    if (!list.children.length) list.innerHTML = adminSkeletonList(3);
    const [res, products] = await Promise.all([
      client.from(TABLE).select("*").order("sort_order", { ascending: true }),
      client.from("products").select("collection"),
      loadWebsiteEdits()
    ]);
    const error = res.error || products.error;
    if (error) {
      list.innerHTML = adminErrorHtml("Couldn't load the categories: " + error.message, "Try again");
      list.querySelector("[data-retry]").addEventListener("click", refresh);
      return;
    }
    rows = res.data || [];
    const counts = {};
    (products.data || []).forEach((p) => { counts[p.collection] = (counts[p.collection] || 0) + 1; });
    render(counts);
  }

  function fill(row) {
    editing = row;
    document.getElementById("categoryForm").reset();
    document.getElementById("cat-title").value = row ? row.title : "";
    document.getElementById("cat-tagline").value = row ? row.tagline || "" : "";
    document.getElementById("categoryFormTitle").textContent = row ? "Edit category" : "Add category";
    document.getElementById("saveCategoryBtn").textContent = row ? "Save category" : "Add category";
    document.getElementById("cancelCategoryBtn").hidden = !row;
    status("");
    form.clean();
    if (row) document.getElementById("cat-title").focus();
  }

  async function save(e) {
    e.preventDefault();
    const button = document.getElementById("saveCategoryBtn");
    if (button.disabled) return;
    const title = document.getElementById("cat-title").value.trim();
    if (!title) return status("The category needs a name.", "error");
    const payload = { title, tagline: document.getElementById("cat-tagline").value.trim() };
    const file = document.getElementById("cat-photo").files[0];
    button.disabled = true;
    status("Saving...");
    try {
      const client = getSupabaseClient();
      if (file) payload.card_image_url = await uploadSiteImage(client, file);
      const old = editing;
      const { error } = old
        ? await mustAffect(client.from(TABLE).update(payload).eq("id", old.id))
        : await client.from(TABLE).insert(Object.assign(payload, { slug: newSlug(title), is_legacy: false, sort_order: nextSortOrder(rows) }));
      if (error) throw error;
      const coverError = old ? await removeWebsiteEdits(covering(old)) : null;
      fill(null);
      await syncProductScreen();
      await refresh();
      if (coverError) status("Saved, but the older words on the page are still on top: " + coverError.message, "error");
      else status(old ? "Category saved." : "Category added.", "success");
    } catch (err) {
      status("Couldn't save: " + (err.message || err), "error");
    } finally {
      button.disabled = false;
    }
  }

  async function remove(row) {
    const client = getSupabaseClient();
    const products = await client.from("products").select("id").eq("collection", row.slug);
    if (products.error || products.data.length) {
      adminToast(products.error ? "Couldn't check its products: " + products.error.message : "Products use this category. Move them first.", { kind: "error" });
      return;
    }
    if (!(await adminConfirm({ title: `Delete the category "${row.title}"?`, message: "This can't be undone.", confirmLabel: "Delete category", danger: true }))) return;
    const { error } = await mustAffect(client.from(TABLE).delete().eq("id", row.id));
    if (error) return adminToast("Couldn't delete: " + error.message, { kind: "error" });
    if (editing && editing.id === row.id) fill(null);
    await syncProductScreen();
    await refresh();
  }

  window.refreshCategoryList = refresh;

  onAdminInit(() => {
    form = trackForm("categoryForm");
    form.clean();
    document.getElementById("categoryForm").addEventListener("submit", save);
    document.getElementById("cancelCategoryBtn").addEventListener("click", async () => {
      if (form.dirty() && !(await confirmDiscard())) return;
      fill(null);
    });
  });
})();
