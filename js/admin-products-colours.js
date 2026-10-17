/* Product form: the collapsible "Colours" section (Products tab).

   Registered into the form by js/admin-products-form.js through a small
   hook (window.ProductColours.inject / read / load / state / inUse). The
   palette itself is managed in Settings > Colours (js/admin-colours.js).

   Saved on the product (supabase-migrations/120-colours.sql):
     colors               [{ name, hex }]   colours customers may pick
     colors_required      boolean           must choose before adding to cart
     max_colors           int | null        cap (e.g. 4 for a garland)
     allow_custom_colors  boolean           may describe colours in a note */
(function () {
  "use strict";

  let selected = [];        // colour names ticked, in palette order
  let own = [];             // [{name, hex}] as saved on this product (kept so a colour removed from the palette still shows)
  const els = {};           // cached elements, filled by inject()

  const C = () => window.AuraColours;
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(s) : String(s == null ? "" : s));
  const palette = () => (window.AdminColours ? AdminColours.palette() : []);
  const $ = (id) => document.getElementById(id);

  function sectionMarkup() {
    return `
      <details class="pf-section" id="pfColours">
        <summary>Colours <span class="pf-summary-meta" id="pfColoursSummary"></span></summary>
        <div class="pf-body">
          <p class="pf-migration-note" id="pfColoursMigrationNote" hidden>Colour choices won't save until the database is updated. Run supabase-migrations/120-colours.sql in Supabase.</p>
          <p class="field-note">Choose the colours customers can pick for this product. Leave all unticked for a product with no colour choice. Manage your palette in Settings, Colours.</p>
          <div class="pc-empty" id="pfColoursEmpty" hidden>
            <p class="a-inline-note">Your palette is empty. Add your balloon colours first.</p>
            <button type="button" class="btn btn-outline btn-sm" id="pfColoursGoPalette">Open Settings, Colours</button>
          </div>
          <div class="pc-bulk" id="pfColoursBulk">
            <button type="button" class="btn btn-outline btn-sm" id="pfColoursAll">Select all</button>
            <button type="button" class="btn btn-outline btn-sm" id="pfColoursNone">Select none</button>
            <span class="pc-count" id="pfColoursCount" aria-live="polite"></span>
          </div>
          <div class="pc-grid" id="pfColoursGrid" role="group" aria-label="Colours this product offers"></div>
          <div class="pf-row pc-options">
            <div class="field">
              <label class="pf-check" for="f-colors-required"><input id="f-colors-required" type="checkbox"/> Customers must choose colours</label>
              <p class="field-note">They can't add it to the cart until they have picked at least one.</p>
            </div>
            <div class="field">
              <label for="f-max-colors">Max colours</label>
              <input id="f-max-colors" type="number" inputmode="numeric" min="1" max="50" step="1" placeholder="No limit" aria-describedby="pfMaxColorsNote"/>
              <p class="field-note" id="pfMaxColorsNote">Blank means no limit. A garland that uses up to four colours would be 4.</p>
            </div>
          </div>
          <div class="field">
            <label class="pf-check" for="f-custom-colors"><input id="f-custom-colors" type="checkbox"/> Allow a custom colour request</label>
            <p class="field-note">Adds a note box so customers can describe colours that aren't in your palette.</p>
          </div>
        </div>
      </details>`;
  }

  function inject() {
    if ($("pfColours")) return;
    const vis = $("pfVisibility");
    if (!vis) return;
    vis.insertAdjacentHTML("beforebegin", sectionMarkup());
    els.grid = $("pfColoursGrid");
    $("pfColoursAll").addEventListener("click", () => { selected = palette().map((p) => p.name).concat(extras().map((x) => x.name)); render(); changed(); });
    $("pfColoursNone").addEventListener("click", () => { selected = []; render(); changed(); });
    $("pfColoursGoPalette").addEventListener("click", () => {
      if (typeof adminNavigate === "function") adminNavigate("business");
      if (typeof showSettingsSection === "function") setTimeout(() => showSettingsSection("settings-colours"), 60);
    });
    els.grid.addEventListener("change", (e) => {
      const input = e.target;
      if (!input || input.type !== "checkbox") return;
      const name = input.value;
      if (input.checked) { if (!selected.includes(name)) selected.push(name); }
      else { selected = selected.filter((n) => n !== name); }
      render(false);
      changed();
    });
    ["f-colors-required", "f-max-colors", "f-custom-colors"].forEach((id) => {
      $(id).addEventListener("input", changed);
      $(id).addEventListener("change", changed);
    });
    document.addEventListener("admin-palette-changed", () => render());
    render();
  }

  function changed() {
    updateSummary();
    if (typeof updateItemFormDirtyUI === "function") updateItemFormDirtyUI();
    if (typeof scheduleProductPreview === "function") scheduleProductPreview();
  }

  /* Product colours that are no longer in the palette. */
  function extras() {
    const known = new Set(palette().map((p) => p.name.toLowerCase()));
    return own.filter((c) => !known.has(c.name.toLowerCase()));
  }

  function chosenColours() {
    const pal = palette();
    const out = [];
    pal.forEach((p) => { if (selected.includes(p.name)) out.push({ name: p.name, hex: p.hex }); });
    extras().forEach((x) => { if (selected.includes(x.name)) out.push({ name: x.name, hex: x.hex }); });
    return out;
  }

  function updateSummary() {
    const el = $("pfColoursSummary");
    if (!el) return;
    const n = chosenColours().length;
    const bits = [];
    if (n) bits.push(`${n} colour${n === 1 ? "" : "s"}`);
    if ($("f-colors-required").checked && n) bits.push("required");
    if ($("f-custom-colors").checked) bits.push("custom note");
    el.textContent = bits.length ? bits.join(", ") : "None";
    const count = $("pfColoursCount");
    if (count) count.textContent = n ? `${n} chosen` : "None chosen";
    const note = $("pfColoursMigrationNote");
    if (note) note.hidden = !(typeof productColoursAvailable !== "undefined" && productColoursAvailable === false);
  }

  /* Draws the swatch checkboxes. keepFocus=false leaves the DOM alone (the
     ticked state is already right) and only refreshes the summary. */
  function render(redraw) {
    if (!els.grid) return;
    const pal = palette();
    // Names in `selected` follow the palette's spelling once it has loaded.
    selected = selected.map((n) => { const m = pal.find((p) => p.name.toLowerCase() === n.toLowerCase()); return m ? m.name : n; });
    const gone = extras().filter((x) => selected.includes(x.name));
    $("pfColoursEmpty").hidden = pal.length > 0 || gone.length > 0;
    $("pfColoursBulk").hidden = pal.length === 0 && gone.length === 0;
    if (redraw !== false) {
      const tiles = pal.map((p) => ({ name: p.name, hex: p.hex, available: p.available !== false, finish: p.finish, gone: false }))
        .concat(gone.map((x) => ({ name: x.name, hex: x.hex, available: true, finish: "", gone: true })));
      els.grid.innerHTML = tiles.map((t, i) => `
        <label class="pc-swatch${t.available ? "" : " is-unavailable"}" for="pfColour${i}">
          <input id="pfColour${i}" type="checkbox" value="${esc(t.name)}" ${selected.includes(t.name) ? "checked" : ""} aria-label="${esc(t.name)}${t.finish ? ", " + esc(t.finish) : ""}${t.available ? "" : ", out of stock"}${t.gone ? ", no longer in your palette" : ""}"/>
          ${C().dotHtml(t.hex, "pc-dot")}
          <span class="pc-name">${esc(t.name)}</span>
          ${t.available ? "" : '<span class="pc-tag">Out of stock</span>'}
          ${t.gone ? '<span class="pc-tag">Not in palette</span>' : ""}
        </label>`).join("");
    }
    updateSummary();
  }

  /* ===== Hooks used by js/admin-products-form.js ===== */

  function load(row) {
    const r = row || {};
    const list = C().normalizeColours(r.colors);
    const pal = palette();
    own = list;
    selected = list.map((c) => {
      const match = pal.find((p) => p.name.toLowerCase() === c.name.toLowerCase());
      return match ? match.name : c.name;
    });
    if (!$("pfColours")) return;
    $("f-colors-required").checked = r.colors_required === true;
    $("f-max-colors").value = r.max_colors == null ? "" : String(r.max_colors);
    $("f-custom-colors").checked = r.allow_custom_colors === true;
    $("pfColours").open = list.length > 0 || r.colors_required === true || r.allow_custom_colors === true;
    render();
  }

  /* -> { error } | { values } */
  function read() {
    if (!$("pfColours")) return { values: {} };
    const colors = chosenColours();
    const required = $("f-colors-required").checked;
    const maxRaw = $("f-max-colors").value.trim();
    let max = null;
    if (maxRaw !== "") {
      max = Number(maxRaw);
      if (!Number.isInteger(max) || max < 1 || max > 50) return { error: "Max colours must be a whole number from 1 to 50, or blank for no limit." };
    }
    if (required && !colors.length) return { error: "Tick at least one colour, or turn off \"Customers must choose colours\"." };
    return { values: { colors, colors_required: required, max_colors: colors.length ? max : null, allow_custom_colors: $("f-custom-colors").checked } };
  }

  function state() {
    if (!$("pfColours")) return null;
    return { c: selected.slice().sort(), r: $("f-colors-required").checked, m: $("f-max-colors").value, u: $("f-custom-colors").checked };
  }

  function inUse(values) {
    return !!(values && ((values.colors && values.colors.length) || values.colors_required || values.max_colors || values.allow_custom_colors));
  }

  /* Small swatch strip for a product row in the list (max 5 and "+N"). */
  function stripHtml(item) {
    const list = C().normalizeColours(item && item.colors);
    if (!list.length) return "";
    return C().cardStripHtml({ colourOptions: list });
  }

  window.ProductColours = { inject, load, read, state, inUse, stripHtml };
})();
