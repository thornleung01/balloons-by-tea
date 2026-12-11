#!/usr/bin/env node
/* Is everything on the public website editable?
 *
 * Every word and picture on every public page must be one of:
 *   - page content:  data-edit-type="text" (on the element holding the words)
 *                    or data-edit-type="image", with a data-edit-key
 *   - list content:  inside data-edit-list="…" (changed in an admin list)
 *   - fixed:         inside data-edit-fixed (cart, checkout, form messages)
 *
 * Each page is loaded twice with a stand-in database: once with empty lists
 * (the built-in HTML shows) and once with filled lists.
 *
 * Usage: node scripts/check-editable.js   (PW_PATH as in admin-flows-check.js)
 * Exit code: 0 pass, 1 something is not sorted, 2 harness error.
 */
"use strict";
const { start, PAGES, FILLED } = require("./public-pages-harness.js");

const LISTS = ["menu", "categories", "faq", "products", "gallery", "reviews", "contact"];

(async () => {
  const harness = await start();
  const problems = new Set();
  const backgrounds = new Set();
  const sharedTags = new Map();
  try {
    for (const [mode, seed] of [["built-in", {}], ["filled", FILLED]]) {
      for (const file of PAGES) {
        const view = await harness.open(file, { seed });
        const found = await view.page.evaluate((lists) => {
          const out = { bad: [], keys: [], shared: [], backgrounds: [] };
          const covered = (el) => el.closest("[data-edit-list],[data-edit-fixed]");
          const where = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.classList[0] ? "." + el.classList[0] : "");
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            const el = node.parentElement;
            const words = node.textContent.replace(/\s+/g, " ").trim();
            if (!words || el.closest("script,style,noscript,svg,option,template") || covered(el)) continue;
            if (el.dataset.editType !== "text" || !el.dataset.editKey) out.bad.push(`words not sorted: ${where(el)} "${words.slice(0, 40)}"`);
          }
          document.querySelectorAll("img").forEach((img) => {
            if (!covered(img) && (img.dataset.editType !== "image" || !img.dataset.editKey)) out.bad.push(`picture not sorted: ${where(img)}`);
          });
          document.querySelectorAll('[data-edit-type="text"]').forEach((el) => {
            if (!covered(el) && [...el.children].some((c) => c.tagName !== "BR")) out.bad.push(`words box has other elements inside (saving would remove them): ${el.dataset.editKey}`);
          });
          document.querySelectorAll("[data-edit-list]").forEach((el) => {
            if (!lists.includes(el.dataset.editList)) out.bad.push(`unknown list name "${el.dataset.editList}" on ${where(el)}`);
          });
          document.querySelectorAll("[data-edit-key]").forEach((el) => {
            if (covered(el)) return;
            out.keys.push(el.dataset.editKey);
            if (el.hasAttribute("data-edit-shared")) out.shared.push([el.dataset.editKey, el.tagName]);
          });
          document.querySelectorAll("body *").forEach((el) => {
            const bg = getComputedStyle(el).backgroundImage;
            const url = /url\("?([^")]+)/.exec(bg);
            if (url && !url[1].startsWith("data:")) out.backgrounds.push(url[1].split("/").pop());
          });
          return out;
        }, LISTS);
        found.bad.forEach((b) => problems.add(`${file} (${mode}): ${b}`));
        found.keys.filter((k, i) => found.keys.indexOf(k) !== i).forEach((k) => problems.add(`${file} (${mode}): key used twice: ${k}`));
        found.shared.forEach(([key, tag]) => {
          if (sharedTags.has(key) && sharedTags.get(key) !== tag) problems.add(`${file}: shared key ${key} is on a different kind of element`);
          sharedTags.set(key, tag);
        });
        found.backgrounds.forEach((b) => backgrounds.add(b));
        view.errors.forEach((e) => problems.add(`${file} (${mode}): page error: ${e}`));
        await view.close();
      }
    }
  } finally {
    await harness.stop();
  }
  if (backgrounds.size) console.log("Background pictures set by stylesheets (cannot be changed on the page): " + [...backgrounds].join(", "));
  [...problems].forEach((p) => console.log("FAIL " + p));
  console.log(problems.size ? `\n${problems.size} problem(s)` : `\nAll ${PAGES.length} public pages: every word and picture is page content, list content or fixed.`);
  process.exit(problems.size ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
