"use strict";
/* In-memory stand-in for the Supabase browser client, used by the page checks.
 * Injected before page scripts run. window.__SEED replaces tables, window.__FAIL
 * ({"table:op": "message"}) makes one kind of call fail, window.__ROLE and
 * window.__NO_SESSION change who is signed in. */
module.exports = `
(function(){
  var now = new Date().toISOString();
  var day = function(n){ var d = new Date(); d.setDate(d.getDate()+n); return d.toISOString().slice(0,10); };
  var host = window;
  try { if (window.top !== window && window.top.__db) host = window.top; } catch (e) {}
  var db = host.__db || {
    collections: [{id:1,slug:"birthday",title:"Birthday",tagline:"",sort_order:0,is_legacy:true,card_image_url:null}],
    nav_items: [], faq_items: [{id:1,question:"How far ahead?",answer:"A week.",sort_order:0,is_open_default:false}],
    products: [{id:1,collection:"birthday",name:"Gold Arch",price:120,description:"x",style:"golden classic",image_url:null,images:[],active:true,created_at:now,sku:"GA1",sale_price:99,stock:2,tags:["party"],sort_order:0,featured:true,variants:[{name:"Large",price:150}],addons:[{name:"Lights",price:10}],deleted_at:null}],
    orders: [
      {id:1,kind:"checkout",name:"Ann Lee",phone:"555-0100",email:"a@x.com",address:"1 Main",event_date:day(3),event_on:day(3),notes:"",summary:"1 x Gold Arch",total:"$120.00",total_amount:120,status:"new",payment_status:"unpaid",amount_paid:0,deposit_amount:null,items:[{name:"Gold Arch",qty:1,unit_price:120,line_total:120}],created_at:now,attachments:[],admin_notes:"",public_token:"tok1",public_token_revoked:false},
      {id:2,kind:"custom",name:"Bo Chen",phone:"",email:"b@x.com",address:"",event_date:"",event_on:null,notes:"hi",summary:"custom",total:"Budget: $300",status:"contacted",payment_status:"deposit_paid",amount_paid:50,items:[],created_at:now,attachments:[],admin_notes:""},
      {id:3,kind:"custom",name:"Cy Day",phone:"",email:"c@x.com",address:"",event_date:day(1),event_on:day(1),notes:"",summary:"custom",total:"",status:"quoted",payment_status:"unpaid",amount_paid:0,items:[],created_at:now,attachments:[],admin_notes:""},
      {id:4,kind:"custom",name:"Di Past",phone:"",email:"d@x.com",address:"",event_date:day(-9),event_on:day(-9),notes:"",summary:"custom",total:"",status:"fulfilled",payment_status:"paid",amount_paid:10,items:[],created_at:now,attachments:[],admin_notes:""}],
    site_settings: [{key:"hero_heading",value:"Keep me"},{key:"about_intro_1",value:"Keep me too"}],
    order_events: [], blocked_dates: [], delivery_areas: [], gallery_items: [], content_history: [], layout_overrides: [],
    layout_overrides_history: [], reviews: [], photo_meta: []
  };
  // A check can replace whole tables before the page starts.
  if (!host.__db && window.__SEED) Object.keys(window.__SEED).forEach(function(t){ db[t] = JSON.parse(JSON.stringify(window.__SEED[t])); });
  window.__db = db;
  var nextId = Date.now() % 1000000 + 100;
  function Q(table){
    var op = "select", payload = null, opts = {}, filters = [], sorts = [], one = false, head = false, range = null;
    var match = function(r){ return filters.every(function(f){ return f(r); }); };
    var run = function(){
      var rows = db[table];
      var broken = (host.__FAIL || {})[table + ":" + op];
      if (broken) return { data: null, count: null, error: { code: "XX000", message: broken } };
      if (!rows) return { data: null, count: null, error: { code: "PGRST205", message: "Could not find the table " + table } };
      var out;
      if (op === "insert" || op === "upsert") {
        var keys = String(opts.onConflict || "id").split(",");
        out = [].concat(payload).map(function(p){
          var found = op === "upsert" && rows.find(function(r){ return keys.every(function(k){ return String(r[k]) === String(p[k]); }); });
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
      then: function(a,b){ if ((window.__HANG || []).indexOf(table) !== -1) return new Promise(function(){}).then(a,b); return Promise.resolve(run()).then(a,b); },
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
