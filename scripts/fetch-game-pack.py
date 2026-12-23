#!/usr/bin/env python3
"""Fetches the OpenStreetMap data behind public/game-pack-harrogate.json.

Run it to bring the bundled map data up to date:

    python3 scripts/fetch-game-pack.py [folder for raw responses]

Raw responses are kept in that folder, so a run that was cut short carries on
where it stopped. Use an empty folder for fresh data.
"""

import hashlib
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "node_modules/.game-pack")
OUTPUT = ROOT / "public/game-pack-harrogate.json"
# Set OVERPASS_HOSTS to a comma separated list to use other servers
HOSTS = os.environ.get(
    "OVERPASS_HOSTS",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter,"
    "https://overpass-api.de/api/interpreter,"
    "https://overpass.private.coffee/api/interpreter",
).split(",")

# These match the searches that the app makes
TIGHT_MILES, NEAR_MILES, FAR_MILES = 1, 32, 95
FIRST_TAG = {
    "aquarium": "tourism",
    "hospital": "amenity",
    "peak": "natural",
    "museum": "tourism",
    "theme_park": "tourism",
    "zoo": "tourism",
    "cinema": "amenity",
    "library": "amenity",
    "golf_course": "leisure",
    "consulate": "diplomatic",
    "park": "leisure",
}
MOUNTAIN_METRES = 600
# What the map lists isn't always what people would call one, and in the end the
# players need to know which place a question is about
ONLY = {
    "zoo": "Yorkshire Wildlife Park",
    "aquarium": "The Deep",
    "theme_park": "Lightwater Valley",
}
NOT_ONE = {
    "Vida Grange",  # A care home, not a hospital
    "Conyngham Hall Leisure Park pitch and putt course",
}
# Every place in the area has one of the other kinds far closer than this
PLACE_MILES = 8
# It's mapped in pieces, under several names
STRAY = {"Trinity Stray", "The Stray West Park", "The Stray (West Park Stray)"}
RARE = {"aquarium", "zoo", "theme_park", "consulate"}
# Every hiding zone option except bus stops, which come from NaPTAN
STATIONS = [
    ("railway", "station"),
    ("railway", "halt"),
    ("railway", "stop"),
    ("railway", "tram_stop"),
    ("railway", "funicular"),
    ("amenity", "ferry_terminal"),
    ("platform", "ferry"),
    ("aerialway", "station"),
]
# How far a simplified border may stray, in degrees of latitude: about 55 m for
# countries, whose land border is hundreds of miles away, and 11 m for the others.
# In full detail the app takes too long to measure from them.
TOLERANCES = {"2": 0.0005, "5": 0.0001, "8": 0.0001}
KEEP_TAGS = {
    "name", "name:en", "network", "iata", "population", "admin_level", "type",
    "boundary", "subway", "light_rail", "public_transport", "platform",
    "railway", "aeroway", "place", "highspeed", "brand:wikidata", "route",
    *FIRST_TAG.values(), "aerialway",
}


def pad(bbox, miles):
    south, west, north, east = bbox
    d_lat = miles / 69
    d_lng = d_lat / math.cos(math.radians(north + d_lat))
    return [round(x, 5) for x in (south - d_lat, west - d_lng, north + d_lat, east + d_lng)]


def fetch(name, query):
    path = RAW / f"{name}.json"
    if path.exists():
        return json.loads(path.read_text())["elements"]
    body = urllib.parse.urlencode({"data": "[out:json][timeout:90];" + query}).encode()
    for attempt in range(30):
        host = HOSTS[attempt % len(HOSTS)]
        request = urllib.request.Request(host, body, {"User-Agent": "game-pack-builder/1.0"})
        started = time.time()
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                data = json.loads(response.read())
            if data.get("remark", "").startswith("runtime error"):
                raise ValueError(data["remark"])
            path.write_text(json.dumps(data))
            print(f"{name}: {len(data['elements'])} in {time.time() - started:.0f}s", flush=True)
            time.sleep(2)
            return data["elements"]
        except (OSError, ValueError) as error:
            print(f"{name}: {host.split('/')[2]} failed: {error}", flush=True)
            time.sleep(min(5 * (attempt + 1), 20))
    sys.exit(f"Could not fetch {name}. Run this again to carry on.")


def height(ele):
    """Metres, or 0 if the map doesn't say"""
    try:
        return float(ele.replace("m", "").strip())
    except ValueError:
        return 0


def inside(element, bounds):
    at = element.get("center", element)
    south, west, north, east = bounds
    return south <= at["lat"] <= north and west <= at["lon"] <= east


def point(p):
    return p and {"lat": round(p["lat"], 5), "lon": round(p["lon"], 5)}


def simplify(line, tolerance):
    """Douglas-Peucker. Ends stay put, so that neighbouring lines still join."""
    keep, todo = {0, len(line) - 1}, [(0, len(line) - 1)]
    squash = math.cos(math.radians(line[0]["lat"]))
    xy = [(p["lon"] * squash, p["lat"]) for p in line]
    while todo:
        first, last = todo.pop()
        (ax, ay), (bx, by) = xy[first], xy[last]
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        worst, index = tolerance, None
        for i in range(first + 1, last):
            x, y = xy[i]
            t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / length)) if length else 0
            distance = math.hypot(x - ax - t * dx, y - ay - t * dy)
            if distance > worst:
                worst, index = distance, i
        if index:
            keep.add(index)
            todo += [(first, index), (index, last)]
    return [line[i] for i in sorted(keep)]


def line(points, level):
    points = [point(p) for p in points if p]
    tolerance = TOLERANCES.get(level)
    return simplify(points, tolerance) if tolerance and len(points) > 2 else points


def slim(element):
    """Drops everything that the app doesn't read"""
    level = element.get("tags", {}).get("admin_level")
    out = {"type": element["type"], "id": element["id"]}
    if "lat" in element:
        out.update(point(element))
    if "center" in element:
        out["center"] = point(element["center"])
    if "nodes" in element:
        out["nodes"] = element["nodes"]
    if "geometry" in element:
        out["geometry"] = [point(p) for p in element["geometry"]]
    if "members" in element:
        out["members"] = [
            {
                "type": m["type"],
                "ref": m["ref"],
                "role": m["role"],
                **({"geometry": line(m["geometry"], level)} if "geometry" in m else {}),
            }
            for m in element["members"]
            if m["type"] == ("way" if "admin_level" in element.get("tags", {}) else "node")
        ]
    tags = {k: v for k, v in element.get("tags", {}).items() if k in KEEP_TAGS}
    if tags:
        out["tags"] = tags
    return out


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    wards = json.loads((ROOT / "public/wards-harrogate.geojson").read_text())
    points = [p for f in wards["features"] for ring in f["geometry"]["coordinates"] for p in ring]
    lngs, lats = zip(*points)
    area = [min(lats), min(lngs), max(lats), max(lngs)]
    tight, near, far = (pad(area, m) for m in (TIGHT_MILES, NEAR_MILES, FAR_MILES))
    box = lambda bounds: ",".join(map(str, bounds))

    parts = {}

    def add(name, conditions, bounds, query):
        parts[name] = {
            "conditions": [
                {"key": c[0], "op": "=", "value": c[1]} if len(c) == 2 else {"key": c[0]}
                for c in conditions
            ],
            "bounds": bounds,
            "elements": [slim(x) for x in fetch(name.replace(":", "-"), query)],
        }

    def places(name, conditions, bounds, out="center"):
        tags = "".join(f'["{c[0]}"="{c[1]}"]' if len(c) == 2 else f'["{c[0]}"]' for c in conditions)
        add(name, conditions, bounds, f"nwr{tags}({box(bounds)});out {out};")

    for key, value in STATIONS:
        places(f"stations-{key}-{value}", [(key, value)], tight)
    add(
        "train-lines",
        [("route",)],
        tight,
        f'node["railway"~"^(station|halt|stop|tram_stop)$"]({box(tight)})->.s;'
        f'(wr(bn.s);relation["route"~"^(train|subway|light_rail|tram|monorail|funicular)$"]({box(tight)}););out body;',
    )
    places("airports", [("aeroway", "aerodrome"), ("iata",)], far)
    places("cities", [("place", "city")], tight)
    # Track with a limit of 125 mph (about 200 km/h) or more. It's all outside the
    # area, so the app measures to the nearest of it instead of looking inside.
    fast = "^(12[5-9]|1[3-9][0-9]|[2-9][0-9][0-9]) mph$"
    add(
        "highspeed",
        [("highspeed", "yes")],
        near,
        f'way["railway"="rail"]["maxspeed"~"{fast}"]({box(near)});out geom;',
    )
    # Not all of these have the tag that the app goes by, so set it on them all
    for element in parts["highspeed"]["elements"]:
        element["tags"] = {**element.get("tags", {}), "highspeed": "yes"}
    places("mcdonalds", [("brand:wikidata", "Q38076")], tight)
    places("seven11", [("brand:wikidata", "Q259340")], tight)
    for place, tag in FIRST_TAG.items():
        places(f"place-{place}", [(tag, place)], far if place in RARE else near)

    # Every named hill is a "peak", so go by height for the mountain questions
    heights = {
        x["id"]: height(x.get("tags", {}).get("ele", "")) for x in fetch("place-peak", "")
    }
    around = pad(area, PLACE_MILES)
    for place in FIRST_TAG:
        part = parts[f"place-{place}"]
        for x in part["elements"]:
            name = x["tags"].get("name", "")
            if name in STRAY or name.startswith("The Stray or Two Hundred Acre"):
                x["tags"]["name"] = "The Stray"
        part["elements"] = [
            x
            for x in part["elements"]
            if x["tags"].get("name")
            and x["tags"]["name"] not in NOT_ONE
            and x["tags"]["name"] == ONLY.get(place, x["tags"]["name"])
            and (place != "peak" or heights[x["id"]] >= MOUNTAIN_METRES)
            and (place in RARE or place == "peak" or inside(x, around))
        ]
        if not part["elements"]:
            sys.exit(f"No {place} left. Has it been renamed?")

    # Lines list where trains stop, but not always the station itself
    stops = [
        x
        for key, value in STATIONS
        if key == "railway"
        for x in parts[f"stations-{key}-{value}"]["elements"]
        if x["type"] == "node" and x["tags"].get("name")
    ]
    for line in parts["train-lines"]["elements"]:
        if line.get("tags", {}).get("type") != "route":
            continue
        refs = {m["ref"] for m in line["members"]}
        names = {x["tags"]["name"] for x in stops if x["id"] in refs}
        line["members"] += [
            {"type": "node", "ref": x["id"], "role": "stop"}
            for x in stops
            if x["tags"]["name"] in names and x["id"] not in refs
        ]

    # Levels 4 and 6 ship separately. A division either crosses the area or
    # surrounds all of it, hence the two searches.
    centre = f"{(area[0] + area[2]) / 2},{(area[1] + area[3]) / 2}"
    for level in (2, 3, 5, 7, 8, 9, 10):
        match = f'["admin_level"="{level}"]'
        add(
            f"boundary-v2-{level}",
            [("admin_level", str(level))],
            tight,
            f"is_in({centre})->.a;(rel{match}({box(tight)});rel(pivot.a){match};)->.b;.b out geom;"
            '(way(r.b)["maritime"="yes"];way(r.b)["natural"="coastline"];);out ids;',
        )

    pack = {
        "attribution": "(c) OpenStreetMap contributors, ODbL 1.0",
        "fetched": time.strftime("%Y-%m-%d"),
        "parts": parts,
    }
    OUTPUT.write_text(json.dumps(pack, separators=(",", ":"), ensure_ascii=False))
    for name, part in parts.items():
        size = len(json.dumps(part, separators=(",", ":"), ensure_ascii=False)) // 1024
        print(f"{name}: {len(part['elements'])} elements, {size} KB")
    print(f"Total {OUTPUT.stat().st_size // 1024} KB")
    # Browsers keep the file until this changes
    version = f'{pack["fetched"]}-{hashlib.sha1(OUTPUT.read_bytes()).hexdigest()[:8]}'
    print("Now set these in src/maps/api/gamepack.ts:")
    print(f'BUNDLED_VERSION = "{version}", BUNDLED_COVERS = {tight}')


if __name__ == "__main__":
    main()
