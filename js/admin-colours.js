/* Two colour blocks on the Website screen, both kept in site_settings:
   - balloon colours (row balloon_palette, read by js/colours.js and the
     product form)
   - the five website colours (theme_ rows, read by js/site-content.js)
   Uses js/admin-core.js and js/admin-website.js. */
(function () {
  const TABLE = "site_settings";
  const PALETTE_KEY = "balloon_palette";
  /* The built-in values in css/styles.css. */
  const THEME = {
    theme_coral: "#ff7f7f",
    theme_blush: "#f8c4c4",
    theme_baby_blue: "#b9dcf3",
    theme_soft_yellow: "#ffd66b",
    theme_brown: "#4a3028"
  };

  /* ----- Balloon colours ----- */

  let palette = null; // null until a load has succeeded: saving then would wipe the list
  let editing = -1;
  let form = null;

  const status = (message, kind) => setListStatus("balloonStatus", message, kind);

  function renderPalette() {
    const list = document.getElementById("balloonList");
    if (!palette.length) {
      list.innerHTML = adminEmptyHtml("No balloon colours yet", "Add the colours you stock. You can then tick them on each product.");
      return;
    }
    list.innerHTML = palette.map((c, i) => `
      <div class="admin-item-row" data-index="${i}">
        <span class="pc-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
        <div class="admin-item-body"><div class="site-row-name">${escapeHtml(c.name)}</div></div>
        <div class="admin-item-actions">
          <button type="button" class="btn btn-sm edit-btn">Edit</button>
          <button type="button" class="btn btn-sm danger delete-btn">Delete</button>
        </div>
      </div>`).join("");
    list.querySelectorAll("[data-index]").forEach((el) => {
      const i = Number(el.dataset.index);
      el.querySelector(".edit-btn").addEventListener("click", async () => {
        if (form.dirty() && !(await confirmDiscard())) return;
        fill(i);
      });
      el.querySelector(".delete-btn").addEventListener("click", async () => {
        if (!(await adminConfirm({ title: `Delete the colour "${palette[i].name}"?`, message: "Products that already offer it keep it.", confirmLabel: "Delete colour", danger: true }))) return;
        if (await savePalette(palette.filter((_, n) => n !== i))) { fill(-1); status("Colour removed.", "success"); }
      });
    });
  }

  async function savePalette(next) {
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).upsert([{ key: PALETTE_KEY, value: JSON.stringify(next) }], { onConflict: "key" }));
    if (error) {
      status("Couldn't save: " + error.message, "error");
      return false;
    }
    palette = next;
    renderPalette();
    if (window.ProductColours && window.ProductColours.reload) window.ProductColours.reload();
    return true;
  }

  async function refreshPalette() {
    const list = document.getElementById("balloonList");
    if (!list.children.length) list.innerHTML = adminSkeletonList(3);
    const { data, error } = await getSupabaseClient().from(TABLE).select("value").eq("key", PALETTE_KEY).maybeSingle();
    document.getElementById("saveBalloonBtn").disabled = !!error;
    if (error) {
      list.innerHTML = adminErrorHtml("Couldn't load the balloon colours: " + error.message, "Try again");
      list.querySelector("[data-retry]").addEventListener("click", refreshPalette);
      return;
    }
    palette = window.AuraColours.normalizePalette(data && data.value);
    renderPalette();
  }

  function fill(index) {
    editing = index;
    const colour = index >= 0 ? palette[index] : null;
    document.getElementById("balloonForm").reset();
    document.getElementById("bal-name").value = colour ? colour.name : "";
    document.getElementById("bal-hex").value = colour ? colour.hex : "#ff7f7f";
    document.getElementById("balloonFormTitle").textContent = colour ? "Edit colour" : "Add colour";
    document.getElementById("saveBalloonBtn").textContent = colour ? "Save colour" : "Add colour";
    document.getElementById("cancelBalloonBtn").hidden = !colour;
    status("");
    form.clean();
    if (colour) document.getElementById("bal-name").focus();
  }

  async function saveColour(e) {
    e.preventDefault();
    if (!palette) return;
    const name = document.getElementById("bal-name").value.trim();
    const hex = document.getElementById("bal-hex").value;
    if (!name) return status("The colour needs a name.", "error");
    if (palette.some((c, i) => i !== editing && c.name.toLowerCase() === name.toLowerCase())) return status("That name is already in the list.", "error");
    const next = palette.slice();
    if (editing >= 0) next[editing] = Object.assign({}, palette[editing], { name, hex });
    else next.push({ name, hex, finish: "", available: true });
    const message = editing >= 0 ? "Colour saved." : "Colour added.";
    if (await savePalette(next)) { fill(-1); status(message, "success"); }
  }

  /* ----- Website colours ----- */

  let themeSaved = null; // what the database holds; null until loaded
  const themeStatus = (message, kind) => setListStatus("themeStatus", message, kind);
  const themeInput = (key) => document.getElementById(`t-${key}`);
  const themeShown = (key) => (themeSaved[key] || THEME[key]).toLowerCase();

  function themeDirty() {
    return !!themeSaved && Object.keys(THEME).some((key) => themeInput(key).value !== themeShown(key));
  }

  async function loadTheme() {
    if (themeDirty()) return;
    const { data, error } = await getSupabaseClient().from(TABLE).select("key,value").in("key", Object.keys(THEME));
    document.getElementById("saveThemeBtn").disabled = !!error;
    document.getElementById("resetThemeBtn").disabled = !!error;
    if (error) return themeStatus("Couldn't load the website colours: " + error.message, "error");
    themeSaved = {};
    (data || []).forEach((row) => { themeSaved[row.key] = row.value; });
    Object.keys(THEME).forEach((key) => { themeInput(key).value = themeShown(key); });
    themeStatus("");
  }

  /* An unchanged built-in colour stays unsaved, so the stylesheet still rules. */
  async function writeTheme(values, message) {
    const rows = Object.keys(values)
      .map((key) => ({ key, value: values[key] === THEME[key] ? "" : values[key] }))
      .filter((row) => row.value !== (themeSaved[row.key] || ""));
    if (!rows.length) return themeStatus("Nothing has changed.");
    themeStatus("Saving...");
    const { error } = await mustAffect(getSupabaseClient().from(TABLE).upsert(rows, { onConflict: "key" }));
    if (error) return themeStatus("Couldn't save: " + error.message, "error");
    rows.forEach((row) => { themeSaved[row.key] = row.value; });
    Object.keys(THEME).forEach((key) => { themeInput(key).value = themeShown(key); });
    themeStatus(message, "success");
  }

  window.refreshBalloonColours = refreshPalette;
  window.refreshThemeColours = loadTheme;

  onAdminInit(() => {
    form = trackForm("balloonForm");
    form.clean();
    registerAdminDirtyCheck(themeDirty);
    document.getElementById("balloonForm").addEventListener("submit", saveColour);
    document.getElementById("cancelBalloonBtn").addEventListener("click", async () => {
      if (form.dirty() && !(await confirmDiscard())) return;
      fill(-1);
    });
    document.getElementById("themeForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!themeSaved) return;
      const values = {};
      Object.keys(THEME).forEach((key) => { values[key] = themeInput(key).value; });
      writeTheme(values, "Website colours saved.");
    });
    document.getElementById("resetThemeBtn").addEventListener("click", async () => {
      if (!themeSaved) return;
      if (!(await adminConfirm({ title: "Go back to the original colours?", message: "The website returns to its built-in colours.", confirmLabel: "Back to original" }))) return;
      Object.keys(THEME).forEach((key) => { themeInput(key).value = THEME[key]; });
      writeTheme(THEME, "The website is back to its original colours.");
    });
  });
})();
