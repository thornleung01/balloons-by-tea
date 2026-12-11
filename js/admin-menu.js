/* The site menu on the Website screen (nav_items table): label, link, show or
   hide, order. Uses js/admin-core.js and js/admin-website.js. */
(function () {
  const TABLE = "nav_items";
  const OWN_PAGE = /^(index|about|all-products|anniversary|birthday|category|custom-order|faq|gallery|kids|order|other-occasions)\.html([?#][A-Za-z0-9=&_%.-]*)?$/;
  let rows = [];
  let editing = null;
  let form = null;

  const status = (message, kind) => setListStatus("menuStatus", message, kind);

  /* The site's own pages, or an https link. */
  function isAllowedLink(href) {
    if (OWN_PAGE.test(href)) return true;
    try {
      const url = new URL(href);
      return url.protocol === "https:" && url.hostname.includes(".");
    } catch (e) {
      return false;
    }
  }

  async function copyFromWebsite() {
    const doc = await readBuiltInPage("index.html");
    const items = Array.from(doc.querySelectorAll("#navLinks a")).map((a, i) => {
      const key = a.dataset.page || null;
      return { key, icon: key === "home" || key === "shop" || key === "custom-order" || key === "about" || key === "faq" ? key : "none", label: a.textContent.trim(), href: a.getAttribute("href"), visible: true, sort_order: i };
    });
    await insertIntoEmptyList(TABLE, items);
    await refresh();
    status("Copied from the website.", "success");
  }

  function render() {
    const list = document.getElementById("menuList");
    if (!rows.length) {
      list.innerHTML = adminEmptyHtml("No menu links in this list yet", "The website is showing its built-in menu.");
      offerWebsiteCopy(list, copyFromWebsite);
      return;
    }
    list.innerHTML = rows.map((n, i) => `
      <div class="admin-item-row draggable-row" data-id="${n.id}" data-index="${i}" draggable="true">
        <div class="row-ctl"><span class="drag-handle" aria-hidden="true" title="Drag to reorder">&#8942;&#8942;</span></div>
        <div class="admin-item-body">
          <div class="site-row-name">${escapeHtml(n.label)}</div>
          <div class="site-row-meta muted">${escapeHtml(n.href)}</div>
        </div>
        <div class="admin-item-actions">
          <label class="check"><input type="checkbox" class="menu-visible" ${n.visible === false ? "" : "checked"}/> Show</label>
          <button type="button" class="btn btn-sm edit-btn">Edit</button>
          ${n.key ? "" : '<button type="button" class="btn btn-sm danger delete-btn">Delete</button>'}
        </div>
      </div>`).join("");
    list.querySelectorAll("[data-id]").forEach((el) => {
      const row = rows.find((n) => String(n.id) === el.dataset.id);
      el.querySelector(".menu-visible").addEventListener("change", (e) => setVisible(row, e.target));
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
    const list = document.getElementById("menuList");
    if (!list.children.length) list.innerHTML = adminSkeletonList(3);
    const { data, error } = await getSupabaseClient().from(TABLE).select("*").order("sort_order", { ascending: true });
    if (error) {
      list.innerHTML = adminErrorHtml("Couldn't load the menu: " + error.message, "Try again");
      list.querySelector("[data-retry]").addEventListener("click", refresh);
      return;
    }
    rows = data || [];
    render();
  }

  async function setVisible(row, box) {
    box.disabled = true;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).update({ visible: box.checked }).eq("id", row.id));
    box.disabled = false;
    if (error) {
      box.checked = !box.checked;
      return status("Couldn't update: " + error.message, "error");
    }
    row.visible = box.checked;
    status(box.checked ? `"${row.label}" is in the menu.` : `"${row.label}" is hidden from the menu.`, "success");
  }

  function fill(row) {
    editing = row;
    document.getElementById("menuForm").reset();
    document.getElementById("menu-label").value = row ? row.label : "";
    document.getElementById("menu-href").value = row ? row.href : "";
    document.getElementById("menuFormTitle").textContent = row ? "Edit menu link" : "Add menu link";
    document.getElementById("saveMenuBtn").textContent = row ? "Save link" : "Add link";
    document.getElementById("cancelMenuBtn").hidden = !row;
    status("");
    form.clean();
    if (row) document.getElementById("menu-label").focus();
  }

  async function save(e) {
    e.preventDefault();
    const button = document.getElementById("saveMenuBtn");
    if (button.disabled) return;
    const label = document.getElementById("menu-label").value.trim();
    const href = document.getElementById("menu-href").value.trim();
    if (!label || !href) return status("Both the words and the link are needed.", "error");
    if (!isAllowedLink(href)) return status("Use one of your own pages (such as faq.html) or a link starting with https://", "error");
    button.disabled = true;
    status("Saving...");
    const client = getSupabaseClient();
    const old = editing;
    const { error } = old
      ? await mustAffect(client.from(TABLE).update({ label, href }).eq("id", old.id))
      : await client.from(TABLE).insert({ label, href, icon: "none", visible: true, sort_order: nextSortOrder(rows) });
    button.disabled = false;
    if (error) return status("Couldn't save: " + error.message, "error");
    fill(null);
    await refresh();
    status(old ? "Link saved." : "Link added.", "success");
  }

  async function remove(row) {
    if (!(await adminConfirm({ title: `Delete the menu link "${row.label}"?`, message: "This can't be undone.", confirmLabel: "Delete link", danger: true }))) return;
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).delete().eq("id", row.id));
    if (error) return adminToast("Couldn't delete: " + error.message, { kind: "error" });
    if (editing && editing.id === row.id) fill(null);
    await refresh();
  }

  window.refreshMenuList = refresh;

  onAdminInit(() => {
    form = trackForm("menuForm");
    form.clean();
    document.getElementById("menuForm").addEventListener("submit", save);
    document.getElementById("cancelMenuBtn").addEventListener("click", async () => {
      if (form.dirty() && !(await confirmDiscard())) return;
      fill(null);
    });
  });
})();
