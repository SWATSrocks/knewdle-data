"""Builds docs/now/shops.json: every US ramen spot the app knows, merged into one compact list for the web
version of Knewdle NOW (docs/now/), so a phone browser downloads one file instead of merging six.

Sources, as the app uses them: menu_ramen.json (ramen on the shop's own menu, plus "more" finds), the
OpenStreetMap list, closed.json (closed shops left out, "may be closed" warnings kept), hours.json (from shops'
own websites) or OpenStreetMap opening_hours, and styles.json (styles and waitlist links).

    python -m menucheck.webdata
"""
from __future__ import annotations

import json
import math
import re
from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
OUT = DOCS / "now" / "shops.json"
DAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"]
FILLER = {"ramen", "restaurant", "noodle", "noodles", "house", "bar", "kitchen", "the", "and", "japanese", "shop"}


def load(name):
    try:
        return json.loads((DOCS / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def host_of(w: str | None) -> str | None:
    if not w or not w.strip():
        return None
    u = w.strip() if w.strip().lower().startswith("http") else "https://" + w.strip()
    try:
        h = (urlparse(u).hostname or "").lower()
    except ValueError:
        return None
    return h.removeprefix("www.") or None


def page_key(w: str | None) -> str | None:
    h = host_of(w)
    if not h:
        return None
    u = w.strip() if w.strip().lower().startswith("http") else "https://" + w.strip()
    path = (urlparse(u).path or "").rstrip("/").lower()
    if not path or re.search(r"\.(pdf|jpe?g|png)$", path):
        return None
    return h + path


def f2(x: float) -> str:
    """Two decimals the way the Android app's String.format does it (half up on the shortest decimal)."""
    return str(Decimal(repr(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def shop_key(name: str, website: str | None, lat: float, lon: float) -> str:
    """Same as the app's Ratings.keyOf: the ID for ratings, shop stats and closed reports."""
    ident = host_of(website) or re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:60] or "n"
    return ident[:80] + "@" + f2(lat) + "," + f2(lon)


def meters(a, b) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def words(n: str) -> set[str]:
    return {w for w in re.split(r"[^\w]+", n) if len(w) >= 3 and w not in FILLER}


def same_place(a: dict, b: dict) -> bool:
    """The app's RamenMerge.isSamePlace."""
    d = meters((a["la"], a["lo"]), (b["la"], b["lo"]))
    if d > 150:
        return False
    na, nb = a["n"].lower().strip(), b["n"].lower().strip()
    if na == nb:
        return True
    if d < 20 and (na in nb or nb in na):
        return True
    wa, wb = words(na), words(nb)
    return bool(wa and wb and wa & wb and d < 120)


# ---------- OpenStreetMap opening_hours (the common forms; anything else is left out) ----------
DAY_RANGE = re.compile(r"^(mo|tu|we|th|fr|sa|su)(?:-(mo|tu|we|th|fr|sa|su))?$")
TIME = re.compile(r"^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\+?$")


def osm_week(s: str | None):
    if not s:
        return None
    s = s.strip()
    if s == "24/7":
        return [[[0, 1440]] for _ in range(7)]
    week: list[list | None] = [None] * 7
    for rule in s.split(";"):
        rule = rule.strip().lower()
        if not rule or rule.startswith("ph"):
            continue
        parts = rule.split(None, 1)
        if len(parts) == 1:   # "11:00-21:00" alone: every day
            days_part, times = "mo-su", parts[0]
        else:
            days_part, times = parts
        days: list[int] = []
        for d in days_part.split(","):
            m = DAY_RANGE.match(d.strip())
            if not m:
                return None
            a = DAYS.index(m.group(1))
            b = DAYS.index(m.group(2)) if m.group(2) else a
            days += [(a + i) % 7 for i in range(((b - a) % 7) + 1)]
        times = times.strip()
        if times in ("off", "closed"):
            for d in days:
                week[d] = []
            continue
        spans = []
        for t in times.replace(" ", "").split(","):
            m = TIME.match(t)
            if not m:
                return None
            o = int(m.group(1)) * 60 + int(m.group(2))
            c = int(m.group(3)) * 60 + int(m.group(4))
            if c <= o:
                c += 1440   # past midnight
            spans.append([o, c])
        for d in days:
            week[d] = spans
    if all(d is None for d in week):
        return None
    return [d or [] for d in week]


def main() -> None:
    menu, osm, closed = load("menu_ramen.json"), load("osm_ramen.json"), load("closed.json")
    # (docs/now/overture_ramen.json comes from menucheck/overture_web.py, weekly.)
    hours, styles = load("hours.json"), load("styles.json")
    out: list[dict] = []

    for p in menu.get("places", []):
        if p.get("n") and p.get("k") in ("shop", "serves"):
            out.append({"n": p["n"], "la": p["la"], "lo": p["lo"], "a": p.get("a"), "w": p.get("w"), "m": p.get("m"),
                        "k": p["k"], "st": p.get("st") or []})
    for p in menu.get("more", []):
        if p.get("n") and p.get("f"):
            out.append({"n": p["n"], "la": p["la"], "lo": p["lo"], "a": p.get("a"), "w": p.get("w"), "k": "find", "f": p["f"]})

    # Grid of what we have, so OpenStreetMap shops merge into a matching listing instead of doubling up.
    grid: dict[tuple, list[dict]] = defaultdict(list)
    for r in out:
        grid[(round(r["la"], 2), round(r["lo"], 2))].append(r)

    def near(r):
        ga, go = round(r["la"], 2), round(r["lo"], 2)
        for da in (-0.01, 0, 0.01):
            for do in (-0.01, 0, 0.01):
                yield from grid.get((round(ga + da, 2), round(go + do, 2)), [])

    def merge_in(r):
        twin = next((x for x in near(r) if same_place(x, r)), None)
        if twin:
            for f in ("a", "w"):
                twin[f] = twin.get(f) or r.get(f)
            twin["oh"], twin["ph"] = twin.get("oh") or r.get("oh"), twin.get("ph") or r.get("ph")
            return
        out.append(r)
        grid[(round(r["la"], 2), round(r["lo"], 2))].append(r)

    for e in osm.get("elements", []):
        t = e.get("tags", {})
        name = t.get("name") or t.get("name:en")
        la, lo = e.get("lat"), e.get("lon")
        if not name or la is None or lo is None:
            continue
        addr = ", ".join(x for x in [" ".join(x for x in [t.get("addr:housenumber"), t.get("addr:street")] if x),
                                     t.get("addr:city"), t.get("addr:state")] if x) or None
        merge_in({"n": name, "la": la, "lo": lo, "a": addr, "w": t.get("website") or t.get("contact:website"), "k": "osm",
                  "oh": t.get("opening_hours"), "ph": t.get("phone") or t.get("contact:phone")})

    # Overture's ramen places (what the app reads live on the phone), last so curated listings win.
    for p in load("now/overture_ramen.json").get("places", []):
        if p.get("n") and p.get("la") is not None:
            merge_in({"n": p["n"], "la": p["la"], "lo": p["lo"], "a": p.get("a"), "w": p.get("w"), "k": "ov", "ph": p.get("ph")})

    # Closed shops out; "may be closed" warnings and "found open" dates kept.
    gone = closed.get("shops", [])
    gone_keys = {g["k"] for g in gone if g.get("k")}
    gone_hosts = {g["h"] for g in gone if g.get("h")}
    gone_spots = defaultdict(list)
    for g in gone:
        if g.get("n") and g.get("la") is not None:
            gone_spots[(round(g["la"], 1), round(g["lo"], 1))].append(g)
    maybe = {m["k"]: m.get("t") for m in closed.get("maybe", []) if m.get("k")}
    seen_open = {o["k"]: o.get("last") for o in closed.get("open", []) if o.get("k")}
    shops_h, pages_h = hours.get("shops", {}), hours.get("pages", {})
    st_sites, waits = styles.get("sites", {}), styles.get("wait", {})

    final = []
    for r in out:
        key = shop_key(r["n"], r.get("w"), r["la"], r["lo"])
        host, pk = host_of(r.get("w")), page_key(r.get("w"))
        if key in gone_keys or (host and host in gone_hosts):
            continue
        if any(same_place({"n": g["n"], "la": g["la"], "lo": g["lo"]}, r) for g in gone_spots.get((round(r["la"], 1), round(r["lo"], 1)), [])):
            continue
        week = (pages_h.get(pk) if pk else None) or (shops_h.get(host) if host else None) or osm_week(r.get("oh"))
        st = sorted(set(r.get("st") or []) | set((st_sites.get(pk) if pk else None) or (st_sites.get(host) if host else None) or []))
        rec = {"k": key, "n": r["n"], "la": round(r["la"], 5), "lo": round(r["lo"], 5), "t": r["k"]}
        for f, v in (("a", r.get("a")), ("w", r.get("w")), ("m", r.get("m")), ("f", r.get("f")), ("ph", r.get("ph")),
                     ("h", week), ("st", st or None), ("wl", (waits.get(pk) if pk else None) or (waits.get(host) if host else None)),
                     ("mc", maybe.get(key) if key not in seen_open else None), ("fo", seen_open.get(key))):
            if v:
                rec[f] = v
        final.append(rec)

    final.sort(key=lambda r: (r["la"], r["lo"]))
    doc = {"v": 1, "generated": menu.get("generated") or "", "count": len(final),
           "credits": "Places from Overture Maps Foundation (CDLA-Permissive-2.0), Foursquare OS Places (Apache-2.0) "
                      "and OpenStreetMap contributors (ODbL 1.0); hours and styles from shops' own websites.",
           "shops": final}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
        OUT.write_text(text, encoding="utf-8")
    print(f"web list: {len(final)} shops ({sum('h' in r for r in final)} with hours, {sum('st' in r for r in final)} with styles)")


if __name__ == "__main__":
    main()
