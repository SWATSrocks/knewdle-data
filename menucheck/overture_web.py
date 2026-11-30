"""US ramen places from Overture Maps for the web version (docs/now/overture_ramen.json).

The Android app reads these live from Overture's map tiles on the phone: places whose own category is ramen, or
whose name is a ramen word, with confidence 0.35+. A phone browser can't do that cheaply, so this weekly job pulls
the same set once and menucheck/webdata.py merges it into docs/now/shops.json.

    python -m menucheck.overture_web
"""
from __future__ import annotations

import json
from pathlib import Path

from .candidates import PLACES, RAMEN_NAME, _category_expr, _columns, _connect, latest_release

OUT = Path(__file__).resolve().parent.parent / "docs" / "now" / "overture_ramen.json"


def main() -> None:
    release = latest_release()
    path = PLACES.format(release=release)
    con = _connect()
    cols = _columns(con, path)
    # Like the app: the place's own (primary) category only, not alternates, so a sushi bar with "ramen" as an
    # alternate category doesn't count; names are checked below.
    prim = "lower(coalesce(" + ("taxonomy.\"primary\"" if "taxonomy" in cols else "categories.\"primary\"") + ", ''))"
    closed = "AND coalesce(operating_status, 'open') NOT LIKE '%closed%'" if "operating_status" in cols else ""
    sql = f"""
        SELECT id, names."primary" AS name, {prim} AS cat, websites[1] AS website, phones[1] AS phone,
               (bbox.xmin + bbox.xmax) / 2 AS lon, (bbox.ymin + bbox.ymax) / 2 AS lat,
               addresses[1].freeform AS street, addresses[1].locality AS city, addresses[1].region AS region,
               addresses[1].country AS country, confidence
        FROM read_parquet('{path}', hive_partitioning=1)
        WHERE bbox.xmin BETWEEN -180 AND -60 AND bbox.ymin BETWEEN 15 AND 72
          AND coalesce(confidence, 1) >= 0.35 {closed}
          AND (regexp_matches({prim}, 'ramen')
               OR regexp_matches(lower(names."primary"), 'ramen|ramyun|ラーメン|らーめん|拉麺|拉麵|tonkotsu|ichiran|ippudo|menya|men-ya|jinya|kizuki|santouka|hinodeya|totto'))
    """
    rows = con.execute(sql).fetchall()
    names = [d[0] for d in con.description]
    out = []
    for row in rows:
        r = dict(zip(names, row))
        if r["country"] != "US" or not r["name"]:
            continue
        if "ramen" not in (r["cat"] or "") and not RAMEN_NAME.search(r["name"]):
            continue
        region = (r["region"] or "").removeprefix("US-")
        out.append({"id": r["id"], "n": r["name"], "la": round(float(r["lat"]), 6), "lo": round(float(r["lon"]), 6),
                    "a": ", ".join(x for x in (r["street"], r["city"], region) if x) or None,
                    "w": r["website"], "ph": r["phone"]})
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"v": 1, "release": release, "count": len(out),
                               "credits": "Places from Overture Maps Foundation (CDLA-Permissive-2.0)", "places": out},
                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Overture {release}: {len(out)} US ramen places")


if __name__ == "__main__":
    main()
