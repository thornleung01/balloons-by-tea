#!/usr/bin/env node
/* Do saved website changes still show on the public pages?
 *
 * Loads real pages with a stand-in database holding saved changes of every
 * kind and checks what a visitor sees.
 *
 * Usage: node scripts/public-pages-check.js   (PW_PATH as in admin-flows-check.js)
 * Exit code: 0 pass, 1 failures, 2 harness error.
 */
"use strict";
const { start, PAGES, FILLED } = require("./public-pages-harness.js");

const row = (page, element_key, property, value) => ({ id: Math.random(), page, element_key, property, value });
const SAVED = [
  // Older changes of every kind, on the home page.
  row("home", "hero-subtext", "text", "Saved words"),
  row("home", "hero-subtext", "font-size", "30px"),
  row("home", "hero-subtext", "font-family", "Georgia"),
  row("home", "hero-subtext", "text-color", "rgb(1, 2, 3)"),
  row("home", "hero-cta", "bg-color", "rgb(4, 5, 6)"),
  row("home", "hero-cta", "translate-x", "5px"),
  row("home", "hero-cta", "scale", "1.1"),
  row("home", "collections", "padding-bottom", "123px"),
  row("home", "collections-heading", "order", "2"),
  row("home", "best-sellers", "hidden", "true"),
  row("home", "hero-mascot-img", "image", "https://img.test/new.png"),
  // Shared parts.
  row("home", "footer-heading-follow", "text", "Home only"),
  row("*", "footer-heading-follow", "text", "Everywhere"),
  row("about", "footer-heading-contact", "text", "About only"),
  row("home", "footer-heading-categories", "hidden", "true"),
  row("*", "footer-heading-categories", "hidden", "false")
];

(async () => {
  const harness = await start();
  let failures = 0;
  async function check(name, file, options, fn) {
    let view;
    try {
      view = await harness.open(file, options);
      await fn(view.page);
      if (view.errors.length) throw new Error("page errors: " + view.errors.join(" | "));
      console.log("ok   " + name);
    } catch (e) {
      failures++;
      console.log("FAIL " + name + ": " + e.message.split("\n")[0]);
    }
    if (view) await view.close();
  }
  const equal = (got, want, what) => { if (got !== want) throw new Error(`${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); };
  const style = (page, key, prop) => page.$eval(`[data-edit-key="${key}"]`, (el, p) => el.style[p], prop);
  const words = (page, key) => page.$eval(`[data-edit-key="${key}"]`, (el) => el.textContent);
  const seed = Object.assign({}, FILLED, { layout_overrides: SAVED });

  await check("saved-changes-of-every-kind", "index.html", { seed }, async (page) => {
    equal(await words(page, "hero-subtext"), "Saved words", "words");
    equal(await style(page, "hero-subtext", "fontSize"), "30px", "size");
    equal(await style(page, "hero-subtext", "fontFamily"), "Georgia", "font");
    equal(await style(page, "hero-subtext", "color"), "rgb(1, 2, 3)", "colour");
    equal(await style(page, "hero-cta", "backgroundColor"), "rgb(4, 5, 6)", "background");
    equal(await style(page, "hero-cta", "transform"), "translate(5px, 0px) scale(1.1)", "position and size");
    equal(await style(page, "collections", "paddingBottom"), "123px", "spacing");
    equal(await style(page, "collections-heading", "order"), "2", "order");
    equal(await style(page, "best-sellers", "display"), "none", "hidden section");
    equal(await page.$eval('[data-edit-key="hero-mascot-img"]', (el) => el.getAttribute("src")), "https://img.test/new.png", "photo");
  });

  await check("shared-change-beats-the-page's-own", "index.html", { seed }, async (page) => {
    equal(await words(page, "footer-heading-follow"), "Everywhere", "shared words");
    equal(await style(page, "footer-heading-categories", "display"), "", "shared show again");
  });

  await check("shared-change-shows-on-another-page", "faq.html", { seed }, async (page) => {
    equal(await words(page, "footer-heading-follow"), "Everywhere", "shared words");
    equal(await words(page, "footer-heading-contact"), "Get in touch", "another page's own change");
  });

  await check("page's-own-change-still-applies", "about.html", { seed }, async (page) => {
    equal(await words(page, "footer-heading-contact"), "About only", "own words");
  });

  await check("saved-photo-shows-while-products-still-load", "index.html", { seed, hang: ["products"] }, async (page) => {
    equal(await page.$eval('[data-edit-key="hero-mascot-img"]', (el) => el.getAttribute("src")), "https://img.test/new.png", "photo");
    equal(await words(page, "hero-subtext"), "Saved words", "words");
  });

  await check("failed-load-leaves-the-built-in-page", "index.html", { seed, fail: { "layout_overrides:select": "offline" } }, async (page) => {
    equal(await style(page, "best-sellers", "display"), "", "section");
    equal(await page.$eval('[data-edit-key="hero-mascot-img"]', (el) => el.getAttribute("src")), "images/hero-mascot.webp", "photo");
  });

  for (const file of PAGES) {
    await check("opens-cleanly " + file, file, { seed }, async (page) => {
      equal(await page.$$eval("#editModeToggle, script[src*='edit-mode'], script[src*='page-editor']", (n) => n.length), 0, "editor code on a public page");
    });
  }

  await harness.stop();
  console.log(failures ? `\n${failures} failure(s)` : "\nAll public page checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
