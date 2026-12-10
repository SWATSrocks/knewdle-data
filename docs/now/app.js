/* Knewdle NOW on the web: the Find, Map and kNOWledge parts of the Android app for any phone browser.
   Data: shops.json (built every 30 minutes by menucheck/webdata.py), knowledge.json, ratings.json, and the
   Featured list from the ratings Worker. Your location stays in your browser; only anonymous counts
   (a random ID, which shops were opened or got directions) go to the Worker, like the app. */
(() => {
"use strict";
const WORKER = "https://knewdle-ratings.swatsrocks.workers.dev";
const PLAY = "https://play.google.com/store/apps/details?id=com.swatsrocks.knewdle";
const UA = navigator.userAgent || "";
const IS_ANDROID = /Android/i.test(UA);
const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const STANDALONE = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
const params = new URLSearchParams(location.search);
const SRC = (params.get("src") || params.get("utm_source") || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- small storage that never throws (private mode, blocked storage) ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem("kn_" + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("kn_" + k, JSON.stringify(v)); } catch (e) { /* fine */ } },
};
function deviceId() {
  let id = store.get("device", null);
  if (!id || !/^web-[a-z0-9]{16,40}$/.test(id)) {
    const a = new Uint8Array(12); (crypto || window.msCrypto).getRandomValues(a);
    id = "web-" + [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
    store.set("device", id);
  }
  return id;
}
const DEVICE = deviceId();

// ---------- state ----------
const S = {
  shops: [], here: null, label: "", radius: store.get("radius", 10), onlyShops: false, style: null, late: false, openNow: false,
  featuredView: false, featured: [], ratings: { shops: {}, bowls: {} }, know: null, view: "list", shown: 60, cities: null,
};
const RADII = [3, 5, 10, 25];

// ---------- geometry ----------
function meters(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLa = (b.la - a.la) * r, dLo = (b.lo - a.lo) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.la * r) * Math.cos(b.la * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const miles = (m) => m / 1609.344;
function fmtMiles(m) { const mi = miles(m); return mi < 0.1 ? "right here" : mi < 10 ? mi.toFixed(1) + " mi" : Math.round(mi).toLocaleString() + " mi"; }
const FILLER = new Set(["ramen", "restaurant", "noodle", "noodles", "house", "bar", "kitchen", "the", "and", "japanese", "shop"]);
const words = (n) => new Set(n.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !FILLER.has(w)));
function samePlace(a, b) {
  const d = meters(a, b); if (d > 150) return false;
  const na = a.n.toLowerCase().trim(), nb = b.n.toLowerCase().trim();
  if (na === nb) return true;
  if (d < 20 && (na.includes(nb) || nb.includes(na))) return true;
  const wa = words(na), wb = words(nb);
  return wa.size > 0 && wb.size > 0 && [...wa].some((w) => wb.has(w)) && d < 120;
}

// ---------- hours (week = 7 days, Monday first, spans in minutes; a close past 1440 runs past midnight) ----------
function clock(m) {
  m = ((m % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60, ap = h < 12 ? "AM" : "PM", h12 = h % 12 || 12;
  if (m === 0) return "midnight";
  if (m === 720) return "noon";
  return h12 + (mm ? ":" + String(mm).padStart(2, "0") : "") + " " + ap;
}
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function status(h, now = new Date()) {
  if (!h || h.length !== 7) return null;
  const d = (now.getDay() + 6) % 7, m = now.getHours() * 60 + now.getMinutes();
  for (const [, c] of h[(d + 6) % 7] || []) if (c > 1440 && m < c - 1440) return { open: true, left: c - 1440 - m, closes: c };
  for (const [o, c] of h[d] || []) if (m >= o && m < c) return { open: true, left: c - m, closes: c };
  for (let i = 0; i < 8; i++) {
    const dd = (d + i) % 7;
    const spans = (h[dd] || []).slice().sort((a, b) => a[0] - b[0]);
    for (const [o] of spans) if (i > 0 || o > m) return { open: false, opens: o, inDays: i, day: dd };
  }
  return { open: false };
}
function statusText(st) {
  if (!st) return { cls: "unknown", text: "Hours unknown" };
  if (st.open) return st.left <= 60 ? { cls: "soon", text: "Closes soon · " + clock(st.closes) } : { cls: "open", text: "Open now · closes " + clock(st.closes) };
  if (st.opens == null) return { cls: "closed", text: "Closed" };
  const when = st.inDays === 0 ? "" : st.inDays === 1 ? " tomorrow" : " " + DAYS[st.day];
  return { cls: "closed", text: "Closed · opens " + clock(st.opens) + when };
}
function openLate(h, now = new Date()) {
  if (!h || h.length !== 7) return false;
  const d = (now.getDay() + 6) % 7, m = now.getHours() * 60 + now.getMinutes();
  if (m < 300) return (h[(d + 6) % 7] || []).some(([, c]) => c > 1440 && m < c - 1440) || (h[d] || []).some(([o, c]) => m >= o && m < c);
  return (h[d] || []).some(([, c]) => c >= 1380 && c > m);
}
const spansText = (sp) => !sp || !sp.length ? "Closed" : sp.map(([o, c]) => clock(o) + "–" + clock(c)).join(", ");

// ---------- styles ----------
let HINTS = {};
function serves(r, id) {
  if (r.st && r.st.includes(id)) return true;
  const h = HINTS[id]; return h ? h.test(r.n) : false;
}
const styleName = (id) => (S.know && S.know.styles.find((c) => c.id === id) || {}).name || id;

// ---------- anonymous counts, the same kinds the app sends (shop owners see them in their reports) ----------
let queue = store.get("queue", []);
const seenToday = (() => { const t = store.get("seen", {}); return t.day === today() ? t : { day: today(), k: {} }; })();
function today(d = new Date()) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function track(r, kind, extra) {
  if (!r || !r.k) return;
  if (kind === "seen") { if (seenToday.k[r.k]) return; seenToday.k[r.k] = 1; store.set("seen", seenToday); }
  const n = new Date();
  queue.push({ k: r.k, name: r.n.slice(0, 80), la: Math.round(r.la * 1e4) / 1e4, lo: Math.round(r.lo * 1e4) / 1e4, t: kind,
               d: today(n), w: (n.getDay() + 6) % 7, h: n.getHours(), ...(extra || {}) });
  if (queue.length > 600) queue = queue.slice(-600);
  store.set("queue", queue);
  if (kind !== "seen") flush();
}
let flushTimer = null;
function flush(beacon) {
  if (!queue.length) return;
  clearTimeout(flushTimer);
  const batch = queue.slice(0, 300);
  const body = JSON.stringify({ device: DEVICE, events: batch });
  const done = () => { queue = queue.slice(batch.length); store.set("queue", queue); };
  if (beacon && navigator.sendBeacon) { if (navigator.sendBeacon(WORKER + "/events", body)) done(); return; }
  fetch(WORKER + "/events", { method: "POST", body, keepalive: true }).then((r) => { if (r.ok || r.status === 400) done(); }).catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(true); });
setInterval(() => flush(), 60000);
function hello() {
  const body = JSON.stringify({ device: DEVICE, standalone: STANDALONE, src: SRC || null });
  fetch(WORKER + "/web/hello", { method: "POST", body, keepalive: true }).catch(() => {});
}
window.addEventListener("appinstalled", () => {
  fetch(WORKER + "/web/hello", { method: "POST", body: JSON.stringify({ device: DEVICE, installed: true }), keepalive: true }).catch(() => {});
});

// ---------- loading ----------
async function getJSON(url) { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }
async function load() {
  const [shops, know] = await Promise.all([getJSON("shops.json"), getJSON("knowledge.json").catch(() => null)]);
  S.shops = shops.shops || [];
  S.credits = shops.credits || "";
  if (know) {
    S.know = know;
    for (const [id, re] of Object.entries(know.hints || {})) { try { HINTS[id] = new RegExp(re, "i"); } catch (e) { /* skip */ } }
  }
  getJSON("../ratings.json").then((r) => {
    for (const x of r.shops || []) S.ratings.shops[x.k] = x;
    for (const x of r.bowls || []) (S.ratings.bowls[x.k] = S.ratings.bowls[x.k] || []).push(x);
    render();
  }).catch(() => {});
  fetch(WORKER + "/overrides").then((r) => r.json()).then((o) => { S.featured = o.featured || []; S.hide = o.hide || []; render(); }).catch(() => {});
}

// ---------- where you are ----------
function cityOf(a) {
  if (!a) return null;
  const p = a.split(",").map((x) => x.trim()).filter(Boolean);
  if (p.length < 2) return null;
  let st = p[p.length - 1].replace(/^US-/, "").replace(/\s+\d{5}(-\d{4})?$/, "").trim();
  if (!/^[A-Z]{2}$/.test(st)) return null;
  return p[p.length - 2] + ", " + st;
}
function cities() {
  if (S.cities) return S.cities;
  const m = new Map();
  for (const r of S.shops) {
    const c = cityOf(r.a); if (!c) continue;
    const e = m.get(c) || { c, la: 0, lo: 0, n: 0 }; e.la += r.la; e.lo += r.lo; e.n++; m.set(c, e);
  }
  S.cities = [...m.values()].map((e) => ({ c: e.c, la: e.la / e.n, lo: e.lo / e.n, n: e.n })).sort((a, b) => b.n - a.n);
  return S.cities;
}
function nearestCity(p) {
  let best = null, bd = 1e12;
  for (const r of S.shops) { const d = meters(p, r); if (d < bd && cityOf(r.a)) { bd = d; best = r; } }
  return best && bd < 40000 ? cityOf(best.a) : null;
}
function setHere(p, label, save = true) {
  S.here = { la: p.la, lo: p.lo };
  S.label = label || nearestCity(S.here) || "your spot";
  $("whereText").textContent = "Near " + S.label;
  if (save) store.set("here", { la: S.here.la, lo: S.here.lo, label: S.label, t: Date.now() });
  S.shown = 60; render(); if (S.map) fitMap(); else if (S.view === "map") showMap();
}
function locate(quiet) {
  if (!navigator.geolocation) { if (!quiet) pickCity(); return; }
  if (!S.here) $("whereText").textContent = "Finding you…";
  navigator.geolocation.getCurrentPosition(
    (pos) => setHere({ la: pos.coords.latitude, lo: pos.coords.longitude }, null),
    () => { if (!S.here) { $("whereText").textContent = "Pick a city"; if (!quiet) pickCity(); } },
    { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60000 });
}

// ---------- the list ----------
function visible() {
  if (!S.here) return { local: [], national: [] };
  const hide = (S.hide || []);
  const lim = S.radius * 1609.344;
  const today0 = new Date();
  const base = [];
  for (const r of S.shops) {
    const d = meters(S.here, r); if (d > lim && !featuredOf(r)) continue;
    if (hide.length && hide.some((h) => h.k === r.k || (h.la != null && samePlace({ n: h.n || "", la: h.la, lo: h.lo }, r)))) continue;
    r._d = d; r._st = status(r.h, today0); base.push(r);
  }
  const keep = (r) => (!S.onlyShops || r.t !== "serves") && (!S.style || serves(r, S.style)) && (!S.late || openLate(r.h, today0)) && (!S.openNow || (r._st && r._st.open));
  const local = base.filter((r) => r._d <= lim && keep(r)).sort((a, b) => a._d - b._d);
  // Featured shops: matched to a listing, or shown from the Featured entry itself.
  const national = [];
  for (const f of S.featured) {
    let r = S.shops.find((x) => x.k === f.k) || (f.la != null ? S.shops.find((x) => Math.abs(x.la - f.la) < 0.01 && Math.abs(x.lo - f.lo) < 0.01 && samePlace(x, { n: f.n, la: f.la, lo: f.lo })) : null);
    if (!r && f.la != null) r = { k: f.k, n: f.n, la: f.la, lo: f.lo, a: f.a, t: "shop" };
    if (!r) continue;
    r._feat = f; r._d = meters(S.here, r); r._st = status(r.h, today0);
    if (keep(r)) national.push(r);
  }
  return { local, national };
}
function featuredOf(r) { return r._feat || S.featured.find((f) => f.k === r.k) || null; }
const TIER_RANK = { everywhere: 3, citywide: 2, neighborhood: 1 };

function cardHTML(r, opts = {}) {
  const st = statusText(r._st);
  const rt = S.ratings.shops[r.k];
  const tags = [];
  const f = featuredOf(r);
  if (f) tags.push('<span class="tag f">★ Featured</span>');
  if (rt) tags.push(`<span class="tag">🍜 ${rt.avg.toFixed(1)} (${rt.n})</span>`);
  for (const id of (r.st || []).slice(0, 3)) tags.push(`<span class="tag">${esc(styleName(id))}</span>`);
  if (r.wl) tags.push('<span class="tag w">Waitlist</span>');
  if (r.t === "serves") tags.push('<span class="tag">Ramen on the menu</span>');
  if (r.mc) tags.push('<span class="tag mc">May be closed</span>');
  return `<button class="card${f ? " featured" : ""}" data-k="${esc(r.k)}" type="button">
    <div class="t"><span class="name">${esc(r.n)}</span><span class="dist">${fmtMiles(r._d)}</span></div>
    <div class="st ${st.cls}">${esc(st.text)}</div>
    ${r.a ? `<div class="addr">${esc(r.a)}</div>` : ""}
    ${tags.length ? `<div class="tags">${tags.join("")}</div>` : ""}
  </button>`;
}

function renderFilters() {
  $("radiusRow").innerHTML = RADII.map((m) => `<button class="chip rad${m === S.radius ? " on" : ""}" data-r="${m}" type="button">${m} mi</button>`).join("");
  const hasFeat = S.featured.length > 0;
  $("chipRow").innerHTML = [
    `<button class="chip" id="styleChip" type="button">${S.style ? "🍜 " + esc(styleName(S.style)) + " ✕" : "🍜 Any style ▾"}</button>`,
    `<button class="chip${S.openNow ? " on" : ""}" data-f="openNow" type="button">Open now</button>`,
    `<button class="chip${S.late ? " on" : ""}" data-f="late" type="button">🌙 Late night</button>`,
    `<button class="chip${S.onlyShops ? " on" : ""}" data-f="onlyShops" type="button">Ramen shops</button>`,
    hasFeat ? `<button class="chip feat${S.featuredView ? " on" : ""}" data-f="featuredView" type="button">★ Featured</button>` : "",
  ].join("");
  if (S.style) $("styleChip").classList.add("on");
}

function render() {
  renderFilters();
  if (S.view === "know") renderKnow();
  if (!S.here) {
    $("listHead").innerHTML = "";
    $("list").innerHTML = `<div class="msgcard"><h3>Where should we look?</h3><p>Allow location to see ramen near you, or pick a city.</p>
      <button class="btn" id="useLoc" type="button">📍 Use my location</button> <button class="btn alt" id="pickCity" type="button">Pick a city</button></div>`;
    return;
  }
  const { local, national } = visible();
  let list;
  const what = [S.late ? "late-night" : "", S.style ? styleName(S.style) : ""].filter(Boolean).join(" ");
  if (S.featuredView && national.length) {
    const feats = national.slice().sort((a, b) => (TIER_RANK[(b._feat || {}).t] || 0) - (TIER_RANK[(a._feat || {}).t] || 0) || a._d - b._d);
    const ks = new Set(feats.map((r) => r.k));
    list = [...feats, { divider: "More ramen near you" }, ...local.filter((r) => !ks.has(r.k))];
    $("listHead").innerHTML = `${feats.length} Featured shop${feats.length === 1 ? "" : "s"} across the US<small>Nearest first, then everything near you</small>`;
  } else {
    // Up to 3 Featured shops near you, pinned on top (within their plan's reach).
    const pins = national.filter((r) => r._d <= Math.max(...(((r._feat || {}).r) || [10])) * 1609.344).sort((a, b) => a._d - b._d).slice(0, 3);
    const ks = new Set(pins.map((r) => r.k));
    list = [...pins, ...local.filter((r) => !ks.has(r.k))];
    $("listHead").innerHTML = `${local.length} ${what ? esc(what) + " " : ""}ramen spot${local.length === 1 ? "" : "s"} within ${S.radius} mi` +
      `<small>Near ${esc(S.label)} · tap a shop for hours, menu and directions</small>`;
  }
  if (!local.length && !(S.featuredView && national.length)) {
    const filtered = S.style || S.late || S.openNow || S.onlyShops;
    $("list").innerHTML = `<div class="msgcard"><h3>${filtered ? "No " + esc(what || "matching") + " ramen found" : "No ramen found here yet"}</h3>
      <p>${filtered ? "Nothing within " + S.radius + " miles matches, as far as menus and hours show." : "Nothing within " + S.radius + " miles. Try a wider radius."}</p>
      ${filtered ? '<button class="btn" id="clearF" type="button">Clear filters</button>' : (S.radius < 25 ? '<button class="btn" data-r="25" type="button">Search 25 miles</button>' : "")}</div>`;
    return;
  }
  const html = [];
  let n = 0;
  for (const r of list) {
    if (r.divider) { html.push(`<div class="divider">${esc(r.divider)}</div>`); continue; }
    if (n++ >= S.shown) break;
    html.push(cardHTML(r));
    if (n <= 40) track(r, "seen");
  }
  if (list.length > S.shown + 1) html.push(`<button class="btn alt" id="more" type="button">Show more</button>`);
  html.push(`<div class="foot">${esc(S.credits)} <a href="privacy.html">Privacy</a></div>`);
  $("list").innerHTML = html.join("");
  if (S.map) updateMap(list.filter((r) => !r.divider));
}

// ---------- shop sheet ----------
function findShop(k) { return S.shops.find((r) => r.k === k) || visible().national.find((r) => r.k === k); }
function dirUrl(r) {
  return IS_IOS ? `https://maps.apple.com/?daddr=${r.la},${r.lo}&q=${encodeURIComponent(r.n)}`
                : `https://www.google.com/maps/dir/?api=1&destination=${r.la},${r.lo}`;
}
function waitService(u) {
  try {
    const h = new URL(u).hostname.replace(/^www\./, "");
    const m = [["yelp.com", "Yelp"], ["toasttab.com", "Toast"], ["waitwhile.com", "Waitwhile"], ["nextmeapp.com", "NextMe"], ["waitlist.me", "Waitlist Me"],
      ["tablesready.com", "TablesReady"], ["sevenrooms.com", "SevenRooms"], ["opentable.com", "OpenTable"], ["squareup.com", "Square"], ["square.site", "Square"]];
    const f = m.find(([d]) => h === d || h.endsWith("." + d)); return f ? f[1] : null;
  } catch (e) { return null; }
}
function openShop(k, push = true) {
  const r = findShop(k); if (!r) return;
  if (S.here) r._d = meters(S.here, r);
  r._st = status(r.h);
  track(r, "open");
  const st = statusText(r._st);
  const f = featuredOf(r);
  const d = (new Date().getDay() + 6) % 7;
  const rt = S.ratings.shops[r.k];
  const bowls = (S.ratings.bowls[r.k] || []).sort((a, b) => b.n - a.n);
  const link = (href, label, kind) => `<a class="btn alt" href="${esc(href)}" target="_blank" rel="noopener" data-t="${kind}">${label}</a>`;
  const acts = [];
  if (r.m) acts.push(link(r.m, "📜 Menu", "menu"));
  if (r.w) acts.push(link(/^https?:/i.test(r.w) ? r.w : "https://" + r.w, "🌐 Website", "site"));
  if (r.ph) acts.push(`<a class="btn alt" href="tel:${esc(r.ph.replace(/[^\d+]/g, ""))}" data-t="call">📞 Call</a>`);
  acts.push(`<button class="btn alt" id="shareShop" type="button">↗ Share</button>`);
  $("sheet").innerHTML = `<div class="panel">
    <div class="hd"><h2>${esc(r.n)}</h2><button class="close" data-close="sheet" type="button" aria-label="Close">✕</button></div>
    ${f ? '<div style="margin-top:6px"><span class="pill">★ Featured shop</span></div>' : ""}
    <div class="st ${st.cls}" style="margin-top:6px;font-weight:800">${esc(st.text)}${r._d != null ? " · " + fmtMiles(r._d) : ""}</div>
    ${r.a ? `<div class="note" style="margin-top:2px">${esc(r.a)}</div>` : ""}
    ${r.mc ? `<div class="note" style="color:var(--chili);font-weight:700;margin-top:6px">⚠️ ${esc(r.mc)}. Check before you go.</div>` : ""}
    ${r.fo ? `<div class="note" style="color:var(--green);font-weight:700;margin-top:6px">✓ Found open by a visitor on ${esc(r.fo)}</div>` : ""}
    <div class="sec"><a class="btn go" href="${esc(dirUrl(r))}" target="_blank" rel="noopener" data-t="go">🍜 Let's go!</a></div>
    ${r.wl ? `<div class="sec"><a class="btn wait" href="${esc(r.wl)}" target="_blank" rel="noopener" data-t="wait"><span>⏳ Join the waitlist</span>${waitService(r.wl) ? `<small>on ${waitService(r.wl)}</small>` : ""}</a></div>` : ""}
    <div class="acts">${acts.join("")}</div>
    ${r.h ? `<div class="sec box"><h3>Hours</h3><table class="hours">${r.h.map((sp, i) => `<tr class="${i === d ? "today" : ""}"><td>${DAYS[i]}</td><td>${esc(spansText(sp))}</td></tr>`).join("")}</table>
      <div class="note" style="margin-top:6px">From the shop's own website or open map data. Holidays may differ.</div></div>` : ""}
    ${(r.st && r.st.length) ? `<div class="sec box"><h3>On the menu</h3><div class="tags">${r.st.map((id) => `<span class="tag">${esc(styleName(id))}</span>`).join("")}</div>
      <div class="note" style="margin-top:6px">Ramen styles listed on the shop's own website menu.</div></div>` : ""}
    ${rt ? `<div class="sec box"><h3>Knewdle rating</h3><div class="rate"><span class="s">🍜 ${rt.avg.toFixed(1)} of 5</span><span class="note">${rt.n} people who stamped here</span></div></div>` : ""}
    ${bowls.length ? `<div class="sec box"><h3>Verified bowl ratings</h3>${bowls.slice(0, 6).map((b) => `<div class="rate"><span class="s">${esc(styleName(b.s))}</span>🍜 ${b.avg.toFixed(1)}<span class="note">${b.n} verified</span></div>`).join("")}
      <div class="note">From people who stamped here and logged that bowl.</div></div>` : ""}
    <div class="sec box"><h3>Stamp it in your Ramen Passport</h3><div class="note">Stamps, badges, bowl ratings and the ramen weather alert are in the free Android app.</div>
      ${IS_IOS ? "" : `<div style="margin-top:8px"><a class="btn" href="${PLAY}&referrer=${encodeURIComponent("utm_source=web&utm_medium=shop&utm_campaign=passport")}" target="_blank" rel="noopener">Get it on Google Play</a></div>`}</div>
  </div>`;
  $("sheet").hidden = false;
  $("sheet").querySelectorAll("[data-t]").forEach((a) => a.addEventListener("click", () => track(r, a.dataset.t)));
  $("shareShop").addEventListener("click", () => shareShop(r));
  if (push) history.pushState({ shop: r.k }, "", "?shop=" + encodeURIComponent(r.k));
}
async function shareShop(r) {
  track(r, "share");
  // The same link the Android app shares: opens the app on Android (or Google Play), this web app anywhere else.
  const q = new URLSearchParams({ n: r.n.slice(0, 80), la: r.la.toFixed(5), lo: r.lo.toFixed(5) });
  if (r.a) q.set("a", r.a.slice(0, 120));
  const host = (r.w || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) q.set("w", host);
  const url = new URL("../s/?" + q.toString().replace(/\+/g, "%20"), location.href).href;
  const text = `${r.n}: ramen found with Knewdle NOW 🍜`;
  try {
    if (navigator.share) { await navigator.share({ title: r.n, text, url }); return; }
    await navigator.clipboard.writeText(text + " " + url); toast("Link copied");
  } catch (e) { /* cancelled */ }
}
function closeSheet(id) {
  $(id).hidden = true;
  if (id === "sheet" && history.state && history.state.shop) history.back();
}
window.addEventListener("popstate", () => { $("sheet").hidden = true; const k = new URLSearchParams(location.search).get("shop"); if (k) openShop(k, false); });
function toast(t) { const el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(el._t); el._t = setTimeout(() => { el.hidden = true; }, 2400); }

// ---------- pickers ----------
function pickCity() {
  const top = cities().slice(0, 12);
  $("picker").innerHTML = `<div class="panel"><div class="hd"><h2>Where to?</h2><button class="close" data-close="picker" type="button" aria-label="Close">✕</button></div>
    <button class="btn" id="pickLoc" type="button" style="margin-top:10px">📍 Use my location</button>
    <input class="search" id="cityQ" type="search" placeholder="Search a city (e.g. Charlotte)" autocomplete="off">
    <div class="list-pick" id="cityList">${top.map(cityBtn).join("")}</div></div>`;
  $("picker").hidden = false;
  $("cityQ").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    const res = (q ? cities().filter((c) => c.c.toLowerCase().includes(q)) : top).slice(0, 25);
    $("cityList").innerHTML = res.length ? res.map(cityBtn).join("") : '<div class="note">No ramen city by that name yet.</div>';
  });
}
const cityBtn = (c) => `<button type="button" data-city="${esc(c.c)}">${esc(c.c)} <small>· ${c.n} ramen spot${c.n === 1 ? "" : "s"}</small></button>`;
function pickStyle() {
  if (!S.know) return;
  const base = S.here ? S.shops.filter((r) => meters(S.here, r) <= S.radius * 1609.344) : [];
  const opts = S.know.styles.filter((c) => c.id).map((c) => ({ c, n: base.filter((r) => serves(r, c.id)).length })).sort((a, b) => b.n - a.n);
  $("picker").innerHTML = `<div class="panel"><div class="hd"><h2>Pick a style</h2><button class="close" data-close="picker" type="button" aria-label="Close">✕</button></div>
    <div class="list-pick">${opts.map(({ c, n }) => `<button type="button" data-style="${c.id}">${esc(c.name)} <small>${esc(c.jp)}${n ? " · " + n + " nearby" : ""}</small></button>`).join("")}</div>
    <p class="note">From shops' own website menus and names. Learn about each one in kNOWledge.</p></div>`;
  $("picker").hidden = false;
}

// ---------- map (MapLibre with free OpenFreeMap tiles) ----------
// The map library loads only when the Map tab is first opened (a second CDN if the first is blocked).
let mapLib = null;
function loadMapLib() {
  if (window.maplibregl) return Promise.resolve();
  if (mapLib) return mapLib;
  const tryOne = (src) => new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  mapLib = tryOne("https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js")
    .catch(() => tryOne("https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js"))
    .catch((e) => { mapLib = null; throw e; });
  return mapLib;
}
function mapMsg(html) { const m = $("mapMsg"); if (!html) { m.hidden = true; return; } m.innerHTML = html; m.hidden = false; }
function showMap() {
  if (!S.here) mapMsg('Pick a city or allow location to see ramen on the map. <div style="margin-top:8px"><button class="btn" id="useLoc" type="button">📍 Use my location</button> <button class="btn alt" id="pickCity" type="button">Pick a city</button></div>');
  if (S.map) { S.map.resize(); return; }
  if (!S.here) return;
  mapMsg("Loading the map…");
  loadMapLib().then(() => { mapMsg(""); initMap(); })
    .catch(() => mapMsg('The map couldn\'t load on this connection. <button class="btn alt" id="retryMap" type="button">Try again</button>'));
}
function initMap() {
  if (S.map || !window.maplibregl) return;
  S.map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/liberty",
    center: S.here ? [S.here.lo, S.here.la] : [-96, 38], zoom: S.here ? 11 : 3.5, attributionControl: { compact: true } });
  S.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  S.map.on("error", (e) => { if (!S.mapLoaded) mapMsg("The map had trouble loading: " + esc((e && e.error && e.error.message) || "unknown error") + '. <button class="btn alt" id="retryMap" type="button">Try again</button>'); });
  S.map.on("load", () => {
    S.mapLoaded = true; mapMsg("");
    S.map.addSource("shops", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    S.map.addLayer({ id: "shops", type: "circle", source: "shops", paint: {
      "circle-radius": ["case", ["get", "f"], 11, 8], "circle-stroke-width": 2.5, "circle-stroke-color": "#2B2118",
      "circle-color": ["match", ["get", "s"], "open", "#3DAA5C", "soon", "#FFB627", "closed", "#E63946", "#FFFBF1"] } });
    S.map.addSource("me", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    S.map.addLayer({ id: "me", type: "circle", source: "me", paint: { "circle-radius": 8, "circle-color": "#2F80ED", "circle-stroke-width": 3, "circle-stroke-color": "#fff" } });
    S.map.on("click", "shops", (e) => { const k = e.features[0].properties.k; openShop(k); });
    S.map.on("mouseenter", "shops", () => { S.map.getCanvas().style.cursor = "pointer"; });
    S.map.on("mouseleave", "shops", () => { S.map.getCanvas().style.cursor = ""; });
    render(); fitMap();
  });
}
function updateMap(list) {
  if (!S.map || !S.map.getSource("shops")) return;
  S.map.getSource("shops").setData({ type: "FeatureCollection", features: list.slice(0, 1500).map((r) => ({ type: "Feature",
    geometry: { type: "Point", coordinates: [r.lo, r.la] }, properties: { k: r.k, f: !!featuredOf(r), s: statusText(r._st).cls } })) });
  if (S.here) S.map.getSource("me").setData({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [S.here.lo, S.here.la] }, properties: {} }] });
}
function fitMap() {
  if (!S.map || !S.here) return;
  const dLa = S.radius / 69, dLo = S.radius / (69 * Math.cos(S.here.la * Math.PI / 180));
  S.map.fitBounds([[S.here.lo - dLo, S.here.la - dLa], [S.here.lo + dLo, S.here.la + dLa]], { padding: 30, duration: 0 });
}

// ---------- kNOWledge ----------
let kTab = "styles";
function renderKnow() {
  const K = S.know; const el = $("view-know");
  if (!K) { el.innerHTML = '<div class="know"><p>Loading…</p></div>'; return; }
  const near = S.here ? S.shops.filter((r) => meters(S.here, r) <= S.radius * 1609.344) : [];
  const tabs = `<div class="ktabs">${[["styles", "Ramen styles"], ["noodles", "Noodles"], ["words", "Shop words"]].map(([id, t]) =>
    `<button class="chip${kTab === id ? " on" : ""}" data-kt="${id}" type="button">${t}</button>`).join("")}</div>`;
  let body = "";
  if (kTab === "words") {
    body = K.words.map(([w, m]) => `<div class="kcard"><div class="kh"><b>${esc(w)}</b></div><div style="margin-top:4px">${esc(m)}</div></div>`).join("");
  } else {
    body = K[kTab].map((c, i) => {
      let tryHtml = "";
      if (c.id && S.here) {
        const shops = near.filter((r) => serves(r, c.id)).map((r) => (r._d = meters(S.here, r), r._st = status(r.h), r)).sort((a, b) => a._d - b._d);
        tryHtml = `<div class="try"><b>Try it near you</b>${shops.length ? shops.slice(0, 3).map((r) => `<button type="button" data-k="${esc(r.k)}"><span>${esc(r.n)}</span><span class="${statusText(r._st).cls}">${fmtMiles(r._d)}</span></button>`).join("") +
          (shops.length > 3 ? `<button type="button" data-seeall="${c.id}"><span>See all ${shops.length} nearby →</span></button>` : "")
          : `<div class="note">No shop within ${S.radius} miles lists ${esc(c.name)} on its menu yet.</div>`}</div>`;
      }
      return `<div class="kcard"><div class="kh" data-open="${i}"><b>${esc(c.name)}</b><span class="jp">${esc(c.jp)}</span></div>
        <div class="from">${esc(c.frm)}</div><div style="margin-top:4px">${esc(c.blurb)}</div>
        <div class="kbody" id="kb-${kTab}-${i}" hidden><dl>${c.sections.map(([h, t]) => `<dt>${esc(h)}</dt><dd>${esc(t)}</dd>`).join("")}</dl>
        ${c.tip ? `<div class="tip">💡 ${esc(c.tip)}</div>` : ""}</div>${tryHtml}</div>`;
    }).join("");
  }
  el.innerHTML = `<div class="know"><h2>kNOWledge</h2><div class="note">Know before you go: ramen styles, noodles and the words you'll hear at the counter. Tap a card to learn more.</div>${tabs}${body}</div>`;
}

// ---------- get the app / home screen ----------
function getAppBanner() {
  if (store.get("bannerOff", 0) > Date.now()) return;
  const el = $("getApp");
  if (IS_ANDROID) {
    el.innerHTML = `<span class="msg">Get the full app: Passport, stamps, widget</span><a href="${PLAY}&referrer=${encodeURIComponent("utm_source=web&utm_medium=banner&utm_campaign=" + (SRC || "web"))}" target="_blank" rel="noopener">Google Play</a><button class="x" type="button" aria-label="Dismiss">✕</button>`;
  } else if (IS_IOS && !STANDALONE) {
    el.innerHTML = `<span class="msg">Save it like an app: tap Share <b>⬆︎</b> then “Add to Home Screen”</span><button class="x" type="button" aria-label="Dismiss">✕</button>`;
  } else return;
  el.hidden = false;
  el.querySelector(".x").addEventListener("click", () => { el.hidden = true; store.set("bannerOff", Date.now() + 14 * 86400000); });
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const t = e.target.closest("button, a"); if (!t) return;
  if (t.dataset.close) { closeSheet(t.dataset.close); return; }
  if (t.classList.contains("sheet")) return;
  if (t.dataset.r) { S.radius = Number(t.dataset.r); store.set("radius", S.radius); S.shown = 60; render(); fitMap(); return; }
  if (t.dataset.f) { S[t.dataset.f] = !S[t.dataset.f]; S.shown = 60; render(); return; }
  if (t.id === "styleChip") { if (S.style) { S.style = null; render(); } else pickStyle(); return; }
  if (t.dataset.style) { S.style = t.dataset.style; $("picker").hidden = true; S.shown = 60; render(); return; }
  if (t.dataset.city) { const c = cities().find((x) => x.c === t.dataset.city); $("picker").hidden = true; if (c) setHere(c, c.c); return; }
  if (t.id === "pickLoc" || t.id === "useLoc") { $("picker").hidden = true; locate(false); return; }
  if (t.id === "retryMap") { if (S.map) { S.map.remove(); S.map = null; S.mapLoaded = false; } showMap(); return; }
  if (t.classList.contains("shoplink")) { shopTap(t.dataset.item, t.href); return; }
  if (t.id === "pickCity" || t.id === "where") { pickCity(); return; }
  if (t.id === "more") { S.shown += 60; render(); return; }
  if (t.id === "clearF") { S.style = null; S.late = false; S.openNow = false; S.onlyShops = false; render(); return; }
  if (t.dataset.kt) { kTab = t.dataset.kt; renderKnow(); return; }
  if (t.dataset.seeall) { S.style = t.dataset.seeall; setView("list"); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.k && !t.closest("#sheet")) { openShop(t.dataset.k); return; }
  if (t.closest(".tabs") && t.dataset.v) { setView(t.dataset.v); return; }
});
document.addEventListener("click", (e) => {
  const o = e.target.closest("[data-open]"); if (!o) return;
  const b = document.getElementById(`kb-${kTab}-${o.dataset.open}`); if (b) b.hidden = !b.hidden;
});
["sheet", "picker"].forEach((id) => $(id).addEventListener("click", (e) => { if (e.target.id === id) closeSheet(id); }));
function setView(v) {
  S.view = v;
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  for (const x of ["list", "map", "instant", "know"]) $("view-" + x).hidden = x !== v;
  window.scrollTo(0, 0);
  document.body.classList.toggle("onmap", v === "map");
  setHeadH();
  if (v === "map") { renderMapChips(); showMap(); }
  if (v === "know") renderKnow();
}
function renderMapChips() {
  $("mapChips").innerHTML = `<button class="chip${S.openNow ? " on" : ""}" data-f="openNow" type="button">Open now</button>
    <button class="chip${S.late ? " on" : ""}" data-f="late" type="button">🌙 Late night</button>
    ${S.style ? `<button class="chip on" id="styleChip" type="button">${esc(styleName(S.style))} ✕</button>` : `<button class="chip" id="styleChip" type="button">🍜 Any style ▾</button>`}`;
}
const _render = render;
render = function () { _render(); if (S.view === "map") renderMapChips(); };

// The Instant tab's immi links: counted like the app's (Pulse shows each tap), never slowing the tap down.
function shopTap(item, link) {
  try {
    const src = IS_IOS ? "iphone" : IS_ANDROID ? "android" : "computer";   // web version, by phone type
    const body = JSON.stringify({ device: DEVICE, item: String(item || "").slice(0, 60), link, src });
    if (navigator.sendBeacon) navigator.sendBeacon(WORKER + "/shopclick", body);
    else fetch(WORKER + "/shopclick", { method: "POST", body, keepalive: true });
  } catch (e) { /* the link still opens */ }
}
function setHeadH() { document.documentElement.style.setProperty("--headh", document.querySelector(".top").offsetHeight + "px"); }
window.addEventListener("resize", setHeadH);

// ---------- start ----------
(async () => {
  setHeadH();
  hello();
  getAppBanner();
  try { await load(); } catch (e) {
    $("list").innerHTML = '<div class="msgcard"><h3>Couldn\'t load ramen</h3><p>Check your connection and try again.</p><button class="btn" onclick="location.reload()" type="button">Try again</button></div>';
    return;
  }
  let want = params.get("shop");
  const saved = store.get("here", null);
  // A shared spot (../s/ link): name + coordinates. Match it to our list, or show it as shared.
  const sn = (params.get("n") || "").trim().slice(0, 80), sla = parseFloat(params.get("la")), slo = parseFloat(params.get("lo"));
  if (!want && sn && isFinite(sla) && isFinite(slo) && Math.abs(sla) <= 90 && Math.abs(slo) <= 180) {
    const pt = { n: sn, la: sla, lo: slo };
    const w = (params.get("w") || "").trim().toLowerCase();
    const hostOf = (u) => (u || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
    // Same place, or the same name or website within 1 km (map pins for one shop can sit a block apart).
    const near = (x) => samePlace(x, pt) || (meters(x, pt) < 1000 && (x.n.toLowerCase().trim() === sn.toLowerCase() || (w && hostOf(x.w) === w.replace(/^www\./, ""))));
    let r = S.shops.filter(near).sort((a, b) => meters(a, pt) - meters(b, pt))[0];
    if (!r) {
      r = { k: `shared@${sla.toFixed(4)},${slo.toFixed(4)}`, n: sn, la: sla, lo: slo, a: (params.get("a") || "").trim().slice(0, 120) || undefined,
            w: /^[a-z0-9.-]+\.[a-z]{2,}$/.test(w) ? "https://" + w : undefined, t: "shop" };
      S.shops.push(r);
    }
    want = r.k;
  }
  if (want) {
    const r = S.shops.find((x) => x.k === want) || S.shops.find((x) => x.k.startsWith(want + "@")) || S.shops.find((x) => (x.w || "").toLowerCase().includes(want.toLowerCase()));
    if (r) { if (!saved) setHere({ la: r.la, lo: r.lo }, cityOf(r.a), false); openShop(r.k, false); }
  }
  if (saved && saved.la != null) setHere(saved, saved.label, false);
  else if (!S.here) render();
  locate(true);
  // Deep links (ad sitelinks, shares): ?tab=map|instant|know, ?late=1, ?open=1
  if (params.get("late") === "1") { S.late = true; render(); }
  if (params.get("open") === "1") { S.openNow = true; render(); }
  const tab = params.get("tab");
  if (!want && ["map", "instant", "know"].includes(tab)) setView(tab);
})();
})();
