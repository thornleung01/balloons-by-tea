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

const STUB = `
(function(){
  var now = new Date().toISOString();
  var day = function(n){ var d = new Date(); d.setDate(d.getDate()+n); return d.toISOString().slice(0,10); };
  var db = {
    collections: [{id:1,slug:"birthday",title:"Birthday",tagline:"",sort_order:0,is_legacy:true,card_image_url:null}],
    nav_items: [], faq_items: [{id:1,question:"How far ahead?",answer:"A week.",sort_order:0,is_open_default:false}],
    products: [{id:1,collection:"birthday",name:"Gold Arch",price:120,description:"x",style:"golden classic",image_url:null,images:[],active:true,created_at:now,sku:"GA1",sale_price:99,stock:2,tags:["party"],sort_order:0,featured:true,variants:[{name:"Large",price:150}],addons:[{name:"Lights",price:10}],deleted_at:null}],
    orders: [
      {id:1,kind:"checkout",name:"Ann Lee",phone:"555-0100",email:"a@x.com",address:"1 Main",event_date:day(3),event_on:day(3),notes:"",summary:"1 x Gold Arch",total:"$120.00",total_amount:120,status:"new",payment_status:"unpaid",amount_paid:0,deposit_amount:null,items:[{name:"Gold Arch",qty:1,unit_price:120,line_total:120}],created_at:now,attachments:[],admin_notes:"",public_token:"tok1",public_token_revoked:false},
      {id:2,kind:"custom",name:"Bo Chen",phone:"",email:"b@x.com",address:"",event_date:"",event_on:null,notes:"hi",summary:"custom",total:"Budget: $300",status:"contacted",payment_status:"deposit_paid",amount_paid:50,items:[],created_at:now,attachments:[],admin_notes:""},
      {id:3,kind:"custom",name:"Cy Day",phone:"",email:"c@x.com",address:"",event_date:day(1),event_on:day(1),notes:"",summary:"custom",total:"",status:"quoted",payment_status:"unpaid",amount_paid:0,items:[],created_at:now,attachments:[],admin_notes:""},
      {id:4,kind:"custom",name:"Di Past",phone:"",email:"d@x.com",address:"",event_date:day(-9),event_on:day(-9),notes:"",summary:"custom",total:"",status:"fulfilled",payment_status:"paid",amount_paid:10,items:[],created_at:now,attachments:[],admin_notes:""}],
    site_settings: [{key:"hero_heading",value:"Keep me"},{key:"about_intro_1",value:"Keep me too"}],
    order_events: [], blocked_dates: [], delivery_areas: [], gallery_items: [], content_history: [], layout_overrides: []
  };
  window.__db = db;
  var nextId = 100;
  function Q(table){
    var op = "select", payload = null, opts = {}, filters = [], sorts = [], one = false, head = false, range = null;
    var match = function(r){ return filters.every(function(f){ return f(r); }); };
    var run = function(){
      var rows = db[table];
      if (!rows) return { data: null, count: null, error: { code: "PGRST205", message: "Could not find the table " + table } };
      var out;
      if (op === "insert" || op === "upsert") {
        var key = opts.onConflict || "id";
        out = [].concat(payload).map(function(p){
          var found = op === "upsert" && rows.find(function(r){ return String(r[key]) === String(p[key]); });
          if (found) { if (!opts.ignoreDuplicates) Object.assign(found, p); return found; }
          var row = Object.assign({}, p);
          if (row.id === undefined && table !== "site_settings") row.id = nextId++;
          if (row.created_at === undefined) row.created_at = new Date().toISOString();
          if (table === "products" && row.deleted_at === undefined) row.deleted_at = null;
          rows.push(row); return row;
        });
      } else if (op === "update") {
        out = rows.filter(match); out.forEach(function(r){ Object.assign(r, payload); });
      } else if (op === "delete") {
        out = rows.filter(match); db[table] = rows.filter(function(r){ return !match(r); });
      } else out = rows.filter(match);
      var count = out.length;
      if (op === "select" && sorts.length) out = out.slice().sort(function(a,b){
        for (var i = 0; i < sorts.length; i++) {
          var k = sorts[i][0], o = sorts[i][1], x = a[k], y = b[k];
          var xn = x === null || x === undefined || x === "", yn = y === null || y === undefined || y === "";
          if (xn || yn) { if (xn && yn) continue; return (xn ? -1 : 1) * (o.nullsFirst ? 1 : -1); }
          if (x === y) continue;
          return (x < y ? -1 : 1) * (o.ascending === false ? -1 : 1);
        }
        return 0;
      });
      if (range) out = out.slice(range[0], range[1] + 1);
      out = JSON.parse(JSON.stringify(out));
      if (head) return { data: null, error: null, count: count };
      return { data: one ? (out[0] || null) : out, error: null, count: count };
    };
    var q = {
      then: function(a,b){ return Promise.resolve(run()).then(a,b); },
      select: function(c,o){ if (o && o.head) head = true; return q; },
      insert: function(p){ op = "insert"; payload = p; return q; },
      upsert: function(p,o){ op = "upsert"; payload = p; opts = o || {}; return q; },
      update: function(p){ op = "update"; payload = p; return q; },
      delete: function(){ op = "delete"; return q; },
      eq: function(k,v){ filters.push(function(r){ return String(r[k]) === String(v); }); return q; },
      neq: function(k,v){ filters.push(function(r){ return String(r[k]) !== String(v); }); return q; },
      in: function(k,v){ filters.push(function(r){ return v.map(String).indexOf(String(r[k])) !== -1; }); return q; },
      is: function(k,v){ filters.push(function(r){ return v === null ? r[k] === null || r[k] === undefined : r[k] === v; }); return q; },
      not: function(k,o,v){ if (o === "is" && v === null) filters.push(function(r){ return r[k] !== null && r[k] !== undefined; }); return q; },
      gte: function(k,v){ filters.push(function(r){ return r[k] >= v; }); return q; },
      lte: function(k,v){ filters.push(function(r){ return r[k] <= v; }); return q; },
      order: function(k,o){ sorts.push([k, o || {}]); return q; },
      range: function(a,b){ range = [a,b]; return q; },
      single: function(){ one = true; return q; },
      maybeSingle: function(){ one = true; return q; }
    };
    ["or","ilike","like","gt","lt","limit","contains","filter","match","textSearch","csv","abortSignal","returns"].forEach(function(m){ q[m] = function(){ return q; }; });
    return q;
  }
  var user = { email: "owner@test.dev", id: "u1" };
  var signedIn = !window.__NO_SESSION;
  var session = function(){ return signedIn ? { user: user, access_token: "x" } : null; };
  var ok = function(data){ return Promise.resolve({ data: data, error: null }); };
  var auth = {
    getSession: function(){ return ok({ session: session() }); },
    getUser: function(){ return ok({ user: user }); },
    signInWithPassword: function(){ signedIn = true; return ok({ session: session(), user: user }); },
    signOut: function(){ signedIn = false; return ok(null); },
    onAuthStateChange: function(){ return { data: { subscription: { unsubscribe: function(){} } } }; },
    updateUser: function(){ return ok({ user: user }); },
    resetPasswordForEmail: function(){ return ok({}); },
    mfa: { getAuthenticatorAssuranceLevel: function(){ return ok({ currentLevel: "aal1", nextLevel: "aal1" }); }, listFactors: function(){ return ok({ all: [], totp: [] }); } }
  };
  var client = { auth: auth, from: Q,
    rpc: function(name){ if (name === "admin_role") return ok(window.__ROLE || "owner"); if (name === "is_admin") return ok(true); return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function " + name } }); },
    storage: { from: function(){ return {
      getPublicUrl: function(p){ return { data: { publicUrl: "https://img.test/" + p } }; },
      upload: function(){ return ok({}); }, list: function(){ return ok([]); }, remove: function(){ return ok([]); }, createSignedUrls: function(){ return ok([]); } }; } },
    functions: { invoke: function(){ return Promise.resolve({ data: null, error: { message: "not deployed" } }); } },
    channel: function(){ var c = { on: function(){ return c; }, subscribe: function(){ return c; }, unsubscribe: function(){} }; return c; }, removeChannel: function(){} };
  window.supabase = { createClient: function(){ return client; } };
})();
`;


function assert(cond, message) { if (!cond) throw new Error(message); }

(async () => {
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + srv.address().port;
  const browser = await playwright.chromium.launch();
  let failures = 0, ran = 0;

  async function run(name, fn, { signedOut = false, breakFile = null, role = null } = {}) {
    if (ONLY && !ONLY.includes(name)) return;
    ran++;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
    await ctx.route(/cdn\.jsdelivr\.net/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await ctx.route(/fonts\.(googleapis|gstatic)|google|clarity|supabase\.co/, (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await ctx.route(/img\.test/, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    if (signedOut) await ctx.addInitScript("window.__NO_SESSION = true;");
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
