import * as turf from "@turf/turf";
import { atom } from "nanostores";

import {
    additionalMapGeoLocations,
    displayHidingZonesOptions,
    mapGeoLocation,
    overpassCustomHost,
    overpassHost,
    polyGeoJSON,
} from "@/lib/context";

import { BUS_STOP_FILTER, hasBusStops } from "./bus-stops";
import { LOCATION_FIRST_TAG, OVERPASS_HOSTS } from "./constants";
import { bundledLevels } from "./divisions";
import {
    boundaryPartId,
    type Bounds,
    currentAreaKey,
    isAreaBundled,
    LINES_PART_ID,
    type PackManifest,
    parseFilter,
    readManifest,
    removePack,
    writePart,
} from "./gamepack";
import {
    determineGeoJSON,
    determineMapBoundaries,
    fetchCoastline,
} from "./overpass";

/**
 * How far beyond the game area to search for places, in miles. A search for the
 * nearest one looks 30 miles out, then 60, then 90, so rare kinds of place,
 * which are also small downloads, are fetched further out.
 */
const NEAR_MILES = 32;
const FAR_MILES = 95;
const RARE_PLACES = ["aquarium", "zoo", "theme_park", "consulate"];

interface Download {
    id: string;
    label: string;
    filter: string;
    bounds: Bounds;
    query: string;
}

const padBounds = (area: any, miles: number): Bounds => {
    const [west, south, east, north] = turf.bbox(area);
    const dLat = miles / 69;
    const widest = Math.max(Math.abs(south - dLat), Math.abs(north + dLat));
    const dLng = dLat / Math.cos((widest * Math.PI) / 180);
    return [south - dLat, west - dLng, north + dLat, east + dLng];
};

const header = "[out:json][timeout:90];";

const listDownloads = async (area: any): Promise<Download[]> => {
    const near = padBounds(area, NEAR_MILES);
    const far = padBounds(area, FAR_MILES);
    const tight = padBounds(area, 1);

    const places = (
        id: string,
        label: string,
        filter: string,
        bounds: Bounds,
        out = "center",
    ): Download => ({
        id,
        label,
        filter,
        bounds,
        query: `${header}nwr${filter}(${bounds.join(",")});out ${out};`,
    });

    const stationFilters = new Set([
        "[railway=station]",
        "[railway=halt]",
        ...displayHidingZonesOptions.get(),
    ]);

    if (await hasBusStops(area)) stationFilters.delete(BUS_STOP_FILTER);

    const [south, west, north, east] = tight;
    const bundled = await bundledLevels(area);
    const levels = [2, 3, 4, 5, 6, 7, 8, 9, 10].filter(
        (level) => !bundled.includes(level),
    );
    const centre = `${(south + north) / 2},${(west + east) / 2}`;

    return [
        ...[...stationFilters].map((filter) =>
            places(`stations-${filter}`, "stations", filter, near),
        ),
        {
            id: LINES_PART_ID,
            label: "train lines",
            filter: "[route]",
            bounds: near,
            query: `${header}node["railway"~"^(station|halt|stop|tram_stop)$"](${near.join(",")})->.s;(wr(bn.s);relation["route"~"^(train|subway|light_rail|tram|monorail|funicular)$"](${near.join(",")}););out body;`,
        },
        places("airports", "airports", '["aeroway"="aerodrome"]["iata"]', far),
        places(
            "highspeed",
            "high speed lines",
            "[highspeed=yes]",
            near,
            "geom",
        ),
        ...Object.entries(LOCATION_FIRST_TAG).map(([place, tag]) =>
            places(
                `place-${place}`,
                `${place.replace("_", " ")}s`,
                `[${tag}=${place}]`,
                RARE_PLACES.includes(place) ? far : near,
            ),
        ),
        // Country borders (2) down to parishes (10). A boundary either crosses
        // the game area or surrounds all of it, hence the two searches.
        ...levels.map((level): Download => {
            const match = `["admin_level"="${level}"]`;
            return {
                id: boundaryPartId(level),
                label: `level ${level} borders`,
                filter: `[admin_level=${level}]`,
                bounds: tight,
                query: `${header}is_in(${centre})->.a;(rel${match}(${tight.join(",")});rel(pivot.a)${match};)->.b;.b out geom;(way(r.b)["maritime"="yes"];way(r.b)["natural"="coastline"];);out ids;`,
            };
        }),
    ];
};

const fetchElements = async (query: string): Promise<any[]> => {
    const hosts: string[] = Object.values(OVERPASS_HOSTS);
    const selected =
        overpassHost.get() === "custom"
            ? overpassCustomHost.get()
            : overpassHost.get();
    const ordered = [...new Set([selected || hosts[0], ...hosts])];

    for (const host of ordered) {
        try {
            const response = await fetch(host, {
                method: "POST",
                body: new URLSearchParams({ data: query }),
                signal: AbortSignal.timeout(120_000),
            });
            if (!response.ok) continue;
            const data = await response.json();
            if (data.remark?.startsWith("runtime error")) continue;
            if (Array.isArray(data.elements)) return data.elements;
        } catch (e) {
            console.log(e); // Try the next server
        }
    }
    throw new Error("No server answered");
};

const gameArea = async () => {
    const polygon = polyGeoJSON.get();
    if (polygon) return polygon;

    // determineMapBoundaries carries on past a missing outline, so check first
    for (const { location } of [
        { location: mapGeoLocation.get() },
        ...additionalMapGeoLocations.get(),
    ]) {
        const data = await determineGeoJSON(
            location.properties.osm_id.toString(),
            location.properties.osm_type,
        );
        if (data.features.length === 0) {
            throw new Error(
                `Could not load the outline of ${location.properties.name}`,
            );
        }
    }
    return await determineMapBoundaries();
};

export interface PackStatus {
    /** The data ships with the app, so there is nothing to download */
    builtIn?: boolean;
    busy: boolean;
    message: string;
}

export const packStatus = atom<PackStatus>({ busy: false, message: "" });

const describe = async (pack: PackManifest | null) => {
    if (!pack) return "Nothing downloaded yet.";
    if (pack.areaKey !== currentAreaKey()) {
        return "The download is for a different game area. Download again.";
    }
    const missing = (await listDownloads(pack.area)).filter(
        (x) => !pack.parts[x.id],
    );
    return missing.length === 0
        ? "Game area downloaded. Questions use the copy on this device."
        : `Incomplete. Missing: ${[...new Set(missing.map((x) => x.label))].join(", ")}. Tap Download to retry these.`;
};

export const refreshPackStatus = async () => {
    if (packStatus.get().busy) return;
    if (isAreaBundled()) {
        packStatus.set({
            builtIn: true,
            busy: false,
            message:
                "The data for this game area is built in. Nothing to download.",
        });
        return;
    }
    try {
        packStatus.set({
            busy: false,
            message: await describe(await readManifest()),
        });
    } catch {
        packStatus.set({
            busy: false,
            message: "This browser can't store downloads.",
        });
    }
};

/**
 * Downloads whatever is missing for the current game area. A complete pack is
 * fetched afresh, to pick up changes to the map.
 */
export const downloadGamePack = async () => {
    if (packStatus.get().busy) return;
    const progress = (message: string) =>
        packStatus.set({ busy: true, message });

    try {
        progress("Loading the game area outline...");
        const areaKey = currentAreaKey();
        const area = await gameArea();
        await fetchCoastline();
        // Ask the browser not to clear the download when space runs low
        await navigator.storage?.persist?.();

        const wanted = await listDownloads(area);
        let pack = await readManifest();
        const complete =
            pack?.areaKey === areaKey && wanted.every((x) => pack!.parts[x.id]);
        if (!pack || pack.areaKey !== areaKey || complete) {
            await removePack();
            pack = { areaKey, area, parts: {} };
        }

        const todo = wanted.filter((x) => !pack!.parts[x.id]);
        for (const [index, download] of todo.entries()) {
            if (currentAreaKey() !== areaKey) break; // The area was changed
            progress(
                `Downloading ${download.label} (${index + 1} of ${todo.length})...`,
            );
            try {
                await writePart(
                    pack,
                    download.id,
                    {
                        conditions:
                            download.id === LINES_PART_ID
                                ? [{ key: "route" }]
                                : parseFilter(download.filter)!,
                        bounds: download.bounds,
                    },
                    await fetchElements(download.query),
                );
            } catch (e) {
                console.log(e); // Reported as missing at the end
            }
        }

        packStatus.set({ busy: false, message: await describe(pack) });
    } catch (e) {
        console.log(e);
        packStatus.set({
            busy: false,
            message: `Download failed: ${e instanceof Error ? e.message : e}`,
        });
    }
};

export const removeGamePack = async () => {
    await removePack();
    await refreshPackStatus();
};
