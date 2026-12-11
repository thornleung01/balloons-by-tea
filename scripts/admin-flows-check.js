#!/usr/bin/env node
/* Admin action check: does every thing the owner can DO still work?
 *
 * Serves the repo on a random local port, swaps Supabase for an in-memory fake
 * that really applies inserts / updates / deletes, then drives admin.html like
 * a person would and checks what ended up in the "database".
 *
 * Usage: node scripts/admin-flows-check.js [--only name,name]
 * Needs Playwright to run: set PW_PATH to the playwright module folder, or
 * have `playwright` resolvable. Exit code: 0 pass, 1 failures, 2 harness error.
 * The database is a stand-in, so one hands-on check on the real site is still
 * needed before shipping.
 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

let playwright;
try { playwright = require(process.env.PW_PATH || "playwright"); }
catch (e) { console.error("Playwright not found. Set PW_PATH to the playwright module folder or install it."); process.exit(2); }

const onlyArg = process.argv.indexOf("--only");
const ONLY = onlyArg === -1 ? null : process.argv[onlyArg + 1].split(",");

const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".otf": "font/otf", ".ttf": "font/ttf", ".json": "application/json" };
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]); if (p === "/") p = "/index.html";
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": mime[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const STUB = require("./fake-supabase.js");


function assert(cond, message) { if (!cond) throw new Error(message); }

(async () => {
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + srv.address().port;
  const browser = await playwright.chromium.launch();
  let failures = 0, ran = 0;

  async function run(name, fn, { signedOut = false, breakFile = null, role = null, seed = null } = {}) {
    if (ONLY && !ONLY.includes(name)) return;
    ran++;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
    await ctx.route(/cdn\.jsdelivr\.net/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await ctx.route(/fonts\.(googleapis|gstatic)|google|clarity|supabase\.co/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await ctx.route(/img\.test/, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    if (signedOut) await ctx.addInitScript("window.__NO_SESSION = true;");
    if (seed) await ctx.addInitScript(`window.__SEED = ${JSON.stringify(seed)};`);
    if (role) await ctx.addInitScript(`window.__ROLE = ${JSON.stringify(role)};`);
    await ctx.addInitScript(STUB);
    if (breakFile) {
      await ctx.route("**/" + breakFile, (r) => r.fulfill({ status: 200, contentType: "text/javascript",
        body: fs.readFileSync(path.join(root, breakFile), "utf8") + '\nonAdminInit(() => { throw new Error("broken on purpose"); });' }));
    }
    const page = await ctx.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(base + "/admin.html", { waitUntil: "load" });
      await page.waitForTimeout(800);
      await fn(page, helpers(page));
      assert(!errors.length, "page errors: " + errors.join(" | "));
      console.log("ok   " + name);
    } catch (e) {
      failures++;
      console.log("FAIL " + name + ": " + e.message.split("\n")[0] + (errors.length ? "  [page errors: " + errors.join(" | ") + "]" : ""));
    }
    await ctx.close();
  }

  function helpers(page) {
    return {
      async go(screen) {
        await page.click(`#adminNav [data-tab="${screen}"]`);
        await page.waitForTimeout(600);
        if (screen === "website") await page.evaluate(() => document.querySelectorAll(".website-section").forEach((d) => { d.open = true; }));
      },
      async db() { return page.evaluate(() => window.__db); },
      async settle() { await page.waitForTimeout(900); },
      async confirm(re) { await page.locator(".aui-backdrop button", { hasText: re }).last().click(); },
      async openOrder(id) {
        await page.evaluate((id) => adminNavigate("orders", { orderId: id }), id);
        await page.waitForTimeout(900);
      }
    };
  }

  const photo = { name: "p.png", mimeType: "image/png", buffer: PNG };

  /* What a visitor sees on a public page with these tables. */
  async function visit(file, tables, read) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    await ctx.route(/cdn\.jsdelivr\.net/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await ctx.route(/fonts\.(googleapis|gstatic)|google|clarity|supabase\.co/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await ctx.route(/img\.test/, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await ctx.addInitScript(`window.__SEED = ${JSON.stringify(tables)}; window.__NO_SESSION = true;`);
    await ctx.addInitScript(STUB);
    const page = await ctx.newPage();
    await page.goto(base + "/" + file, { waitUntil: "load" });
    await page.waitForTimeout(800);
    const result = await read(page);
    await ctx.close();
    return result;
  }
  const row = (id, page, element_key, property, value) => ({ id, page, element_key, property, value });
  const text = (page, selector) => page.locator(selector).first().innerText();

  await run("sign-in", async (page, h) => {
    await page.fill("#loginEmail", "owner@test.dev");
    await page.fill("#loginPassword", "correct horse");
    await page.press("#loginPassword", "Enter");
    await h.settle();
    assert(await page.locator("#dashboardView").isVisible(), "dashboard not shown after signing in");
  }, { signedOut: true });

  await run("forgot-password", async (page) => {
    await page.click("#forgotPasswordBtn");
    assert(await page.locator("#forgotEmail").isVisible(), "reset form not shown");
  }, { signedOut: true });

  await run("one-broken-part", async (page, h) => {
    assert(await page.locator("#dashboardView").isVisible(), "a failing setup step blocked the dashboard");
    await h.openOrder("1");
    await page.selectOption("#odStatus", "contacted");
    await h.settle();
    assert((await h.db()).orders[0].status === "contacted", "orders stopped working");
  }, { breakFile: "js/admin-faq.js" });

  await run("order-status", async (page, h) => {
    await h.openOrder("1");
    await page.selectOption("#odStatus", "contacted");
    await h.settle();
    assert((await h.db()).orders[0].status === "contacted", "status not saved");
  });

  await run("record-payment", async (page, h) => {
    await h.openOrder("1");
    await page.fill(".pay-amount", "50");
    await page.click("[data-pay-submit]");
    await h.settle();
    const o = (await h.db()).orders[0];
    assert(o.amount_paid === 50 && o.payment_status === "deposit_paid", "got " + o.amount_paid + " / " + o.payment_status);
  });

  await run("mark-paid-in-full", async (page, h) => {
    await h.openOrder("1");
    await page.click('[data-pay-quick="balance"]');
    await h.confirm(/Mark paid/);
    await h.settle();
    const o = (await h.db()).orders[0];
    assert(o.amount_paid === 120 && o.payment_status === "paid", "got " + o.amount_paid + " / " + o.payment_status);
  });

  await run("private-note", async (page, h) => {
    await h.openOrder("1");
    await page.fill("#orderAdminNotes-1", "call after 5");
    await page.click("#orderDrawerNotes .order-admin-notes-save");
    await h.settle();
    assert((await h.db()).orders[0].admin_notes === "call after 5", "note not saved");
  });

  await run("orders-new-first", async (page) => {
    const names = () => page.locator("tr.order-row .c-name").allInnerTexts();
    const open = (await names()).join(", ");
    assert(open === "Ann Lee, Cy Day, Bo Chen", "open list should be new, then soonest, then undated: " + open);
    assert(/1 new/.test(await page.locator('#adminNav [data-tab="orders"]').innerText()), "new count missing");
    await page.selectOption("#orderShow", "fulfilled");
    await page.waitForTimeout(600);
    assert((await names()).join() === "Di Past", "Fulfilled filter wrong: " + (await names()).join());
  });

  await run("open-from-list-and-back", async (page) => {
    await page.click('button[data-open-id="1"]');
    await page.waitForTimeout(900);
    assert(await page.locator("#orderDrawer").isVisible() && !(await page.locator("#ordersListView").isVisible()), "order did not open");
    await page.click("#orderBackBtn");
    await page.waitForTimeout(600);
    assert(await page.locator("#ordersListView").isVisible() && !(await page.locator("#orderDrawer").isVisible()), "did not go back");
  });

  await run("order-price-keeps-payments", async (page, h) => {
    await h.openOrder("2");
    assert(await page.locator("#odTotal").isVisible(), "an order with no price should show the price fields");
    await page.fill("#odTotal", "400");
    await page.click("#odSavePayment");
    await h.settle();
    const o = (await h.db()).orders[1];
    assert(o.total_amount === 400 && o.amount_paid === 50 && o.payment_status === "deposit_paid", "got " + o.total_amount + " / " + o.amount_paid + " / " + o.payment_status);
  });

  await run("product-add-photo", async (page, h) => {
    await h.go("products");
    await page.click("#addProductBtn");
    await page.selectOption("#f-collection", "birthday");
    await page.fill("#f-name", "Blue Column");
    await page.fill("#f-price", "45");
    await page.setInputFiles("#f-photo", photo);
    await page.waitForTimeout(500);
    await page.click("#saveBtn");
    await page.waitForTimeout(1500);
    const p = (await h.db()).products.find((x) => x.name === "Blue Column");
    assert(p, "product not saved");
    assert(Number(p.price) === 45 && p.image_url, "price or photo missing: " + p.price + " " + p.image_url);
  });

  await run("product-edit-keeps-fields", async (page, h) => {
    await h.go("products");
    await page.click('.edit-btn[data-id="1"]');
    await page.waitForTimeout(500);
    await page.fill("#f-name", "Gold Arch XL");
    await page.click("#saveBtn");
    await page.waitForTimeout(1200);
    const p = (await h.db()).products.find((x) => x.id === 1);
    assert(p.name === "Gold Arch XL", "name not saved: " + p.name);
    assert(Number(p.sale_price) === 99 && Number(p.stock) === 2 && p.featured === true, "sale price, stock or featured lost");
    assert((p.variants || []).length === 1 && (p.addons || []).length === 1 && (p.tags || []).length === 1, "variants, add-ons or tags lost");
  });

  await run("product-sale-toggle", async (page, h) => {
    await h.go("products");
    await page.click('.edit-btn[data-id="1"]');
    await page.waitForTimeout(500);
    assert(await page.isChecked("#f-on-sale"), "On sale should be ticked for a product that has a sale price");
    assert(await page.isVisible("#f-sale-price") && (await page.inputValue("#f-sale-price")) === "99", "sale price box should show 99");
    assert(await page.isVisible("#f-on-sale"), "On sale tick should be visible without opening More options");
    await page.uncheck("#f-on-sale");
    assert(!(await page.isVisible("#f-sale-price")), "sale price box should hide when unticked");
    await page.click("#saveBtn");
    await page.waitForTimeout(1200);
    assert((await h.db()).products.find((x) => x.id === 1).sale_price == null, "sale price should be cleared");

    await page.click("#addProductBtn");
    await page.fill("#f-name", "Sale Test");
    await page.fill("#f-price", "50");
    assert(!(await page.isChecked("#f-on-sale")) && !(await page.isVisible("#f-sale-price")), "a new product should start not on sale");
    await page.check("#f-on-sale");
    await page.click("#saveBtn");
    await page.waitForTimeout(600);
    assert(/sale price/i.test(await page.textContent("#formStatus")), "should ask for a sale price: " + (await page.textContent("#formStatus")));
    assert(!(await h.db()).products.find((x) => x.name === "Sale Test"), "should not save without a sale price");
    await page.fill("#f-sale-price", "60");
    await page.click("#saveBtn");
    await page.waitForTimeout(600);
    assert(/lower/i.test(await page.textContent("#formStatus")), "should refuse a sale price above the price");
    await page.fill("#f-sale-price", "40");
    await page.click("#saveBtn");
    await page.waitForTimeout(1500);
    const p = (await h.db()).products.find((x) => x.name === "Sale Test");
    assert(p && Number(p.sale_price) === 40, "sale price 40 not saved: " + (p && p.sale_price));
  });

  await run("product-hide", async (page, h) => {
    await h.go("products");
    await page.evaluate(() => document.querySelector('.active-toggle[data-id="1"]').click());
    await h.settle();
    assert((await h.db()).products[0].active === false, "still shown");
  });

  await run("product-delete", async (page, h) => {
    await h.go("products");
    await page.click('.delete-btn[data-id="1"]');
    await h.confirm(/Delete/);
    await h.settle();
    const p = (await h.db()).products.find((x) => x.id === 1);
    assert(!p || p.deleted_at, "not deleted");
  });

  await run("contact-save", async (page, h) => {
    await h.go("website");
    await page.fill("#s-contact_phone", "+1 416 555 1234");
    await page.click("#saveSettingsBtn");
    await h.settle();
    const rows = (await h.db()).site_settings;
    const get = (k) => (rows.find((r) => r.key === k) || {}).value;
    assert(/416/.test(get("contact_phone") || ""), "phone not saved");
    assert(get("hero_heading") === "Keep me" && get("about_intro_1") === "Keep me too", "other website text changed");
    assert(!rows.some((r) => /^theme_|^seo_/.test(r.key)), "theme or SEO values were written");
  });

  await run("faq-add", async (page, h) => {
    await h.go("website");
    await page.fill("#fq-question", "Do you deliver?");
    await page.fill("#fq-answer", "Yes.");
    await page.click("#saveFaqBtn");
    await h.settle();
    assert((await h.db()).faq_items.some((f) => f.question === "Do you deliver?"), "question not saved");
  });

  const FAQ_EDITS = [row(1, "faq", "faq-q-1", "font-size", "30px"), row(2, "faq", "faq-q-2", "text", "Saved second question"), row(3, "faq", "faq-q-3", "hidden", "true")];
  const faqLook = (page) => page.$$eval(".faq-list .faq-item", (items) => items.filter((d) => d.querySelector("summary").style.display !== "none").map((d) => ({
    q: d.querySelector("summary").textContent.trim(), size: d.querySelector("summary").style.fontSize,
    a: Array.from(d.querySelectorAll(".faq-answer p")).map((p) => p.textContent.replace(/\s+/g, " ").trim()), bold: d.querySelectorAll("strong").length, open: d.open
  })));
  await run("faq-copy-looks-the-same", async (page, h) => {
    await h.go("website");
    await page.click("#faqList .copy-website-btn");
    await page.waitForTimeout(1500);
    const db = await h.db();
    assert(db.faq_items.length > 3, "questions not copied");
    const before = await visit("faq.html", { faq_items: [], layout_overrides: FAQ_EDITS }, faqLook);
    const after = await visit("faq.html", { faq_items: db.faq_items, layout_overrides: db.layout_overrides }, faqLook);
    assert(before.some((i) => i.bold), "test page has no bold words");
    assert(JSON.stringify(before) === JSON.stringify(after), "page differs after copying: " + JSON.stringify(before.find((b, i) => JSON.stringify(b) !== JSON.stringify(after[i]))) + " vs " + JSON.stringify(after.find((a, i) => JSON.stringify(a) !== JSON.stringify(before[i]))));
  }, { seed: { faq_items: [], layout_overrides: FAQ_EDITS } });

  await run("old-page-words-removed-on-save", async (page, h) => {
    await h.go("website");
    assert(/old@x\.test/.test(await text(page, "#web-contact .covering-note")), "contact note missing");
    assert(/Old question words/.test(await text(page, "#faqList .covering-note")), "question note missing");
    await page.click("#saveSettingsBtn");
    await h.settle();
    await page.click('#faqList .edit-btn[data-id="1"]');
    await page.click("#saveFaqBtn");
    await h.settle();
    const db = await h.db();
    assert(db.layout_overrides.length === 0, "old words still saved: " + JSON.stringify(db.layout_overrides));
    assert(db.layout_overrides_history.length === 2, "removed words not recorded");
    assert(!(await page.locator(".covering-note").count()), "note still showing");
  }, { seed: { site_settings: [{ key: "contact_email", value: "new@x.test" }], layout_overrides: [row(1, "home", "footer-contact-email", "text", "old@x.test"), row(2, "faq", "faq-q:1", "text", "Old question words")] } });

  await run("category-add-edit-delete", async (page, h) => {
    await h.go("website");
    assert(!(await page.locator("#categoryList .delete-btn").count()), "a built-in category can be deleted");
    await page.fill("#cat-title", "Baby Shower");
    await page.setInputFiles("#cat-photo", photo);
    await page.click("#saveCategoryBtn");
    await page.waitForTimeout(1500);
    let added = (await h.db()).collections.find((c) => c.slug === "baby-shower");
    assert(added && added.is_legacy === false && added.sort_order === 1 && /img\.test/.test(added.card_image_url), "category not added: " + JSON.stringify(added));
    assert(await page.locator('#f-collection option[value="baby-shower"]').count(), "product form not told");
    await page.locator("#categoryList .admin-item-row", { hasText: "Baby Shower" }).locator(".edit-btn").click();
    await page.fill("#cat-tagline", "Little ones");
    await page.click("#saveCategoryBtn");
    await h.settle();
    assert((await h.db()).collections.find((c) => c.slug === "baby-shower").tagline === "Little ones", "tagline not saved");
    await page.locator("#categoryList .admin-item-row", { hasText: "Baby Shower" }).locator(".delete-btn").click();
    await h.confirm(/Delete category/);
    await h.settle();
    assert(!(await h.db()).collections.some((c) => c.slug === "baby-shower"), "not deleted");
  });

  await run("category-copy", async (page, h) => {
    await h.go("website");
    await page.click("#categoryList .copy-website-btn");
    await h.settle();
    const cats = (await h.db()).collections;
    assert(cats.map((c) => c.slug).join() === "anniversary,birthday,kids,other-occasions" && cats.every((c) => c.is_legacy), "wrong copy: " + JSON.stringify(cats));
    const titles = await visit("index.html", { collections: cats }, (p) => p.$$eval(".shop-card h3", (n) => n.map((e) => e.textContent.trim())));
    const builtIn = await visit("index.html", { collections: [] }, (p) => p.$$eval(".shop-card h3", (n) => n.map((e) => e.textContent.trim())));
    assert(titles.join() === builtIn.join(), "home page cards differ: " + titles + " / " + builtIn);
  }, { seed: { collections: [] } });

  await run("menu-copy-add-check-hide", async (page, h) => {
    await h.go("website");
    await page.click("#menuList .copy-website-btn");
    await h.settle();
    const labels = (items) => items.map((n) => n.label).join();
    const builtIn = await visit("index.html", { nav_items: [] }, (p) => p.$$eval("#navLinks a", (n) => n.map((a) => a.textContent.trim())));
    assert(labels((await h.db()).nav_items) === builtIn.join(), "menu not copied");
    await page.fill("#menu-label", "Bad");
    await page.fill("#menu-href", "javascript:alert(1)");
    await page.click("#saveMenuBtn");
    await h.settle();
    assert(!(await h.db()).nav_items.some((n) => n.label === "Bad"), "an unsafe link was saved");
    assert(/https/.test(await page.locator("#menuStatus").innerText()), "refusal not explained");
    await page.fill("#menu-label", "Gallery");
    await page.fill("#menu-href", "gallery.html");
    await page.click("#saveMenuBtn");
    await h.settle();
    await page.locator("#menuList .admin-item-row", { hasText: "Gallery" }).locator(".menu-visible").uncheck();
    await h.settle();
    const added = (await h.db()).nav_items.find((n) => n.label === "Gallery");
    assert(added && added.visible === false && added.sort_order === builtIn.length, "link wrong: " + JSON.stringify(added));
  });

  await run("review-add-hide-feature-delete", async (page, h) => {
    await h.go("website");
    await page.fill("#rev-name", "Ann");
    await page.fill("#rev-body", "Lovely balloons");
    await page.selectOption("#rev-rating", "5");
    await page.click("#saveReviewBtn");
    await h.settle();
    let r = (await h.db()).reviews[0];
    assert(r && r.published === true && r.rating === 5 && r.source === "manual", "review not added: " + JSON.stringify(r));
    const shown = await visit("index.html", { reviews: [r] }, (p) => p.locator("#reviews").innerText());
    assert(/Lovely balloons/.test(shown), "review not on the website");
    await page.uncheck("#reviewList .review-published");
    await page.check("#reviewList .review-featured");
    await h.settle();
    r = (await h.db()).reviews[0];
    assert(r.published === false && r.featured === true, "show/feature not saved");
    await page.click("#reviewList .delete-btn");
    await h.confirm(/Delete review/);
    await h.settle();
    assert((await h.db()).reviews.length === 0, "not deleted");
  });

  await run("balloon-colours", async (page, h) => {
    await h.go("website");
    await page.fill("#bal-name", "Blush");
    await page.fill("#bal-hex", "#ffc0cb");
    await page.click("#saveBalloonBtn");
    await h.settle();
    const palette = async () => JSON.parse(((await h.db()).site_settings.find((r) => r.key === "balloon_palette") || {}).value || "[]");
    assert((await palette()).some((c) => c.name === "Blush" && c.hex === "#ffc0cb"), "colour not added");
    await page.click("#balloonList .delete-btn");
    await h.confirm(/Delete colour/);
    await h.settle();
    assert((await palette()).length === 0, "colour not removed");
  });

  await run("website-colours", async (page, h) => {
    await h.go("website");
    await page.fill("#t-theme_coral", "#336699");
    await page.click("#saveThemeBtn");
    await h.settle();
    const get = async (k) => ((await h.db()).site_settings.find((r) => r.key === k) || {}).value;
    assert((await get("theme_coral")) === "#336699", "colour not saved");
    assert((await get("theme_brown")) === undefined, "an unchanged colour was saved");
    await page.click("#resetThemeBtn");
    await h.confirm(/Back to original/);
    await h.settle();
    assert((await get("theme_coral")) === "", "colour not reset");
  });

  /* ----- Edit website (the editor over the framed page) ----- */
  const site = (page) => page.frameLocator("#peFrame");
  const key = (page, k) => site(page).locator(`[data-edit-key="${k}"]`).first();
  const boxText = (page) => page.locator("#peBox").innerText();
  const act = (page, name) => page.click(`#peBox [data-act="${name}"]`);
  async function ready(page) {
    await page.waitForFunction(() => {
      const f = document.getElementById("peFrame");
      return f.contentDocument && f.contentDocument.documentElement && f.contentDocument.documentElement.dataset.siteReady && f.contentDocument.documentElement.hasAttribute("data-pe-on");
    }, null, { timeout: 10000 });
  }
  /* A save reloads the framed page; wait for that, then for it to be ready. */
  async function saved(page, name) {
    await page.evaluate(() => { document.getElementById("peFrame").contentDocument.documentElement.dataset.old = "1"; });
    await act(page, name);
    await page.waitForFunction(() => { const d = document.getElementById("peFrame").contentDocument; return d && d.documentElement && !d.documentElement.dataset.old && d.documentElement.dataset.siteReady && d.documentElement.hasAttribute("data-pe-on"); }, null, { timeout: 10000 });
    await page.waitForTimeout(300);
  }
  async function openEditor(page, h) {
    await h.go("website");
    await page.click("#editWebsiteBtn");
    await ready(page);
  }
  const edits = async (h, k) => (await h.db()).layout_overrides.filter((r) => r.element_key === k);

  await run("editor-words-save-and-undo", async (page, h) => {
    await openEditor(page, h);
    const original = (await key(page, "hero-subtext").innerText()).trim();
    await key(page, "hero-subtext").click();
    assert(/this page only/.test(await boxText(page)), "scope not said");
    await page.fill("#peText", "Balloons made for you");
    await saved(page, "save-text");
    const row = (await edits(h, "hero-subtext"))[0];
    assert(row && row.page === "home" && row.property === "text" && row.value === "Balloons made for you", "not saved: " + JSON.stringify(row));
    assert((await h.db()).layout_overrides_history[0].old_value === null, "no history");
    assert((await key(page, "hero-subtext").innerText()).trim() === "Balloons made for you", "page not showing the words");
    assert((await visit("index.html", { layout_overrides: (await h.db()).layout_overrides }, (p) => text(p, '[data-edit-key="hero-subtext"]'))).trim() === "Balloons made for you", "visitor does not see it");
    await page.locator('#peBox [data-act="undo"]').waitFor();
    await saved(page, "undo");
    assert((await edits(h, "hero-subtext")).length === 0, "undo left the words");
    assert((await key(page, "hero-subtext").innerText()).trim() === original, "original words not back");
  });

  await run("editor-refuses-and-keeps-words", async (page, h) => {
    await openEditor(page, h);
    await key(page, "hero-subtext").click();
    await page.fill("#peText", "   ");
    await act(page, "save-text");
    assert(/can.t be empty/.test(await boxText(page)), "empty words not explained");
    await page.fill("#peText", "Kept words");
    await page.evaluate(() => { window.__FAIL = { "layout_overrides_history:insert": "offline" }; });
    await act(page, "save-text");
    await h.settle();
    assert(/offline/.test(await boxText(page)), "failure not explained: " + (await boxText(page)).replace(/\n/g, " | ") + " rows " + JSON.stringify(await edits(h, "hero-subtext")));
    assert((await page.inputValue("#peText")) === "Kept words", "typed words lost");
    assert((await edits(h, "hero-subtext")).length === 0, "saved without history");
    await page.click("#peDone");
    assert(await page.locator(".aui-backdrop").count(), "unsaved words thrown away without asking");
    await h.confirm(/Cancel/);
    assert((await page.inputValue("#peText")) === "Kept words", "words gone after Cancel");
  });

  await run("editor-shared-footer", async (page, h) => {
    await openEditor(page, h);
    await key(page, "footer-heading-follow").click();
    assert(/every page/.test(await boxText(page)), "scope not said");
    await page.fill("#peText", "Find us");
    await saved(page, "save-text");
    const row = (await edits(h, "footer-heading-follow"))[0];
    assert(row && row.page === "*", "not saved for every page: " + JSON.stringify(row));
    for (const file of ["about.html", "order.html"]) {
      const words = await visit(file, { layout_overrides: (await h.db()).layout_overrides }, (p) => p.locator('[data-edit-key="footer-heading-follow"]').textContent());
      assert(words === "Find us", file + " shows " + words);
    }
  });

  await run("editor-photo", async (page, h) => {
    await openEditor(page, h);
    // The home photo sits behind the headline: click beside the words.
    const hero = await key(page, "hero-mascot-img").boundingBox();
    await page.mouse.click(hero.x + hero.width - 40, hero.y + hero.height / 2);
    await page.locator("#peFile").waitFor();
    await page.setInputFiles("#peFile", photo);
    await page.fill("#peAlt", "A balloon arch");
    await saved(page, "save-photo");
    const row = (await edits(h, "hero-mascot-img"))[0];
    assert(row && row.property === "image" && /img\.test/.test(row.value), "photo not saved: " + JSON.stringify(row));
    assert((await h.db()).photo_meta.some((m) => m.alt === "A balloon arch" && m.url === row.value), "description not saved");
    const src = await visit("index.html", { layout_overrides: (await h.db()).layout_overrides }, (p) => p.locator(".hero-photo-img").getAttribute("src"));
    assert(src === row.value, "visitor sees " + src);
  });

  await run("editor-hide-and-show-section", async (page, h) => {
    await openEditor(page, h);
    await key(page, "best-sellers").click({ position: { x: 5, y: 5 } });
    assert(/Hide section/.test(await boxText(page)), "no section box");
    await saved(page, "hide");
    assert((await edits(h, "best-sellers"))[0].value === "true", "not hidden");
    assert(await key(page, "best-sellers").isVisible(), "hidden section should stay faded while editing");
    await act(page, "cancel");
    await page.click("#peDone");
    assert(!(await key(page, "best-sellers").isVisible()), "Done should show what visitors see");
    await page.click("#peDone");
    await key(page, "best-sellers").click({ position: { x: 5, y: 5 } });
    await saved(page, "show");
    assert((await edits(h, "best-sellers"))[0].value === "false", "not shown again");
  });

  const LOOK = [row(1, "home", "footer-heading-follow", "font-size", "30px"), row(2, "about", "footer-heading-follow", "text-color", "rgb(1, 2, 3)")];
  await run("editor-reset-look-and-undo", async (page, h) => {
    await openEditor(page, h);
    await key(page, "footer-heading-follow").click();
    await page.locator('#peBox [data-act="reset-look"]').waitFor();
    await saved(page, "reset-look");
    assert((await edits(h, "footer-heading-follow")).length === 0, "look not removed from every page");
    await page.locator('#peBox [data-act="undo"]').waitFor();
    await saved(page, "undo");
    assert((await edits(h, "footer-heading-follow")).map((r) => r.page + r.property).sort().join() === "aboutext-color,homefont-size".replace("aboutext", "abouttext"), "look not restored together");
  }, { seed: { layout_overrides: LOOK } });

  await run("editor-lists-links-and-pages", async (page, h) => {
    await openEditor(page, h);
    await key(page, "cart-btn").click();
    assert(!(await page.locator("#peBox").isVisible()), "a fixed part opened a box");
    await site(page).locator("#navLinks a").nth(1).click();
    assert(/Menu/.test(await boxText(page)), "menu click does not say which list");
    assert(await page.evaluate(() => document.getElementById("peFrame").contentWindow.location.pathname.endsWith("index.html")), "a link navigated while editing");
    await act(page, "open-list");
    await h.settle();
    assert(!(await page.locator("#pageEditor").isVisible()) && await page.locator("#web-menu[open]").count(), "list not opened");
    await page.click("#editWebsiteBtn");
    await ready(page);
    await page.selectOption("#pePage", "about.html");
    await page.waitForFunction(() => /About/.test(document.getElementById("peTitle").textContent), null, { timeout: 10000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await ready(page);
    await site(page).locator('[data-edit-type="text"][data-pe="text"]').first().click();
    const panel = await page.locator("#peBox").boundingBox();
    assert(panel && Math.abs(panel.y + panel.height - 844) < 2 && panel.width === 390, "box not at the bottom on a phone: " + JSON.stringify(panel));
    assert(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, "editor is wider than a phone");
  });

  await run("gallery-upload", async (page, h) => {
    await h.go("website");
    await page.setInputFiles("#galleryUploadInput", photo);
    await page.waitForTimeout(1500);
    assert((await h.db()).gallery_items.length === 1, "photo not added");
  });

  await run("delivery-fee", async (page, h) => {
    await h.go("settings");
    await page.fill("#da-areas", "M5V");
    await page.fill("#da-fee", "15");
    await page.press("#da-fee", "Enter");
    await h.settle();
    const a = (await h.db()).delivery_areas.find((x) => x.fsa === "M5V");
    assert(a && Number(a.fee) === 15, "area or fee not saved");
  });

  await run("close-date", async (page, h) => {
    await h.go("settings");
    const d = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
    await page.fill("#bd-from", d);
    await page.click("#blockDatesBtn");
    await h.settle();
    assert((await h.db()).blocked_dates.some((x) => x.day === d), "date not closed");
  });

  await run("daily-limit", async (page, h) => {
    await h.go("settings");
    await page.fill("#bd-capacity", "3");
    await page.click("#capacitySaveBtn");
    await h.settle();
    assert((await h.db()).site_settings.some((r) => r.key !== "hero_heading" && String(r.value) === "3"), "limit not saved");
  });

  await run("minimum-notice", async (page, h) => {
    await h.go("settings");
    await page.fill("#cr-notice", "7");
    await page.click("#crSaveBtn");
    await h.settle();
    assert((await h.db()).site_settings.some((r) => r.key === "min_notice_days_default" && String(r.value) === "7"), "notice not saved");
  });

  await run("backup-download", async (page, h) => {
    await h.go("settings");
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#downloadBackupBtn")]);
    assert(/\.(json|zip)$/.test(download.suggestedFilename()), "unexpected file " + download.suggestedFilename());
  });

  await run("password-and-2step", async (page, h) => {
    await h.go("settings");
    assert(await page.locator("#mfaEnrollBtn").isVisible(), "2-step switch not shown");
    assert(await page.locator('#settingsPanel input[type="password"]').count() > 0, "change password not shown");
  });

  await run("staff-has-no-owner-controls", async (page, h) => {
    for (const tab of ["website", "settings"]) assert(!(await page.locator(`#adminNav [data-tab="${tab}"]`).isVisible()), tab + " link shown to staff");
    await h.go("products");
    assert(await page.locator(".products-table .c-name").first().isVisible(), "staff can't see products");
    assert(!(await page.locator("#editWebsiteBtn").isVisible()) && !(await page.locator("#pageEditor").isVisible()), "editor offered to staff");
    for (const sel of ["#addProductBtn", ".edit-btn", ".delete-btn", ".active-toggle"]) assert(!(await page.locator(sel).first().isVisible()), sel + " shown to staff");
    await h.openOrder("1");
    await page.selectOption("#odStatus", "contacted");
    await h.settle();
    assert((await h.db()).orders[0].status === "contacted", "staff could not update an order");
  }, { role: "staff" });

  await run("phone-no-sideways-scroll", async (page, h) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const fits = async (where) => {
      const w = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(w <= 390, where + " is " + w + "px wide");
    };
    const box = await page.locator("tr.order-row").first().boundingBox();
    assert(box && box.y + box.height <= 844, "first order is below the fold");
    await fits("orders");
    for (const screen of ["products", "website", "settings"]) { await h.go(screen); await fits(screen); }
    await h.go("products");
    await page.click('.edit-btn[data-id="1"]');
    await page.click("#pfMore summary");
    await page.waitForTimeout(300);
    await fits("product form");
    await h.openOrder("1");
    await fits("one order");
  });

  await browser.close(); srv.close();
  console.log(`\n${ran - failures}/${ran} actions passed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("harness error:", e); process.exit(2); });
