import * as featured from "./featured.js";
/**
 * Knewdle NOW ratings: a tiny free Cloudflare Worker.
 *
 *   POST /rate      {"shop": "...", "stars": 1-5, "device": "..."}   -> {"ok": true}
 *   GET  /averages  -> {"generated": "...", "shops": [{"k": shop, "avg": 4.6, "n": 12}, ...],
 *                       "bowls": [{"k": shop, "s": "tonkotsu", "avg": 4.5, "n": 7}, ...]}  (3+ ratings only)
 *   POST /rate-bowl {"shop": "...", "style": "tonkotsu", "stars": 1-5, "device": "..."} -> {"ok": true}
 *   POST /report    {"shop": "...", "device": "...", "kind": "closed" | "closed-here" | "open-here", "name": "Shop name"} -> {"ok": true}
 *                   ("closed-here": the phone passed the in-person check, the same one as Passport stamps)
 *                   "open-here": the phone was at the shop and found it open (arrival check or Passport stamp)
 *   GET  /closed    -> {"shops": [{"k": shop, "name": "...", "n": 2, "here": 1, "last": "date"}, ...]}
 *                   (last 365 days: 1 phone that was at the shop, or 2+ phones from anywhere; never a shop
 *                   someone found open in person since the last "closed" report)
 *   GET  /closed?all=1 -> same, but every shop with any "closed" report, plus "open": [{"k", "last"}]
 *   Leaderboards (opt-in, nickname only; never which shops or when, only totals):
 *   POST /lb/join   {"device", "nick"}            -> {"ok": true, "nick"} (3-16 letters/numbers, family-friendly, unique)
 *   POST /lb/sync   {"device", "stamps": [{"k": shop, "d": ["2026-10-21", ...]}]} -> {"ok": true, "me": {...}}
 *                   (the phone's Passport visit dates; the Worker keeps only the totals it computes from them)
 *   POST /lb/leave  {"device"}                    -> {"ok": true}  (removes the nickname and totals)
 *   GET  /lb        -> {"month": "2026-10", "boards": {"month": [{"nick","n"}], "all": [...], "streak": [...]},
 *                       "shops": [{"k", "name", "n"}]}   (shops: most in-person visitors this month)
 *   GET  /lb/me?device=... -> {"joined": true, "nick", "month_shops", "all_shops", "best_streak", "rank": {...}}
 *   Install alerts (for the developer's private "Knewdle Pulse" widget):
 *   POST /install   {"device", "src", "medium"} -> {"ok": true}   (sent once, the first time the app opens;
 *                   src/medium = the Play install link's utm tags, e.g. "instagram"/"qr"; nothing about the person)
 *   GET  /pulse?key=PULSE_KEY -> {"total", "today", "day", "last", "sources_today", "recent"}  (404 without the key)
 *   POST /events {"device", "events": [{k: shop key, name, la, lo, t: kind, d: day, w?, h?, s?}]} -> per-shop daily totals
 *                   for the shops' reports (seen/open/go/site/menu/share/call/stamp/bowl/wait); nothing per person is kept.
 *   GET  /pulse/shops?key=PULSE_KEY&days=30 -> every shop with activity and its counts;  /pulse/shop?…&shop=<key> -> one shop's detail.
 *   GET  /pulse/origin?key=PULSE_KEY -> {"stores": {"Google Play": n, …}, "copies": [...], "copies_total"}: which store installed
 *                   each copy, and copies that aren't the real app (another package name, or a signing key no Play install has).
 *   GET  /pulse/map?key=PULSE_KEY&days=7 -> {"installs": [{city, region, lat, lon, n, src}], "earlier": [{lat, lon, n}]}
 *                   installs: by the city Cloudflare places each install's network in (city level, never the address);
 *                   in_range / unplaced: all installs in the range, and how many had no city (unplaced_by_country);
 *                   earlier: phones from before city tracking, placed at the first shop they rated or reported
 *                   (rounded to ~10 km). Developer-only: 404 without the key.
 *   GET  /pulse/open?key=PULSE_KEY -> {"shops": [{id, entry, label, at}]}: shops the developer confirmed are still open.
 *   POST /pulse/open?key=PULSE_KEY {"entry": {k?, h?, n?, la?, lo?}, "label", "open": true|false} -> adds/removes one.
 *                   A confirmed shop loses any automatic "may be closed" warning (closed.json, rebuilt within ~30 min).
 *   GET/POST /pulse/hide?key=PULSE_KEY  same shape as /pulse/open with "hide": true|false: pull a shop down (not ramen, or gone).
 *   GET/POST /pulse/fix?key=PULSE_KEY {"entry": {n, la, lo}, "address", la?, lo?} -> fixes a listing's address (and moves
 *                   its pin: the Census geocoder looks the address up unless la/lo are given); "fix": false undoes it.
 *   POST /shopclick {"device", "item", "link"} -> counts a tap on an Instant-tab shopping link and alerts Pulse ("kind": "shop").
 *   GET  /pulse/shop-clicks?key=PULSE_KEY -> {total, today, people, items: [{item, n}], recent: [{ts, item}]}.
 *   GET  /featured/offer -> tiers, prices, PayPal plan IDs, founding spots left (Featured shops, see featured.js).
 *   POST /featured/start {"subscription_id", "shop": {k, n, la, lo, a}} -> records a new PayPal subscription.
 *   POST /paypal/webhook  -> PayPal's subscription events (each one is re-checked with PayPal before acting).
 *   GET  /pulse/subs?key=PULSE_KEY, POST /pulse/subs/action?key=... {id, action: pause|unpause|cancel},
 *   POST /pulse/paypal/setup?key=...  -> creates the PayPal product, plans and webhook once.
 *   GET  /overrides -> {"open": [...], "hide": [...], "fix": [...]}: public, cached 60 s; the app applies it on top of closed.json.
 *   A new install is also pushed to the private ntfy.sh topic derived from PULSE_KEY, which only the widget knows.
 *   GET  /          -> short description
 *
 * Stars only (no text), one rating per phone per shop (changing it replaces the old one).
 * The app only offers rating after a Passport stamp, i.e. after an in-person visit.
 */
const MIN_RATINGS = 3;           // an average is published only with at least this many ratings
const MIN_CLOSED_REPORTS = 2;    // different phones that must say "closed" before a shop is hidden for everyone
const MIN_HERE_REPORTS = 1;      // ...or this many phones that said so while standing at the shop
const KINDS = ["closed", "closed-here", "open-here"]; // open-here: found it open in person (arrival check or stamp)
const REPORT_DAYS = 365;         // reports older than this no longer count
const PER_DEVICE_PER_DAY = 25;   // a phone can rate (or change) at most this many shops a day
const PER_ADDRESS_PER_DAY = 200; // one network address (e.g. a café's Wi-Fi) at most this many a day

const SHOP = /^[a-z0-9.\-]{1,80}@-?\d{1,3}\.\d{2},-?\d{1,3}\.\d{2}$/;
const DEVICE = /^[A-Za-z0-9\-]{16,64}$/;

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", ...extra },
  });
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

async function rate(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad request" }, 400);
  }
  const shop = String(body.shop || "").toLowerCase();
  const device = String(body.device || "");
  const stars = Number(body.stars);
  if (!SHOP.test(shop) || !DEVICE.test(device) || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return json({ ok: false, error: "bad rating" }, 400);
  }
  const day = new Date().toISOString().slice(0, 10);

  // Limits: per network address (hashed, never stored raw) and per phone.
  const who = await sha256((request.headers.get("cf-connecting-ip") || "unknown") + "|" + day);
  const row = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (row && row.count >= PER_ADDRESS_PER_DAY) return json({ ok: false, error: "too many today" }, 429);
  const mine = await env.DB.prepare("SELECT COUNT(*) AS c FROM ratings WHERE device = ? AND updated = ?")
    .bind(device, day).first();
  if (mine && mine.c >= PER_DEVICE_PER_DAY) return json({ ok: false, error: "too many today" }, 429);

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ratings (shop, device, stars, updated) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT (shop, device) DO UPDATE SET stars = excluded.stars, updated = excluded.updated"
    ).bind(shop, device, stars, day),
    env.DB.prepare(
      "INSERT INTO limits (who, day, count) VALUES (?, ?, 1) " +
        "ON CONFLICT (who, day) DO UPDATE SET count = count + 1"
    ).bind(who, day),
    // Old limit rows are useless after a day.
    env.DB.prepare("DELETE FROM limits WHERE day < ?").bind(day),
  ]);
  return json({ ok: true });
}

const STYLE = /^[a-z_]{2,30}$/;
const BOWL_RATINGS_PER_DEVICE_PER_DAY = 40;

// One phone's rating of one bowl style at one shop (the app offers it only for bowls logged on a stamped visit).
async function rateBowl(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad request" }, 400);
  }
  const shop = String(body.shop || "").toLowerCase();
  const device = String(body.device || "");
  const style = String(body.style || "");
  const stars = Number(body.stars);
  if (!SHOP.test(shop) || !DEVICE.test(device) || !STYLE.test(style) || style === "other" ||
      !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return json({ ok: false, error: "bad rating" }, 400);
  }
  const day = new Date().toISOString().slice(0, 10);
  const who = await sha256((request.headers.get("cf-connecting-ip") || "unknown") + "|" + day);
  const row = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (row && row.count >= PER_ADDRESS_PER_DAY) return json({ ok: false, error: "too many today" }, 429);
  const mine = await env.DB.prepare("SELECT COUNT(*) AS c FROM bowl_ratings WHERE device = ? AND updated = ?")
    .bind(device, day).first();
  if (mine && mine.c >= BOWL_RATINGS_PER_DEVICE_PER_DAY) return json({ ok: false, error: "too many today" }, 429);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO bowl_ratings (shop, device, style, stars, updated) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (shop, device, style) DO UPDATE SET stars = excluded.stars, updated = excluded.updated"
    ).bind(shop, device, style, stars, day),
    env.DB.prepare(
      "INSERT INTO limits (who, day, count) VALUES (?, ?, 1) ON CONFLICT (who, day) DO UPDATE SET count = count + 1"
    ).bind(who, day),
  ]);
  return json({ ok: true });
}

async function report(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad request" }, 400);
  }
  const shop = String(body.shop || "").toLowerCase();
  const device = String(body.device || "");
  const kind = String(body.kind || "closed");
  const name = String(body.name || "").slice(0, 80).replace(/[<>\u0000-\u001f]/g, " ");
  if (!SHOP.test(shop) || !DEVICE.test(device) || !KINDS.includes(kind)) {
    return json({ ok: false, error: "bad report" }, 400);
  }
  const day = new Date().toISOString().slice(0, 10);
  const who = await sha256((request.headers.get("cf-connecting-ip") || "unknown") + "|" + day);
  const row = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (row && row.count >= PER_ADDRESS_PER_DAY) return json({ ok: false, error: "too many today" }, 429);
  const mine = await env.DB.prepare("SELECT COUNT(*) AS c FROM reports WHERE device = ? AND updated = ?")
    .bind(device, day).first();
  if (mine && mine.c >= 10) return json({ ok: false, error: "too many today" }, 429);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO reports (shop, device, kind, name, updated) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (shop, device, kind) DO UPDATE SET updated = excluded.updated, name = excluded.name"
    ).bind(shop, device, kind, name, day),
    env.DB.prepare(
      "INSERT INTO limits (who, day, count) VALUES (?, ?, 1) ON CONFLICT (who, day) DO UPDATE SET count = count + 1"
    ).bind(who, day),
  ]);
  return json({ ok: true });
}

async function unreport(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "bad request" }, 400);
  }
  const shop = String(body.shop || "").toLowerCase();
  const device = String(body.device || "");
  if (!SHOP.test(shop) || !DEVICE.test(device)) return json({ ok: false, error: "bad report" }, 400);
  await env.DB.prepare("DELETE FROM reports WHERE shop = ? AND device = ?").bind(shop, device).run();
  return json({ ok: true });
}

async function closed(env, all) {
  // Per shop: phones that said "closed" (anywhere / at the shop) and the latest in-person "it's open".
  // A shop someone found open in person on or after the last "closed" report is not listed.
  const since = new Date(Date.now() - REPORT_DAYS * 86400000).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(
    "SELECT shop AS k, MAX(name) AS name, " +
      "COUNT(DISTINCT CASE WHEN kind IN ('closed', 'closed-here') THEN device END) AS n, " +
      "COUNT(DISTINCT CASE WHEN kind = 'closed-here' THEN device END) AS here, " +
      "MAX(CASE WHEN kind IN ('closed', 'closed-here') THEN updated END) AS last_closed, " +
      "MAX(CASE WHEN kind = 'open-here' THEN updated END) AS last_open " +
      "FROM reports WHERE updated >= ? GROUP BY shop"
  ).bind(since).all();
  const shops = [];
  const open = [];
  for (const r of results) {
    if (r.last_open) open.push({ k: r.k, last: r.last_open });
    if (!r.n || (r.last_open && r.last_open >= r.last_closed)) continue;
    if (all || r.n >= MIN_CLOSED_REPORTS || r.here >= MIN_HERE_REPORTS) {
      shops.push({ k: r.k, name: r.name, n: r.n, here: r.here, last: r.last_closed });
    }
  }
  const body = { generated: new Date().toISOString(), min: MIN_CLOSED_REPORTS, min_here: MIN_HERE_REPORTS, shops };
  if (all) {
    body.open = open;
    body.confirmed = await confirmedOpen(env);
    body.hidden = await devEntries(env, "dev_hide");
    body.fixes = await devEntries(env, "dev_fix");
  }
  return json(body, 200, { "cache-control": "public, max-age=900" });
}

// The developer's "still open" confirmations (from Knewdle Pulse): they beat automatic "may be closed" warnings.
async function confirmedOpen(env) {
  return devEntries(env, "dev_open");
}

function cleanEntry(e) {
  if (!e || typeof e !== "object") return null;
  const out = {};
  if (typeof e.k === "string" && e.k.length <= 140) out.k = e.k.toLowerCase();
  if (typeof e.h === "string" && /^[a-z0-9.-]{3,120}$/i.test(e.h)) out.h = e.h.toLowerCase();
  if (typeof e.n === "string" && e.n.trim()) out.n = e.n.trim().slice(0, 100);
  const la = Number(e.la), lo = Number(e.lo);
  if (Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180) { out.la = la; out.lo = lo; }
  if (!out.k && !out.h && !(out.n && out.la !== undefined)) return null;
  return out;
}

function entryId(e) {
  return e.k ? "k:" + e.k : e.h ? "h:" + e.h : "p:" + e.n.toLowerCase() + "@" + e.la.toFixed(4) + "," + e.lo.toFixed(4);
}

// The developer's two override lists (from Knewdle Pulse): dev_open ("still open": drops "may be closed" warnings)
// and dev_hide ("pull it down": not a ramen spot, or gone). Phones read both live from /overrides.
const DEV_TABLES = { open: "dev_open", hide: "dev_hide" };

async function devEntries(env, table) {
  const { results } = await env.DB.prepare(`SELECT entry, at FROM ${table} ORDER BY at DESC`).all();
  return results.map((r) => { try { return { ...JSON.parse(r.entry), at: r.at }; } catch { return null; } }).filter(Boolean);
}

async function pulseDevList(request, env, kind) {
  const table = DEV_TABLES[kind];
  if (request.method === "GET") {
    const { results } = await env.DB.prepare(`SELECT id, entry, label, at FROM ${table} ORDER BY at DESC`).all();
    return { shops: results.map((r) => ({ id: r.id, entry: JSON.parse(r.entry), label: r.label, at: r.at })) };
  }
  let body;
  try { body = await request.json(); } catch { return null; }
  const e = cleanEntry(body.entry);
  if (!e) return null;
  const id = entryId(e);
  if (body[kind] === false) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
  } else {
    const label = String(body.label || e.n || e.h || e.k).slice(0, 120);
    await env.DB.prepare(
      `INSERT INTO ${table} (id, entry, label, at) VALUES (?, ?, ?, ?) ` +
        "ON CONFLICT(id) DO UPDATE SET entry = excluded.entry, label = excluded.label, at = excluded.at"
    ).bind(id, JSON.stringify(e), label, new Date().toISOString().slice(0, 10)).run();
  }
  return { id };
}

// Public and tiny: what the app applies on top of closed.json, so a Pulse tap reaches phones within minutes.
async function overrides(env, test = false) {
  const [open, hide, fix, feat] = await Promise.all([devEntries(env, "dev_open"), devEntries(env, "dev_hide"), devEntries(env, "dev_fix"),
    featured.featuredList(env, test).catch(() => [])]);
  const strip = (l) => l.map(({ at, ...e }) => e);
  return json({ v: 1, generated: new Date().toISOString(), open: strip(open), hide: strip(hide), fix: strip(fix), featured: feat },
    200, { "cache-control": "public, max-age=60" });
}

// US address -> coordinates with the Census Bureau's free geocoder (no key). Suite/unit parts are dropped first.
async function geocode(address) {
  const q = address.replace(/\s*(,\s*)?(ste|suite|unit|apt|#)\b[\s.#-]*[a-z0-9-]+/ig, "").replace(/\s+/g, " ").trim();
  const url = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=" +
    encodeURIComponent(q);
  const r = await fetch(url, { headers: { "user-agent": "knewdle-ratings (info@swats.rocks)" } });
  if (!r.ok) return null;
  const m = (await r.json())?.result?.addressMatches?.[0];
  const la = Number(m?.coordinates?.y), lo = Number(m?.coordinates?.x);
  return Number.isFinite(la) && Number.isFinite(lo) ? { la: +la.toFixed(6), lo: +lo.toFixed(6), matched: m.matchedAddress } : null;
}

// Pulse "fix the address": {entry: {n, la, lo, k?}, address, la?, lo?} -> stored with the new spot (looked up when not given).
async function pulseFix(request, env) {
  if (request.method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, entry, label, at FROM dev_fix ORDER BY at DESC").all();
    return { shops: results.map((r) => ({ id: r.id, entry: JSON.parse(r.entry), label: r.label, at: r.at })) };
  }
  let body;
  try { body = await request.json(); } catch { return null; }
  const e = cleanEntry(body.entry);
  if (!e || !e.n || e.la === undefined) return null;
  const id = entryId({ n: e.n, la: e.la, lo: e.lo });
  if (body.fix === false) {
    await env.DB.prepare("DELETE FROM dev_fix WHERE id = ?").bind(id).run();
    return { id };
  }
  const address = String(body.address || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (address.length < 8) return { error: "address" };
  let spot = Number.isFinite(Number(body.la)) && Number.isFinite(Number(body.lo)) ? { la: Number(body.la), lo: Number(body.lo) } : null;
  let matched = null;
  if (!spot) {
    const g = await geocode(address).catch(() => null);
    if (!g) return { error: "not_found" };
    spot = { la: g.la, lo: g.lo }; matched = g.matched;
  }
  const fix = { n: e.n, la: e.la, lo: e.lo, ...(e.k ? { k: e.k } : {}), a: address, nla: spot.la, nlo: spot.lo };
  await env.DB.prepare(
    "INSERT INTO dev_fix (id, entry, label, at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET entry = excluded.entry, label = excluded.label, at = excluded.at"
  ).bind(id, JSON.stringify(fix), e.n + " · " + address, new Date().toISOString().slice(0, 10)).run();
  return { id, fix, matched };
}

async function averages(env) {
  const [{ results }, bowls] = await Promise.all([
    env.DB.prepare(
      "SELECT shop AS k, ROUND(AVG(stars), 1) AS avg, COUNT(*) AS n FROM ratings GROUP BY shop HAVING COUNT(*) >= ?"
    ).bind(MIN_RATINGS).all(),
    env.DB.prepare(
      "SELECT shop AS k, style AS s, ROUND(AVG(stars), 1) AS avg, COUNT(*) AS n FROM bowl_ratings " +
        "GROUP BY shop, style HAVING COUNT(*) >= ?"
    ).bind(MIN_RATINGS).all(),
  ]);
  return json({ generated: new Date().toISOString(), min: MIN_RATINGS, shops: results, bowls: bowls.results || [] },
    200, { "cache-control": "public, max-age=900" });
}

// ---------------------------------------------------------------------------------------------
// Leaderboards
// ---------------------------------------------------------------------------------------------
const NICK = /^[A-Za-z0-9][A-Za-z0-9 _.\-]{1,14}[A-Za-z0-9]$/;   // 3-16 characters
const LB_SINCE = "2026-09-01";        // stamps before the Passport existed don't count
const LB_MAX_SHOPS_PER_DAY = 6;       // more distinct shops than this in one day: only the first 6 count
const LB_MAX_DAY_SPREAD_KM = 300;     // shops farther apart than this on the same day: that day doesn't count
const LB_TOP = 25;
const LB_SYNCS_PER_DAY = 40;
// Words a nickname may not contain (checked after undoing look-alike letters and repeats: "fuuuck", "sh1t").
const BLOCKED = ["fuck", "fuk", "shit", "bitch", "cunt", "dick", "cock", "pussy", "asshole", "whore", "slut", "nigg",
  "niga", "fag", "retard", "rapist", "porn", "penis", "vagina", "nazi", "hitler", "kike", "chink", "tranny", "dyke",
  "twat", "wank", "jizz", "molest", "pedo", "boob", "tits", "kkk", "heil", "admin", "moderator", "knewdle", "official",
  "swatsrocks", "support"];

function nickKey(nick) {
  return nick.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function nickBlocked(nick) {
  const leet = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "@": "a", "$": "s", "!": "i" };
  const plain = nick.toLowerCase().split("").map((c) => leet[c] ?? c).join("").replace(/[^a-z]/g, "");
  const squeezed = plain.replace(/(.)\1+/g, "$1");   // "fuuuck" -> "fuck"
  return BLOCKED.some((w) => plain.includes(w) || (!/(.)\1/.test(w) && squeezed.includes(w)));
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function body(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function km(a, b) {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Totals from a Passport's visit dates, after dropping anything implausible. */
function lbTotals(stamps, now = new Date()) {
  const maxDay = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
  const month = now.toISOString().slice(0, 7);
  const byDay = new Map();   // day -> [[shop, [lat, lon]]]
  for (const s of Array.isArray(stamps) ? stamps.slice(0, 1000) : []) {
    const k = String(s && s.k || "").toLowerCase();
    if (!SHOP.test(k)) continue;
    const at = k.split("@")[1].split(",").map(Number);
    const days = new Set((Array.isArray(s.d) ? s.d.slice(0, 400) : []).map(String)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= LB_SINCE && d <= maxDay));
    for (const d of days) {
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push([k, at]);
    }
  }
  const all = new Set(), inMonth = new Set(), weeks = new Set();
  for (const [d, list] of byDay) {
    const shops = [...new Map(list).entries()].sort().slice(0, LB_MAX_SHOPS_PER_DAY);
    let spread = 0;
    for (let i = 0; i < shops.length; i++) for (let j = i + 1; j < shops.length; j++) spread = Math.max(spread, km(shops[i][1], shops[j][1]));
    if (spread > LB_MAX_DAY_SPREAD_KM) continue;
    for (const [k] of shops) {
      all.add(k);
      if (d.startsWith(month)) inMonth.add(k);
    }
    weeks.add(Math.floor((Date.parse(d + "T00:00:00Z") / 86400000 + 3) / 7));
  }
  const ws = [...weeks].sort((a, b) => a - b);
  let best = 0, run = 0;
  for (let i = 0; i < ws.length; i++) {
    run = i > 0 && ws[i] === ws[i - 1] + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return { month, month_shops: inMonth.size, all_shops: all.size, best_streak: best };
}

async function lbJoin(request, env) {
  const b = await body(request);
  const device = String(b && b.device || "");
  const nick = String(b && b.nick || "").trim().replace(/\s+/g, " ");
  if (!DEVICE.test(device)) return json({ ok: false, error: "bad request" }, 400);
  if (!NICK.test(nick) || nickKey(nick).length < 3) return json({ ok: false, error: "nick-format" }, 400);
  if (nickBlocked(nick)) return json({ ok: false, error: "nick-blocked" }, 400);
  const key = nickKey(nick);
  const taken = await env.DB.prepare("SELECT device FROM lb_players WHERE nick_norm = ?").bind(key).first();
  if (taken && taken.device !== device) return json({ ok: false, error: "nick-taken" }, 409);
  await env.DB.prepare(
    "INSERT INTO lb_players (device, nick, nick_norm, joined) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (device) DO UPDATE SET nick = excluded.nick, nick_norm = excluded.nick_norm"
  ).bind(device, nick, key, today()).run();
  return json({ ok: true, nick });
}

async function lbSync(request, env) {
  const b = await body(request);
  const device = String(b && b.device || "");
  if (!DEVICE.test(device)) return json({ ok: false, error: "bad request" }, 400);
  const me = await env.DB.prepare("SELECT device FROM lb_players WHERE device = ?").bind(device).first();
  if (!me) return json({ ok: false, error: "not-joined" }, 404);
  const day = today();
  const who = "lb:" + device;
  const lim = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (lim && lim.count >= LB_SYNCS_PER_DAY) return json({ ok: false, error: "too many today" }, 429);
  const t = lbTotals(b.stamps);
  await env.DB.batch([
    env.DB.prepare("UPDATE lb_players SET month = ?, month_shops = ?, all_shops = ?, best_streak = ?, updated = ? WHERE device = ?")
      .bind(t.month, t.month_shops, t.all_shops, t.best_streak, day, device),
    env.DB.prepare("INSERT INTO limits (who, day, count) VALUES (?, ?, 1) ON CONFLICT (who, day) DO UPDATE SET count = count + 1")
      .bind(who, day),
  ]);
  return json({ ok: true, me: await lbMeRow(env, device) });
}

async function lbLeave(request, env) {
  const b = await body(request);
  const device = String(b && b.device || "");
  if (!DEVICE.test(device)) return json({ ok: false, error: "bad request" }, 400);
  await env.DB.prepare("DELETE FROM lb_players WHERE device = ?").bind(device).run();
  return json({ ok: true });
}

async function lbMeRow(env, device) {
  const month = new Date().toISOString().slice(0, 7);
  const p = await env.DB.prepare("SELECT nick, hidden, month, month_shops, all_shops, best_streak FROM lb_players WHERE device = ?")
    .bind(device).first();
  if (!p) return { joined: false };
  const ms = p.month === month ? p.month_shops : 0;
  return {
    joined: true, nick: p.nick, hidden: !!p.hidden, month, month_shops: ms, all_shops: p.all_shops, best_streak: p.best_streak,
    rank: {
      month: ms > 0 ? 1 + (await env.DB.prepare("SELECT COUNT(*) AS c FROM lb_players WHERE hidden = 0 AND month = ? AND month_shops > ?").bind(month, ms).first()).c : null,
      all: p.all_shops > 0 ? 1 + (await env.DB.prepare("SELECT COUNT(*) AS c FROM lb_players WHERE hidden = 0 AND all_shops > ?").bind(p.all_shops).first()).c : null,
      streak: p.best_streak > 0 ? 1 + (await env.DB.prepare("SELECT COUNT(*) AS c FROM lb_players WHERE hidden = 0 AND best_streak > ?").bind(p.best_streak).first()).c : null,
    },
  };
}

async function lbBoards(env) {
  const month = new Date().toISOString().slice(0, 7);
  const q = (sql, ...args) => env.DB.prepare(sql).bind(...args).all().then((r) => r.results);
  const [m, a, s, shops] = await Promise.all([
    q("SELECT nick, month_shops AS n FROM lb_players WHERE hidden = 0 AND month = ? AND month_shops > 0 " +
      "ORDER BY month_shops DESC, all_shops DESC, joined ASC LIMIT ?", month, LB_TOP),
    q("SELECT nick, all_shops AS n FROM lb_players WHERE hidden = 0 AND all_shops > 0 ORDER BY all_shops DESC, joined ASC LIMIT ?", LB_TOP),
    q("SELECT nick, best_streak AS n FROM lb_players WHERE hidden = 0 AND best_streak > 0 ORDER BY best_streak DESC, joined ASC LIMIT ?", LB_TOP),
    q("SELECT shop AS k, MAX(name) AS name, COUNT(DISTINCT device) AS n FROM reports WHERE kind = 'open-here' AND updated >= ? " +
      "GROUP BY shop ORDER BY n DESC, MAX(updated) DESC LIMIT 20", month + "-01"),
  ]);
  return json({ generated: new Date().toISOString(), month, boards: { month: m, all: a, streak: s }, shops },
    200, { "cache-control": "public, max-age=300" });
}


// ---------- install alerts (developer only) ----------
const INSTALLS_PER_ADDRESS_PER_DAY = 5;
function etDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d); // 2026-10-29
}
function tag(v) {
  return String(v || "").toLowerCase().replace(/[^a-z0-9_.\-]/g, "").slice(0, 32);
}
async function pulseTopic(key) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("knewdle-pulse:" + key));
  return "kn-" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
function sameKey(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
// ---- Shop insights (for the shops' monthly reports) ----
const EVENT_KINDS = new Set(["seen", "open", "go", "site", "menu", "share", "call", "stamp", "bowl", "wait"]);
const EVENT_POSTS_PER_DEVICE_PER_DAY = 40;
const SHOP_KEY = /^[a-z0-9.\-]{1,120}@-?\d{1,3}\.\d{2},-?\d{1,3}\.\d{2}$/;
function cleanName(v) { return String(v || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80); }
async function events(request, env) {
  const b = await body(request);
  const device = String(b && b.device || "");
  const list = Array.isArray(b && b.events) ? b.events.slice(0, 300) : null;
  if (!DEVICE.test(device) || !list) return json({ ok: false, error: "bad request" }, 400);
  if (device.startsWith("smoke-test-device")) return json({ ok: true, kept: 0 });
  const who = "ev:" + await sha256(device);
  const day = today();
  const lim = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (lim && lim.count >= EVENT_POSTS_PER_DEVICE_PER_DAY) return json({ ok: false, error: "slow down" }, 429);
  const now = new Date();
  const stmts = [env.DB.prepare("INSERT INTO limits (who, day, count) VALUES (?, ?, 1) ON CONFLICT (who, day) DO UPDATE SET count = count + 1").bind(who, day)];
  const names = new Map();
  let kept = 0;
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    const shop = String(e.k || "").toLowerCase();
    const kind = String(e.t || "");
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(e.d || "")) ? String(e.d) : etDay(now);
    // Only recent days (a phone offline for a while still counts; nothing from the far past or future).
    const age = (now - new Date(d + "T12:00:00Z")) / 86400000;
    if (!SHOP_KEY.test(shop) || !EVENT_KINDS.has(kind) || age > 45 || age < -2) continue;
    const month = d.slice(0, 7);
    kept++;
    if (!names.has(shop) && cleanName(e.name)) {
      const la = Number(e.la), lo = Number(e.lo);
      names.set(shop, [cleanName(e.name), Number.isFinite(la) ? la : null, Number.isFinite(lo) ? lo : null]);
    }
    if (kind === "bowl") {
      const style = String(e.s || "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 40);
      if (!style) continue;
      stmts.push(env.DB.prepare("INSERT INTO shop_bowls (shop, month, style, n) VALUES (?, ?, ?, 1) ON CONFLICT (shop, month, style) DO UPDATE SET n = n + 1")
        .bind(shop, month, style));
      continue;
    }
    stmts.push(env.DB.prepare("INSERT INTO shop_stats (shop, day, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT (shop, day, kind) DO UPDATE SET n = n + 1")
      .bind(shop, d, kind));
    if (kind === "stamp") {
      const v = (await sha256((env.PULSE_KEY || "salt") + "|" + month + "|" + device)).slice(0, 16);
      stmts.push(env.DB.prepare("INSERT INTO shop_visitors (shop, month, v, n) VALUES (?, ?, ?, 1) ON CONFLICT (shop, month, v) DO UPDATE SET n = n + 1")
        .bind(shop, month, v));
      const w = parseInt(e.w, 10), h = parseInt(e.h, 10);
      if (w >= 0 && w <= 6 && h >= 0 && h <= 23) {
        stmts.push(env.DB.prepare("INSERT INTO shop_hours (shop, month, dow, hour, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT (shop, month, dow, hour) DO UPDATE SET n = n + 1")
          .bind(shop, month, w, h));
      }
    }
  }
  for (const [shop, [name, la, lo]] of names) {
    stmts.push(env.DB.prepare("INSERT INTO shop_info (shop, name, lat, lon, updated) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT (shop) DO UPDATE SET name = excluded.name, lat = COALESCE(excluded.lat, lat), lon = COALESCE(excluded.lon, lon), updated = excluded.updated")
      .bind(shop, name, la, lo, day));
  }
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  return json({ ok: true, kept });
}
function sinceDay(days) { return days > 0 ? etDay(new Date(Date.now() - (days - 1) * 86400000)) : "0000-00-00"; }
async function pulseShops(env, days, q) {
  const since = sinceDay(days);
  const [stats, info, vis] = await Promise.all([
    env.DB.prepare("SELECT shop, kind, SUM(n) AS n FROM shop_stats WHERE day >= ? GROUP BY shop, kind").bind(since).all(),
    env.DB.prepare("SELECT shop, name, lat, lon FROM shop_info").all(),
    env.DB.prepare("SELECT shop, COUNT(*) AS people, SUM(CASE WHEN n >= 2 THEN 1 ELSE 0 END) AS repeat FROM shop_visitors WHERE month >= ? GROUP BY shop")
      .bind(since.slice(0, 7)).all(),
  ]);
  const meta = new Map((info.results || []).map((r) => [r.shop, r]));
  const out = new Map();
  for (const r of stats.results || []) {
    const m = meta.get(r.shop) || {};
    const pt = shopPoint(r.shop);
    const o = out.get(r.shop) || { shop: r.shop, name: m.name || r.shop.split("@")[0], lat: m.lat ?? (pt ? pt[0] : null), lon: m.lon ?? (pt ? pt[1] : null),
      seen: 0, open: 0, go: 0, site: 0, menu: 0, share: 0, call: 0, wait: 0, stamp: 0, people: 0, repeat: 0 };
    o[r.kind] = r.n;
    out.set(r.shop, o);
  }
  for (const v of vis.results || []) { const o = out.get(v.shop); if (o) { o.people = v.people; o.repeat = v.repeat; } }
  let shops = [...out.values()].sort((a, b) => b.stamp - a.stamp || b.go - a.go || b.open - a.open || b.seen - a.seen);
  const total = shops.length;
  // Pulse's search box: match the name or the shop key (its website), across every shop, not just the top 1,000.
  const term = String(q || "").trim().toLowerCase().slice(0, 60);
  if (term.length >= 2) shops = shops.filter((o) => String(o.name || "").toLowerCase().includes(term) || o.shop.includes(term));
  return { days, q: term || null, shops: shops.slice(0, 1000), shops_total: total, matches: term.length >= 2 ? shops.length : null };
}
async function pulseShop(env, shop, days) {
  const since = sinceDay(days), month = since.slice(0, 7);
  const [daily, hours, bowls, vis, info] = await Promise.all([
    env.DB.prepare("SELECT day, kind, n FROM shop_stats WHERE shop = ? AND day >= ? ORDER BY day").bind(shop, since).all(),
    env.DB.prepare("SELECT dow, hour, SUM(n) AS n FROM shop_hours WHERE shop = ? AND month >= ? GROUP BY dow, hour").bind(shop, month).all(),
    env.DB.prepare("SELECT style, SUM(n) AS n FROM shop_bowls WHERE shop = ? AND month >= ? GROUP BY style ORDER BY n DESC").bind(shop, month).all(),
    env.DB.prepare("SELECT COUNT(*) AS people, SUM(CASE WHEN n >= 2 THEN 1 ELSE 0 END) AS repeat FROM shop_visitors WHERE shop = ? AND month >= ?").bind(shop, month).first(),
    env.DB.prepare("SELECT name, lat, lon FROM shop_info WHERE shop = ?").bind(shop).first(),
  ]);
  return { shop, name: info ? info.name : shop.split("@")[0], days, daily: daily.results || [], hours: hours.results || [],
           bowls: bowls.results || [], people: vis ? vis.people || 0 : 0, repeat: vis ? vis.repeat || 0 : 0 };
}

// ---- Where each copy of the app came from (catches copies on other stores and repackaged clones) ----
const OUR_PKG = "com.swatsrocks.knewdle";
const STORES = {
  "com.android.vending": "Google Play", "com.sec.android.app.samsungapps": "Galaxy Store", "com.amazon.venezia": "Amazon Appstore",
  "com.huawei.appmarket": "Huawei AppGallery", "cm.aptoide.pt": "Aptoide", "com.apkpure.aegon": "APKPure", "com.uptodown": "Uptodown",
  "com.xiaomi.market": "Xiaomi GetApps", "com.xiaomi.mipicks": "Xiaomi GetApps", "com.heytap.market": "OPPO App Market",
  "com.oppo.market": "OPPO App Market", "com.bbk.appstore": "vivo App Store", "com.vivo.appstore": "vivo App Store",
  "com.android.shell": "Installed from a computer", "com.google.android.packageinstaller": "APK file (sideloaded)",
  "com.android.packageinstaller": "APK file (sideloaded)", "none": "Unknown / preinstalled",
};
function storeName(installer) {
  if (!installer) return null;
  return STORES[installer] || installer;
}
function pkgName(v) { return String(v || "").replace(/[^A-Za-z0-9_.]/g, "").slice(0, 100) || null; }
function sigHex(v) { const h = String(v || "").toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 64); return h.length >= 16 ? h : null; }
// The signatures Google Play installs carry are the real app; anything else (or another package name) is suspect.
async function trustedSigs(env) {
  const r = await env.DB.prepare("SELECT DISTINCT sig FROM installs WHERE installer = 'com.android.vending' AND pkg = ? AND sig IS NOT NULL")
    .bind(OUR_PKG).all();
  return new Set((r.results || []).map((x) => x.sig));
}
function suspectWhy(row, trusted) {
  if (row.pkg && row.pkg !== OUR_PKG) return "renamed copy (" + row.pkg + ")";
  if (row.sig && trusted.size && !trusted.has(row.sig)) return "signed with a different key";
  return null;
}
async function originStats(env) {
  const [stores, rows, trusted] = await Promise.all([
    env.DB.prepare("SELECT COALESCE(installer, '') AS i, COUNT(*) AS n FROM installs WHERE device NOT LIKE 'smoke-test-device%' GROUP BY i ORDER BY n DESC").all(),
    env.DB.prepare("SELECT ts, installer, pkg, sig, city, region, country FROM installs WHERE (sig IS NOT NULL OR pkg IS NOT NULL) AND device NOT LIKE 'smoke-test-device%' ORDER BY ts DESC LIMIT 2000").all(),
    trustedSigs(env),
  ]);
  const byStore = {};
  let unknown = 0;
  for (const r of stores.results || []) {
    if (!r.i) { unknown += r.n; continue; }
    const name = storeName(r.i); byStore[name] = (byStore[name] || 0) + r.n;
  }
  const copies = [];
  for (const r of rows.results || []) {
    const why = suspectWhy(r, trusted);
    if (why) copies.push({ ts: r.ts, store: storeName(r.installer) || "unknown", why, sig: (r.sig || "").slice(0, 12),
                           where: r.city ? r.city + (r.region ? ", " + r.region : "") : (r.country || null) });
  }
  return { stores: byStore, not_reported: unknown, copies: copies.slice(0, 20), copies_total: copies.length,
           trusted_keys: [...trusted].map((s) => s.slice(0, 12)) };
}

async function pulseStats(env) {
  const day = etDay();
  const [tot, td, last, srcs, recent] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM installs").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM installs WHERE day = ?").bind(day).first(),
    env.DB.prepare("SELECT ts, src, medium FROM installs ORDER BY ts DESC LIMIT 1").first(),
    env.DB.prepare("SELECT src, COUNT(*) AS n FROM installs WHERE day = ? GROUP BY src ORDER BY n DESC").bind(day).all(),
    env.DB.prepare("SELECT ts, src, medium, installer FROM installs ORDER BY ts DESC LIMIT 20").all(),
  ]);
  const rec = (recent.results || []).map((r) => ({ ts: r.ts, src: r.src, medium: r.medium, store: storeName(r.installer) }));
  let web = null;
  try { web = await webStats(env); } catch (e) { web = null; }   // before the web tables exist
  return { total: tot ? tot.n : 0, today: td ? td.n : 0, day, last: last || null,
           sources_today: srcs.results || [], recent: rec, web };
}
async function install(request, env) {
  const b = await body(request);
  const device = String(b && b.device || "");
  if (!DEVICE.test(device)) return json({ ok: false, error: "bad request" }, 400);
  const src = tag(b.src) || "unknown", medium = tag(b.medium) || "unknown";
  // Which store installed this copy, its package name and its signing-key fingerprint (sent by 1.16.4+).
  const installer = b.installer === undefined ? null : (pkgName(b.installer) || "none");
  const pkg = pkgName(b.pkg), sig = sigHex(b.sig);
  const who = "in:" + await sha256(request.headers.get("cf-connecting-ip") || "?");
  const day = today();
  const lim = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (lim && lim.count >= INSTALLS_PER_ADDRESS_PER_DAY) return json({ ok: true });
  // City-level place from Cloudflare's network lookup (no GPS, never the address itself).
  const cf = request.cf || {};
  // Any country (a phone abroad, on a VPN or a carrier that routes through another country still counts).
  const geoOk = Number.isFinite(Number(cf.latitude)) && Number.isFinite(Number(cf.longitude));
  const country = String(cf.country || "").slice(0, 2) || null;
  const city = geoOk ? String(cf.city || "").slice(0, 60) || null : null;
  const region = geoOk ? String((country === "US" ? cf.regionCode : country) || cf.region || "").slice(0, 40) || null : null;
  const lat = geoOk ? Math.round(Number(cf.latitude) * 100) / 100 : null;
  const lon = geoOk ? Math.round(Number(cf.longitude) * 100) / 100 : null;
  const [r] = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO installs (device, src, medium, day, ts, city, region, lat, lon, country, installer, pkg, sig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(device, src, medium, etDay(), Date.now(), city, region, lat, lon, country, installer, pkg, sig),
    env.DB.prepare("INSERT INTO limits (who, day, count) VALUES (?, ?, 1) ON CONFLICT (who, day) DO UPDATE SET count = count + 1")
      .bind(who, day),
  ]);
  const isNew = r && r.meta && r.meta.changes > 0;
  if (!isNew && (installer || pkg || sig)) {
    // A phone that installed before 1.16.4 reporting where it came from, once, after updating.
    await env.DB.prepare("UPDATE installs SET installer = COALESCE(installer, ?), pkg = COALESCE(pkg, ?), sig = COALESCE(sig, ?) WHERE device = ?")
      .bind(installer, pkg, sig, device).run();
  }
  let suspect = null;
  if ((pkg || sig) && !device.startsWith("smoke-test-device")) {
    try { suspect = suspectWhy({ pkg, sig }, await trustedSigs(env)); } catch (e) { suspect = null; }
  }
  if ((isNew || suspect) && env.PULSE_KEY && !device.startsWith("smoke-test-device")) {
    try {
      const st = await pulseStats(env);
      const msg = JSON.stringify({ kind: isNew ? "install" : "origin", total: st.total, today: st.today, src, medium, ts: Date.now(),
                                   city: city ? city + (region ? ", " + region : "") : null,
                                   store: storeName(installer), suspect });
      await fetch("https://ntfy.sh/" + await pulseTopic(env.PULSE_KEY), { method: "POST", body: msg });
    } catch (e) { /* the widget also checks /pulse every 15 minutes */ }
  }
  return json({ ok: true });
}

// ---------- The web version (docs/now/) and the shop-kit QR link (docs/go/) ----------
const WEB_DEVICE = /^web-[a-z0-9]{16,40}$/;
const QR_SHOP = /^[a-z0-9][a-z0-9.\-]{0,79}(@-?\d{1,3}\.\d{2},-?\d{1,3}\.\d{2})?$/;

// A browser opened the web version: counted once per day; "standalone" = opened from the home screen.
async function webHello(request, env) {
  const b = await body(request);
  const device = String(b && b.device || "");
  if (!WEB_DEVICE.test(device)) return json({ ok: false, error: "bad request" }, 400);
  const day = etDay();
  const standalone = b.standalone ? 1 : 0;
  const src = tag(b.src) || null;
  await env.DB.prepare(
    "INSERT INTO web_visits (day, device, standalone, src) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (day, device) DO UPDATE SET standalone = MAX(standalone, excluded.standalone), src = COALESCE(src, excluded.src)"
  ).bind(day, device, standalone, src).run();
  if (standalone || b.installed) {
    const r = await env.DB.prepare("INSERT OR IGNORE INTO web_saved (device, day, ts) VALUES (?, ?, ?)").bind(device, day, Date.now()).run();
    if (r && r.meta && r.meta.changes > 0) {
      const w = await webStats(env);
      await pushPulse(env, { kind: "web", what: "saved", ts: Date.now(), saved_total: w.saved_total, visitors_today: w.visitors_today });
    }
  }
  return json({ ok: true });
}

// A shop-kit QR code was scanned (the go page sends this before sending the phone on).
async function qrScan(request, env) {
  const b = await body(request);
  const shop = String(b && b.shop || "").toLowerCase().slice(0, 120) || "kit";
  const os = ["android", "ios", "other"].includes(b && b.os) ? b.os : "other";
  if (!QR_SHOP.test(shop)) return json({ ok: false, error: "bad request" }, 400);
  const day = etDay();
  const who = "qr:" + await sha256((request.headers.get("cf-connecting-ip") || "?") + "|" + day);
  const lim = await env.DB.prepare("SELECT count FROM limits WHERE who = ? AND day = ?").bind(who, day).first();
  if (lim && lim.count >= 30) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO qr_scans (day, shop, os, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, shop, os) DO UPDATE SET n = n + 1")
      .bind(day, shop, os),
    env.DB.prepare("INSERT INTO limits (who, day, count) VALUES (?, ?, 1) ON CONFLICT (who, day) DO UPDATE SET count = count + 1")
      .bind(who, day),
  ]);
  const w = await webStats(env);
  await pushPulse(env, { kind: "scan", ts: Date.now(), shop, os, scans_today: w.scans_today });
  return json({ ok: true });
}

async function webStats(env) {
  const day = etDay();
  const [vt, va, st, sd, qt, qa, qs] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM web_visits WHERE day = ?").bind(day).first(),
    env.DB.prepare("SELECT COUNT(DISTINCT device) AS n FROM web_visits").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM web_saved").first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM web_saved WHERE day = ?").bind(day).first(),
    env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM qr_scans WHERE day = ?").bind(day).first(),
    env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM qr_scans").first(),
    env.DB.prepare("SELECT shop, SUM(n) AS n FROM qr_scans WHERE day >= date('now','-30 days') GROUP BY shop ORDER BY n DESC LIMIT 5").all(),
  ]);
  return { visitors_today: vt ? vt.n : 0, visitors_total: va ? va.n : 0, saved_total: st ? st.n : 0, saved_today: sd ? sd.n : 0,
           scans_today: qt ? qt.n : 0, scans_total: qa ? qa.n : 0, top_scans: qs.results || [] };
}

// Taps on the shopping links in the app's Instant tab (immi affiliate links). Counted per tap, pushed to Pulse with
// its own alert. Phones are kept as a monthly-salted hash (only to cap spam), never the raw device ID.
const SHOP_HOSTS = ["collabs.shop", "shop.immieats.com", "immieats.com"];
const MAX_SHOP_TAPS_PER_DAY = 40;

async function shopClick(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: "bad json" }, 400); }
  const device = String(body.device || "");
  const item = String(body.item || "").replace(/\s+/g, " ").trim().slice(0, 60);
  let host = "";
  try { host = new URL(String(body.link || "")).hostname.replace(/^www\./, ""); } catch { host = ""; }
  if (device.length < 8 || !item || !SHOP_HOSTS.includes(host)) return json({ ok: false, error: "bad request" }, 400);
  // Where the tap came from: the web version says which kind of phone; the Android app sends no src.
  const src = ["iphone", "android", "computer"].includes(String(body.src)) ? String(body.src) : "app";
  const now = new Date();
  const day = etDay();   // Eastern, same "today" as installs
  const who = (await sha256("shop:" + day.slice(0, 7) + ":" + device)).slice(0, 24);
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM shop_clicks WHERE who = ? AND day = ?").bind(who, day).first();
  if (n >= MAX_SHOP_TAPS_PER_DAY) return json({ ok: false, error: "slow down" }, 429);
  await env.DB.prepare("INSERT INTO shop_clicks (ts, day, item, host, who, src) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(now.getTime(), day, item, host, who, src).run();
  if (env.PULSE_KEY && !device.startsWith("smoke-test-device")) {
    try {
      const t = await env.DB.prepare("SELECT COUNT(*) AS today, (SELECT COUNT(*) FROM shop_clicks) AS total FROM shop_clicks WHERE day = ?")
        .bind(day).first();
      const msg = JSON.stringify({ kind: "shop", item, src, today: t.today, total: t.total, ts: now.getTime() });
      await fetch("https://ntfy.sh/" + await pulseTopic(env.PULSE_KEY), { method: "POST", body: msg });
    } catch (e) { /* Pulse also reads /pulse/shop-clicks when opened */ }
  }
  return json({ ok: true });
}

async function pulseShopClicks(env) {
  const day = etDay();   // Eastern, same "today" as installs
  // src: app = Android app; iphone / android / computer = web version (taps before Dec 2026 have none: Android app).
  const [tot, items, recent, bySrc] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS total, SUM(day = ?) AS today, COUNT(DISTINCT who) AS people FROM shop_clicks").bind(day).first(),
    env.DB.prepare("SELECT item, COUNT(*) AS n, SUM(COALESCE(src, 'app') = 'app') AS app, SUM(src = 'iphone') AS iphone, " +
      "SUM(src = 'android') AS android, SUM(src = 'computer') AS computer FROM shop_clicks GROUP BY item ORDER BY n DESC").all(),
    env.DB.prepare("SELECT ts, item, COALESCE(src, 'app') AS src FROM shop_clicks ORDER BY ts DESC LIMIT 25").all(),
    env.DB.prepare("SELECT COALESCE(src, 'app') AS src, COUNT(*) AS n, SUM(day = ?) AS today FROM shop_clicks GROUP BY 1").bind(day).all(),
  ]);
  const sources = {};
  for (const r of bySrc.results) sources[r.src] = { n: r.n, today: r.today || 0 };
  return { total: tot.total || 0, today: tot.today || 0, people: tot.people || 0, items: items.results, recent: recent.results, sources };
}

// Pushes one message to the private Knewdle Pulse topic (ntfy.sh). Never throws.
async function pushPulse(env, msg) {
  if (!env.PULSE_KEY) return;
  try { await fetch("https://ntfy.sh/" + await pulseTopic(env.PULSE_KEY), { method: "POST", body: JSON.stringify(msg) }); } catch (e) { /* Pulse re-reads on open */ }
}

// Where installs come from, for the private Pulse map.
function shopPoint(shop) {
  const m = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(String(shop || ""));
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (Math.abs(lat) < 0.5 && Math.abs(lon) < 0.5)) return null;
  return [Math.round(lat * 10) / 10, Math.round(lon * 10) / 10];
}
async function pulseMap(env, days) {
  const since = days > 0 ? Date.now() - days * 86400000 : 0;
  const [inst, all, rated, reported, unplaced] = await Promise.all([
    env.DB.prepare("SELECT city, region, lat, lon, src, medium FROM installs WHERE lat IS NOT NULL AND ts >= ? AND device NOT LIKE 'smoke-test-device%'")
      .bind(since).all(),
    env.DB.prepare("SELECT device, lat, ts FROM installs").all(),
    env.DB.prepare("SELECT device, shop, updated FROM ratings WHERE device NOT LIKE 'smoke-test-device%'").all(),
    env.DB.prepare("SELECT device, shop, updated FROM reports WHERE device NOT LIKE 'smoke-test-device%'").all(),
    // Installs since city tracking began (the first one with a city) that still have none.
    env.DB.prepare("SELECT COALESCE(country, '') AS c, COUNT(*) AS n FROM installs WHERE lat IS NULL AND ts >= ? " +
      "AND ts >= (SELECT COALESCE(MIN(ts), 9e15) FROM installs WHERE lat IS NOT NULL) AND device NOT LIKE 'smoke-test-device%' GROUP BY c")
      .bind(since).all(),
  ]);
  const noPlace = {};
  for (const r of unplaced.results || []) noPlace[r.c || "unknown"] = r.n;
  const byCity = new Map();
  for (const r of inst.results || []) {
    const k = (r.city || "?") + "|" + (r.region || "") ;
    const c = byCity.get(k) || { city: r.city, region: r.region, lat: 0, lon: 0, n: 0, src: {} };
    c.lat += r.lat; c.lon += r.lon; c.n += 1;
    const label = r.src === "google-play" && r.medium === "organic" ? "play-search" : (r.src || "unknown");
    c.src[label] = (c.src[label] || 0) + 1;
    byCity.set(k, c);
  }
  const installs = [...byCity.values()].map((c) => ({ ...c, lat: Math.round(c.lat / c.n * 100) / 100, lon: Math.round(c.lon / c.n * 100) / 100 }))
    .sort((a, b) => b.n - a.n);
  // Earlier phones: no city on file, so use the first shop they rated or reported (they were there in person).
  const located = new Set((all.results || []).filter((r) => r.lat !== null).map((r) => r.device));
  const first = new Map();
  for (const r of [...(rated.results || []), ...(reported.results || [])]) {
    if (located.has(r.device)) continue;
    const p = shopPoint(r.shop);
    if (!p) continue;
    const f = first.get(r.device);
    if (!f || r.updated < f.updated) first.set(r.device, { updated: r.updated, p });
  }
  const byArea = new Map();
  for (const { p } of first.values()) {
    const k = p.join(",");
    byArea.set(k, (byArea.get(k) || 0) + 1);
  }
  const earlier = [...byArea.entries()].map(([k, n]) => { const [lat, lon] = k.split(",").map(Number); return { lat, lon, n }; })
    .sort((a, b) => b.n - a.n);
  const placedN = installs.reduce((t, c) => t + c.n, 0);
  const unplacedN = Object.values(noPlace).reduce((t, n) => t + n, 0);
  return { days, installs, earlier, installs_total: placedN, in_range: placedN + unplacedN, unplaced: unplacedN,
           unplaced_by_country: noPlace,
           earlier_total: earlier.reduce((t, c) => t + c.n, 0) };
}


export default {
  // Hourly: re-checks open Featured subscriptions with PayPal (a missed webhook never matters).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(featured.resync(env, (m) => pushPulse(env, m)).catch(() => {}));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "content-type" } });
    }
    try {
      if (url.pathname === "/rate" && request.method === "POST") return await rate(request, env);
      if (url.pathname === "/rate-bowl" && request.method === "POST") return await rateBowl(request, env);
      if (url.pathname === "/averages" && request.method === "GET") return await averages(env);
      if (url.pathname === "/report" && request.method === "POST") return await report(request, env);
      if (url.pathname === "/unreport" && request.method === "POST") return await unreport(request, env);
      if (url.pathname === "/closed" && request.method === "GET") return await closed(env, url.searchParams.get("all") === "1");
      if (url.pathname === "/lb" && request.method === "GET") return await lbBoards(env);
      if (url.pathname === "/lb/me" && request.method === "GET") {
        const device = String(url.searchParams.get("device") || "");
        if (!DEVICE.test(device)) return json({ ok: false, error: "bad request" }, 400);
        return json({ ok: true, me: await lbMeRow(env, device) });
      }
      if (url.pathname === "/lb/join" && request.method === "POST") return await lbJoin(request, env);
      if (url.pathname === "/lb/sync" && request.method === "POST") return await lbSync(request, env);
      if (url.pathname === "/lb/leave" && request.method === "POST") return await lbLeave(request, env);
      if (url.pathname === "/install" && request.method === "POST") return await install(request, env);
      if (url.pathname === "/shopclick" && request.method === "POST") return await shopClick(request, env);
      if (url.pathname === "/pulse/shop-clicks" && request.method === "GET") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        return json({ ok: true, ...(await pulseShopClicks(env)) }, 200, { "cache-control": "no-store" });
      }
      if (url.pathname === "/events" && request.method === "POST") return await events(request, env);
      if (url.pathname === "/web/hello" && request.method === "POST") return await webHello(request, env);
      if (url.pathname === "/go" && request.method === "POST") return await qrScan(request, env);
      if ((url.pathname === "/pulse/shops" || url.pathname === "/pulse/shop") && request.method === "GET") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const days = Math.max(0, Math.min(3650, parseInt(url.searchParams.get("days") || "30", 10) || 0));
        if (url.pathname === "/pulse/shops") return json({ ok: true, ...(await pulseShops(env, days, url.searchParams.get("q"))) }, 200, { "cache-control": "no-store" });
        const shop = String(url.searchParams.get("shop") || "").toLowerCase();
        if (!SHOP_KEY.test(shop)) return json({ ok: false, error: "bad request" }, 400);
        return json({ ok: true, ...(await pulseShop(env, shop, days)) }, 200, { "cache-control": "no-store" });
      }
      // Pulse's Outreach queue: shops' own contact details, and who has been sent their kit.
      if (url.pathname === "/pulse/contacts" && request.method === "GET") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const [c, o] = await Promise.all([
          env.DB.prepare("SELECT site, ig, email FROM shop_contacts").all(),
          env.DB.prepare("SELECT shop, channel, ts FROM outreach").all(),
        ]);
        return json({ ok: true, contacts: c.results || [], sent: o.results || [] }, 200, { "cache-control": "no-store" });
      }
      // A shop's Instagram or email typed in by hand in Pulse (for sites the weekly check can't read).
      if (url.pathname === "/pulse/contact" && request.method === "POST") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const b = await body(request);
        const site = String(b && b.site || "").toLowerCase().trim().slice(0, 200);
        const ig = String(b && b.ig || "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/\/.*$/, "").toLowerCase();
        const email = String(b && b.email || "").trim().toLowerCase();
        if (!/^[a-z0-9.-]+\.[a-z]{2,}(\/[a-z0-9._~\/-]*)?$/.test(site)) return json({ ok: false, error: "bad site" }, 400);
        if (ig && !/^[a-z0-9._]{1,30}$/.test(ig)) return json({ ok: false, error: "bad instagram" }, 400);
        if (email && !/^[^\s@]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return json({ ok: false, error: "bad email" }, 400);
        if (!ig && !email) return json({ ok: false, error: "empty" }, 400);
        await env.DB.prepare("INSERT INTO shop_contacts (site, ig, email, updated) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT (site) DO UPDATE SET ig = COALESCE(excluded.ig, ig), email = COALESCE(excluded.email, email), updated = excluded.updated")
          .bind(site, ig || null, email || null, new Date().toISOString().slice(0, 10)).run();
        return json({ ok: true, site, ig: ig || null, email: email || null });
      }
      if (url.pathname === "/pulse/outreach" && request.method === "POST") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const b = await body(request);
        const shop = String(b && b.shop || "").toLowerCase().slice(0, 120);
        const channel = String(b && b.channel || "");
        if (!SHOP_KEY.test(shop) || !["ig", "email", "skip"].includes(channel)) return json({ ok: false, error: "bad request" }, 400);
        if (b.undo) await env.DB.prepare("DELETE FROM outreach WHERE shop = ? AND channel = ?").bind(shop, channel).run();
        else await env.DB.prepare("INSERT OR REPLACE INTO outreach (shop, channel, ts) VALUES (?, ?, ?)").bind(shop, channel, Date.now()).run();
        return json({ ok: true });
      }
      if (url.pathname === "/pulse/map" && request.method === "GET") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const days = Math.max(0, Math.min(3650, parseInt(url.searchParams.get("days") || "0", 10) || 0));
        return json({ ok: true, ...(await pulseMap(env, days)) }, 200, { "cache-control": "no-store" });
      }
      if (url.pathname === "/pulse/origin" && request.method === "GET") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        return json({ ok: true, ...(await originStats(env)) }, 200, { "cache-control": "no-store" });
      }
      if (url.pathname === "/overrides" && request.method === "GET") return await overrides(env, url.searchParams.get("test") === "1");
      // Knewdle NOW Featured (shop subscriptions through PayPal), see featured.js.
      const push = (m) => pushPulse(env, m);
      if (url.pathname === "/featured/offer" && request.method === "GET") return await featured.offer(env);
      if (url.pathname === "/featured/start" && request.method === "POST") return await featured.start(request, env, push);
      if (url.pathname === "/featured/problem" && request.method === "POST") return await featured.pageProblem(request, env, push);
      if (url.pathname === "/featured/event" && request.method === "POST") return await featured.pageEvent(request, env, push);
      if (url.pathname === "/paypal/webhook" && request.method === "POST") return await featured.webhook(request, env, push);
      if (url.pathname.startsWith("/pulse/subs") || url.pathname === "/pulse/paypal/setup") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        if (url.pathname === "/pulse/paypal/setup" && request.method === "POST") {
          try { return json(await featured.setup(env, url.origin)); }
          catch (e) { return json({ ok: false, error: String(e.message || e), detail: e.data || null }, 502); }
        }
        if (url.pathname === "/pulse/subs" && request.method === "GET") return json({ ok: true, ...(await featured.pulseSubs(env)) }, 200, { "cache-control": "no-store" });
        if (url.pathname === "/pulse/subs/action" && request.method === "POST") return await featured.pulseSubAction(request, env);
      }
      if (url.pathname === "/pulse/fix" && (request.method === "GET" || request.method === "POST")) {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const out = await pulseFix(request, env);
        if (!out) return json({ ok: false, error: "bad request" }, 400);
        if (out.error) return json({ ok: false, error: out.error }, 422);
        return json({ ok: true, ...out }, 200, { "cache-control": "no-store" });
      }
      if ((url.pathname === "/pulse/open" || url.pathname === "/pulse/hide") && (request.method === "GET" || request.method === "POST")) {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        const out = await pulseDevList(request, env, url.pathname.endsWith("/hide") ? "hide" : "open");
        if (!out) return json({ ok: false, error: "bad request" }, 400);
        return json({ ok: true, ...out }, 200, { "cache-control": "no-store" });
      }
      if (url.pathname === "/pulse" && request.method === "GET") {
        if (!env.PULSE_KEY || !sameKey(String(url.searchParams.get("key") || ""), env.PULSE_KEY)) return json({ ok: false, error: "not found" }, 404);
        return json({ ok: true, ...(await pulseStats(env)) }, 200, { "cache-control": "no-store" });
      }
      if (url.pathname === "/") return json({ name: "Knewdle NOW ratings", info: "https://swatsrocks.github.io/knewdle-data/" });
      return json({ ok: false, error: "not found" }, 404);
    } catch (e) {
      return json({ ok: false, error: "server error" }, 500);
    }
  },
};
