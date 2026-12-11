/*
  Shows the website changes saved from the admin: words, photos, hidden
  parts, and older size / colour / position changes. This is the "read" half
  only; the "write" half is js/page-editor.js, which only admin.html loads.
  Fetched once, applied to [data-edit-key] elements, and does nothing if
  Supabase isn't configured or nothing has been saved, so a page with no
  saved rows renders exactly as written.

  Rows are keyed (page, element_key, property). Page "*" holds changes to
  shared parts (header, footer, logo) and beats a page's own row for the
  same element and property.
*/

let LAYOUT_OVERRIDES = {};

/* document.body.dataset.page alone isn't fine-grained enough: the 4 legacy
   category pages and category.html all share data-page="categories", and
   all-products.html/category.html share the generic shop template, so
   keying overrides off data-page would make editing one category's hero
   bleed into every other category. data-collection (already on every
   category-style page for catalog filtering) is unique per real category;
   category.html's "category-template" value needs the ?slug= query param
   appended on top of that to separate one admin-added category from
   another. Every other page has no data-collection and falls back to
   data-page unchanged (e.g. index.html stays "home"). */
function currentLayoutPage() {
  const collection = document.body.dataset.collection;
  if (collection === "category-template") {
    const slug = new URLSearchParams(location.search).get("slug") || "all";
    return "category:" + slug;
  }
  if (collection) return collection;
  return document.body.dataset.page || "";
}

/* {element_key: {property: value}} with the shared ("*") rows on top. */
function mergeLayoutRows(rows) {
  const map = {};
  const add = (row) => {
    if (!map[row.element_key]) map[row.element_key] = {};
    map[row.element_key][row.property] = row.value;
  };
  rows.filter((r) => r.page !== "*").forEach(add);
  rows.filter((r) => r.page === "*").forEach(add);
  return map;
}

async function loadLayoutOverrides() {
  const client = typeof getSupabaseClient === "function" ? getSupabaseClient() : null;
  if (!client) return false;

  try {
    const { data, error } = await client.from("layout_overrides").select("*").in("page", ["*", currentLayoutPage()]);
    if (error) throw error;
    LAYOUT_OVERRIDES = mergeLayoutRows(data || []);
    return true;
  } catch (err) {
    console.warn("[Balloons by Tea] Could not load layout overrides.", err);
    return false;
  }
}

/* Safe to run more than once: app.js applies as soon as the rows arrive and
   again after the lists are drawn. */
function applyLayoutOverrides() {
  document.querySelectorAll("[data-edit-key]").forEach((el) => {
    const overrides = LAYOUT_OVERRIDES[el.dataset.editKey];
    if (!overrides) return;

    if (overrides.hidden === "true") {
      el.style.display = "none";
      return;
    }
    if (overrides.text != null) el.textContent = overrides.text;
    if (overrides.image && el.tagName === "IMG" && el.getAttribute("src") !== overrides.image) {
      el.removeAttribute("srcset");
      el.removeAttribute("sizes");
      el.src = overrides.image;
    }
    if (overrides["padding-bottom"]) el.style.paddingBottom = overrides["padding-bottom"];
    if (overrides["font-size"]) el.style.fontSize = overrides["font-size"];
    if (overrides["font-family"]) el.style.fontFamily = overrides["font-family"];
    if (overrides["text-color"]) el.style.color = overrides["text-color"];
    if (overrides["bg-color"]) el.style.backgroundColor = overrides["bg-color"];
    if (overrides.order) el.style.order = overrides.order;

    // translate (position) and scale (size) share one transform — must be
    // composed together rather than each overwriting el.style.transform
    // in isolation, or whichever applies second would wipe out the other.
    const tx = overrides["translate-x"];
    const ty = overrides["translate-y"];
    const scale = overrides.scale;
    if (tx || ty || scale) {
      const parts = [];
      if (tx || ty) parts.push(`translate(${tx || "0px"}, ${ty || "0px"})`);
      if (scale) parts.push(`scale(${scale})`);
      el.style.transform = parts.join(" ");
    }
  });
}
