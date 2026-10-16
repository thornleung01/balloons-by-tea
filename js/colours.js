/* Balloon colours as structured data (public site + shared admin helpers).

   The owner keeps ONE palette (admin: Settings > Colours) in the site_settings
   row `balloon_palette`: a JSON array of
     { name, hex, finish?: 'matte'|'chrome'|'metallic'|'pastel'|'clear', available?: boolean }
   (site_settings.value is text, so it is stored as a JSON string).
   Each product lists the palette colours customers may pick:
     products.colors              [{ name, hex }]
     products.colors_required     boolean
     products.max_colors          int | null
     products.allow_custom_colors boolean
   A cart line / order line carries the customer's picks:
     colors: [{ name, hex }]   colour_note: "text"

   Nothing here changes a product that has no colours: every helper returns
   an empty result for it, so cards, the product page, the cart and checkout
   look exactly as before. Missing palette / missing SQL columns degrade to
   "no colours".

   Exposed as window.AuraColours (plus the global applyProductColours(), which
   js/catalog.js calls from applyProductExtras when this file is loaded).
   Pure helpers first; the browser UI (picker, cart dots, checkout field) is
   at the bottom and only touches the DOM when called. */

(function () {
  "use strict";

  const FINISHES = ["matte", "chrome", "metallic", "pastel", "clear"];
  const NOTE_MAX = 300;        // per-line custom colour note
  const ORDER_NOTE_MAX = 500;  // orders.colour_notes (also capped in SQL)
  const NAME_MAX = 40;

  /* ---------- pure helpers ---------- */

  function normHex(value) {
    let s = String(value == null ? "" : value).trim().toLowerCase();
    if (/^#?[0-9a-f]{3}$/.test(s)) s = s.replace("#", "").split("").map((c) => c + c).join("");
    else if (/^#?[0-9a-f]{6}$/.test(s)) s = s.replace("#", "");
    else return null;
    return "#" + s;
  }

  function luminance(hex) {
    const h = normHex(hex);
    if (!h) return 1;
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const n = (i) => f(parseInt(h.slice(i, i + 2), 16));
    return 0.2126 * n(1) + 0.7152 * n(3) + 0.0722 * n(5);
  }

  /* true when dark text reads better than white on this colour. */
  function isLight(hex) {
    // contrast with white: 1.05 / (L + .05); with black: (L + .05) / .05
    const l = luminance(hex);
    return (l + 0.05) / 0.05 > 1.05 / (l + 0.05);
  }

  function cleanName(name) {
    return String(name == null ? "" : name).replace(/[|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  }

  function nameKey(name) { return cleanName(name).toLowerCase(); }

  /* [{name, hex}] from anything (array, JSON string, null). Bad entries and
     duplicate names are dropped; order is kept. */
  function normalizeColours(raw) {
    let list = raw;
    if (typeof list === "string") { try { list = JSON.parse(list); } catch (e) { list = []; } }
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    list.forEach((c) => {
      if (!c || typeof c !== "object") return;
      const name = cleanName(c.name);
      const hex = normHex(c.hex);
      if (!name || !hex || seen.has(name.toLowerCase())) return;
      seen.add(name.toLowerCase());
      out.push({ name, hex });
    });
    return out;
  }

  /* The palette: [{name, hex, finish, available}]. */
  function normalizePalette(raw) {
    let list = raw;
    if (typeof list === "string") { try { list = JSON.parse(list); } catch (e) { list = []; } }
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    list.forEach((c) => {
      if (!c || typeof c !== "object") return;
      const name = cleanName(c.name);
      const hex = normHex(c.hex);
      if (!name || !hex || seen.has(name.toLowerCase())) return;
      seen.add(name.toLowerCase());
      const finish = FINISHES.includes(c.finish) ? c.finish : "";
      out.push({ name, hex, finish, available: c.available !== false });
    });
    return out;
  }

  function sitePalette() {
    const s = typeof window !== "undefined" && window.SITE_SETTINGS;
    return normalizePalette(s ? s.balloon_palette : null);
  }

  /* A product row's colour settings. Empty colours => everything off. */
  function productColourConfig(row) {
    const options = normalizeColours(row && row.colors);
    const max = Number(row && row.max_colors);
    return {
      options,
      required: options.length > 0 && !!(row && row.colors_required === true),
      max: Number.isInteger(max) && max >= 1 ? Math.min(max, 50) : null,
      custom: !!(row && row.allow_custom_colors === true)
    };
  }

  /* js/catalog.js applyProductExtras() calls this; keys are only added when
     they mean something. (item.colors is already taken by the card art
     preset, hence the "colour" prefix.) */
  function applyProductColours(item, row) {
    if (!item || !row) return item;
    const cfg = productColourConfig(row);
    if (cfg.options.length) {
      item.colourOptions = cfg.options;
      if (cfg.required) item.colourRequired = true;
      if (cfg.max) item.colourMax = cfg.max;
    }
    if (cfg.custom && (cfg.options.length || row.allow_custom_colors === true)) item.colourCustom = true;
    return item;
  }

  /* An item's pickable colours merged with the live palette: the palette
     supplies the current hex, finish and availability; a colour that has
     since been removed from the palette keeps the product's own copy. */
  function resolveOptions(item) {
    const own = (item && item.colourOptions) || [];
    if (!own.length) return [];
    const palette = sitePalette();
    const byName = new Map(palette.map((p) => [p.name.toLowerCase(), p]));
    return own.map((c) => {
      const p = byName.get(c.name.toLowerCase());
      return {
        name: c.name,
        hex: p ? p.hex : c.hex,
        finish: p ? p.finish : "",
        available: p ? p.available !== false : true
      };
    });
  }

  function itemHasColours(item) {
    return !!(item && ((item.colourOptions && item.colourOptions.length) || item.colourCustom));
  }

  /* Needs a choice before it can go in the cart (cards open the product). */
  function itemNeedsColourChoice(item) {
    return !!(item && item.colourRequired && item.colourOptions && item.colourOptions.length);
  }

  function colourLabel(c) {
    return c.finish ? `${c.name}, ${c.finish}` : c.name;
  }

  /* "Blush, Gold, White" */
  function coloursText(colors, sep) {
    return normalizeColours(colors).map((c) => c.name).join(sep || ", ");
  }

  /* Line key fragments. Names are sorted so Blush+Gold = Gold+Blush. */
  function keyParts(line) {
    const parts = [];
    normalizeColours(line && line.colors).map((c) => c.name).sort().forEach((n) => parts.push("c:" + n));
    const note = cleanNote(line && line.colour_note).toLowerCase();
    if (note) parts.push("n:" + note.slice(0, 60));
    return parts;
  }

  function cleanNote(value, max) {
    return String(value == null ? "" : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max || NOTE_MAX);
  }

  /* "Colours: Blush / Gold; Note: ..." for the order summary text. */
  function lineSummaryText(line) {
    const parts = [];
    const names = coloursText(line && line.colors, " / ");
    if (names) parts.push("Colours: " + names);
    const note = cleanNote(line && line.colour_note);
    if (note) parts.push("Colour note: " + note.replace(/\s*\n\s*/g, " "));
    return parts.join(", ");
  }

  function validateSelection(item, state) {
    const count = state.selected.length;
    const note = cleanNote(state.note);
    if (item.colourRequired && !count && !(item.colourCustom && note)) {
      return item.colourCustom ? "Please choose at least one colour, or describe the colours you want." : "Please choose your colours before adding to the cart.";
    }
    if (item.colourMax && count > item.colourMax) return `You can choose up to ${item.colourMax} colours.`;
    return null;
  }

  /* ---------- DOM helpers (public site) ---------- */

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }

  /* A swatch dot. The colour is validated by normHex, so it is safe in a style. */
  function dotHtml(hex, cls) {
    const h = normHex(hex);
    return `<span class="${cls || "colour-dot"}"${h ? ` style="background:${h}"` : ""} aria-hidden="true"></span>`;
  }

  /* Product card strip: first 5 dots and "+N". Empty string for no colours. */
  function cardStripHtml(item) {
    const opts = (item && item.colourOptions) || [];
    if (!opts.length) return "";
    const shown = opts.slice(0, 5);
    const more = opts.length - shown.length;
    return `<div class="product-colours" role="img" aria-label="${esc("Colours: " + opts.map((c) => c.name).join(", "))}">${shown.map((c) => dotHtml(c.hex)).join("")}${more > 0 ? `<span class="product-colours-more" aria-hidden="true">+${more}</span>` : ""}</div>`;
  }

  /* Cart / order summary: small dots with names (and the note). */
  function lineColoursHtml(line) {
    const colors = normalizeColours(line && line.colors);
    const note = cleanNote(line && line.colour_note);
    if (!colors.length && !note) return "";
    const items = colors.map((c) => `<span class="line-colour">${dotHtml(c.hex)}${esc(c.name)}</span>`).join("");
    return `<div class="line-colours">${items}${note ? `<span class="line-colour-note">${esc(note)}</span>` : ""}</div>`;
  }

  /* ----- Orders (admin drawer, print, CSV, messages) ----- */

  function orderLines(order) {
    return Array.isArray(order && order.items) ? order.items.filter((l) => l && typeof l === "object") : [];
  }

  /* Drawer: dots + names (and the line's note) for one order line, wrapped
     for the items table. "" when the line has no colours. */
  function orderLineColoursHtml(line) {
    const inner = lineColoursHtml(line);
    return inner ? `<div class="ord-colours">${inner}</div>` : "";
  }

  /* Plain text for CSV and message templates. One item: "Blush, Gold, White".
     Several: "Garland: Blush, Gold; Arch: White". Notes ride along in
     brackets, and the order-level colour note comes last. "" for none. */
  function orderColoursText(order) {
    const lines = orderLines(order).filter((l) => normalizeColours(l.colors).length || cleanNote(l.colour_note));
    const all = orderLines(order);
    const parts = lines.map((l) => {
      let text = coloursText(l.colors);
      const note = cleanNote(l.colour_note);
      if (note) text += (text ? " " : "") + `(note: ${note.replace(/\s*\n\s*/g, " ")})`;
      return lines.length > 1 || all.length > 1 ? `${l.name || "Item"}: ${text}` : text;
    });
    const orderNote = cleanNote(order && order.colour_notes, ORDER_NOTE_MAX);
    if (orderNote) parts.push(`Colour notes: ${orderNote.replace(/\s*\n\s*/g, " ")}`);
    return parts.join("; ");
  }

  const CHECK_SVG = '<svg class="colour-check" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  /* Builds the picker into `box` (appended). `state` is { selected: [names in
     pick order], note: "" } and is mutated; onChange() fires after each
     change. Returns { validate(): message | null, showError(msg), focusFirst() }. */
  function renderPicker(box, item, state, onChange) {
    const opts = resolveOptions(item);
    const max = item.colourMax || null;
    const required = !!item.colourRequired;
    const group = document.createElement("fieldset");
    group.className = "pd-option-group pd-colours";
    const legend = document.createElement("legend");
    legend.textContent = "Choose colours";
    if (required) {
      const req = document.createElement("span");
      req.className = "pd-colours-required";
      req.textContent = " (required)";
      legend.appendChild(req);
    }
    group.appendChild(legend);

    let counter = null;
    let list = null;
    const inputs = [];
    const error = document.createElement("p");
    error.className = "pd-colours-error";
    error.id = "pdColoursError";
    error.setAttribute("role", "alert");
    error.hidden = true;

    if (opts.length) {
      counter = document.createElement("p");
      counter.className = "pd-colours-count";
      counter.setAttribute("aria-live", "polite");
      group.appendChild(counter);

      list = document.createElement("div");
      list.className = "pd-colour-list";
      opts.forEach((c) => {
        const label = document.createElement("label");
        label.className = "pd-colour" + (c.available ? "" : " is-unavailable");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.name = "pdColour";
        input.value = c.name;
        input.disabled = !c.available;
        input.checked = c.available && state.selected.includes(c.name);
        input.setAttribute("aria-label", colourLabel(c) + (c.available ? "" : ", unavailable"));
        const swatch = document.createElement("span");
        swatch.className = "pd-colour-swatch" + (isLight(c.hex) ? " is-light" : "");
        swatch.style.background = normHex(c.hex) || "";
        swatch.setAttribute("aria-hidden", "true");
        swatch.insertAdjacentHTML("beforeend", CHECK_SVG);
        const name = document.createElement("span");
        name.className = "pd-colour-name";
        name.textContent = c.name;
        label.append(input, swatch, name);
        if (c.finish) {
          const fin = document.createElement("span");
          fin.className = "pd-colour-finish";
          fin.textContent = c.finish;
          label.appendChild(fin);
        }
        if (!c.available) {
          const un = document.createElement("span");
          un.className = "pd-colour-unavailable";
          un.textContent = "Unavailable";
          label.appendChild(un);
        }
        input.addEventListener("change", () => {
          if (input.checked) {
            if (max === 1) {
              state.selected = [c.name];
            } else if (max && state.selected.length >= max) {
              input.checked = false;
              return;
            } else {
              state.selected.push(c.name);
            }
          } else {
            state.selected = state.selected.filter((n) => n !== c.name);
          }
          error.hidden = true;
          sync();
          if (typeof onChange === "function") onChange();
        });
        inputs.push({ input, name: c.name, available: c.available });
        list.appendChild(label);
      });
      group.appendChild(list);
    }

    let noteInput = null;
    if (item.colourCustom) {
      const wrap = document.createElement("div");
      wrap.className = "pd-colour-note";
      const lab = document.createElement("label");
      lab.setAttribute("for", "pdColourNote");
      lab.textContent = opts.length ? "Other colours or details (optional)" : "Describe the colours you want";
      noteInput = document.createElement("textarea");
      noteInput.id = "pdColourNote";
      noteInput.rows = 2;
      noteInput.maxLength = NOTE_MAX;
      noteInput.placeholder = "e.g. a darker pink, or match my party theme";
      noteInput.value = state.note || "";
      noteInput.addEventListener("input", () => {
        state.note = noteInput.value;
        error.hidden = true;
        if (typeof onChange === "function") onChange();
      });
      wrap.append(lab, noteInput);
      group.appendChild(wrap);
    }
    group.appendChild(error);
    box.appendChild(group);

    function sync() {
      const n = state.selected.length;
      inputs.forEach((x) => {
        x.input.checked = x.available && state.selected.includes(x.name);
        x.input.disabled = !x.available || (!!max && max > 1 && n >= max && !x.input.checked);
        const label = x.input.closest(".pd-colour");
        if (label) label.classList.toggle("is-capped", x.available && x.input.disabled);
      });
      if (counter) {
        counter.textContent = max ? `${n} of ${max} chosen` : (n ? `${n} chosen` : "Pick as many as you like");
        counter.classList.toggle("is-full", !!max && n >= max);
      }
    }
    sync();

    return {
      validate() { return validateSelection(item, state); },
      showError(msg) { error.textContent = msg; error.hidden = false; },
      focusFirst() {
        const target = inputs.find((x) => !x.input.disabled) || null;
        if (target) target.input.focus(); else if (noteInput) noteInput.focus();
        group.scrollIntoView && group.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };
  }

  /* The picks as cart-line fields: { colors?, colour_note? }. */
  function selectionToLine(item, state) {
    const opts = resolveOptions(item);
    const out = {};
    const colors = state.selected.map((n) => opts.find((o) => o.name === n)).filter((o) => o && o.available !== false).map((o) => ({ name: o.name, hex: normHex(o.hex) }));
    if (colors.length) out.colors = colors;
    const note = item.colourCustom ? cleanNote(state.note) : "";
    if (note) out.colour_note = note;
    return out;
  }

  /* ----- Checkout: optional overall "Colour notes" textarea -----
     Injected by script (no markup in 11 pages), shown when the shop has a
     palette or the cart has colours, and placed before the Notes field. */
  function syncCheckoutField() {
    const form = document.getElementById("checkoutForm");
    if (!form) return;
    let cart = [];
    try { cart = typeof getCart === "function" ? getCart() : []; } catch (e) { cart = []; }
    const wanted = sitePalette().length > 0 || cart.some((l) => normalizeColours(l.colors).length || cleanNote(l.colour_note));
    let field = document.getElementById("checkoutColourNotesField");
    if (!wanted) { if (field) field.hidden = true; return; }
    if (!field) {
      const notes = form.querySelector("#notes");
      const anchor = notes && notes.closest(".field");
      if (!anchor) return;
      field = document.createElement("div");
      field.className = "field full";
      field.id = "checkoutColourNotesField";
      field.innerHTML = `<label for="colourNotes">Colour notes (optional)</label>
        <textarea id="colourNotes" name="colour_notes" maxlength="${ORDER_NOTE_MAX}" rows="2" placeholder="Overall colour theme, colours to avoid, a photo reference..."></textarea>`;
      anchor.parentNode.insertBefore(field, anchor);
    }
    field.hidden = false;
  }

  function checkoutColourNotes(form) {
    const el = form && form.querySelector ? form.querySelector("#colourNotes") : null;
    const field = document.getElementById("checkoutColourNotesField");
    if (!el || (field && field.hidden)) return "";
    return cleanNote(el.value, ORDER_NOTE_MAX);
  }

  const api = {
    FINISHES, NOTE_MAX, ORDER_NOTE_MAX, NAME_MAX,
    normHex, luminance, isLight, cleanName, nameKey, cleanNote,
    normalizeColours, normalizePalette, sitePalette, productColourConfig, applyProductColours,
    resolveOptions, itemHasColours, itemNeedsColourChoice, colourLabel, coloursText, keyParts, lineSummaryText,
    validateSelection, cardStripHtml, lineColoursHtml, dotHtml, renderPicker, selectionToLine,
    orderLines, orderLineColoursHtml, orderColoursText,
    syncCheckoutField, checkoutColourNotes, esc
  };
  if (typeof window !== "undefined") {
    window.AuraColours = api;
    window.applyProductColours = applyProductColours;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
