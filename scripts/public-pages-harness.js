/* Shared by the public page checks: serves the repo, swaps in the stand-in
 * database (scripts/fake-supabase.js) and opens a page. */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const STUB = require("./fake-supabase.js");

let playwright;
try { playwright = require(process.env.PW_PATH || "playwright"); }
catch (e) { console.error("Playwright not found. Set PW_PATH to the playwright module folder or install it."); process.exit(2); }

const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const PAGES = fs.readdirSync(root).filter((f) => f.endsWith(".html") && f !== "admin.html").sort();

/* Lists with something in each, so the script-drawn parts of the pages appear. */
const FILLED = {
  nav_items: [
    { id: 1, key: "home", label: "Home", href: "index.html", icon: "home", sort_order: 0, visible: true },
    { id: 2, key: "faq", label: "FAQ", href: "faq.html", icon: "faq", sort_order: 1, visible: true }
  ],
  collections: ["anniversary", "birthday", "kids", "other-occasions"].map((slug, i) => ({ id: i + 1, slug, title: slug, tagline: "For " + slug, card_image_url: null, is_legacy: true, sort_order: i })),
  faq_items: [{ id: 1, question: "How far ahead?", answer: "A week.", sort_order: 0, is_open_default: false }],
  gallery_items: [{ id: 1, image_url: "https://img.test/g.png", caption: "A party", occasion: "birthday", sort_order: 0, visible: true, published: true }],
  reviews: [{ id: 1, author_name: "Ann", body: "Lovely", rating: 5, published: true, featured: false, sort_order: 0, source: "manual", created_at: "2026-01-01" }],
  products: [{ id: 1, collection: "birthday", name: "Gold Arch", price: 120, description: "x", style: "golden classic", image_url: null, images: [], active: true, featured: true, sort_order: 0, deleted_at: null, created_at: "2026-01-01" }],
  site_settings: []
};

async function start() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]);
    if (p === "/") p = "/index.html";
    const f = path.join(root, p);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": mime[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await playwright.chromium.launch();

  /* opts: seed (tables), signedIn (default no), width */
  async function open(file, { seed = {}, signedIn = false, width = 1280, fail = null, hang = null } = {}) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await context.route(/cdn\.jsdelivr\.net/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await context.route(/fonts\.(googleapis|gstatic)|google|clarity|supabase\.co/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await context.route(/img\.test/, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await context.addInitScript(`window.__SEED = ${JSON.stringify(seed)}; window.__NO_SESSION = ${!signedIn}; window.__FAIL = ${JSON.stringify(fail || {})}; window.__HANG = ${JSON.stringify(hang || [])};`);
    await context.addInitScript(STUB);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/" + file, { waitUntil: "load" });
    await page.waitForTimeout(700);
    return { page, errors, close: () => context.close() };
  }

  return { base, open, stop: async () => { await browser.close(); server.close(); } };
}

module.exports = { start, PAGES, FILLED, root };
