/**
 * The game pack is a copy of the map data for one game area. Harrogate's ships
 * with the app, and others can be downloaded before play. Lookups here answer the same questions as the Overpass queries do, and
 * return null whenever the pack can't answer for certain, so that the caller
 * can ask a live server instead.
 */
import * as turf from "@turf/turf";
import _ from "lodash";
import osmtogeojson from "osmtogeojson";

import {
    additionalMapGeoLocations,
    mapGeoJSON,
    mapGeoLocation,
    polyGeoJSON,
} from "@/lib/context";

import { cacheFetch } from "./cache";
import { CacheType } from "./types";

const PACK_CACHE = "jlhs-game-pack";
// Never requested; the Cache API only needs a well formed URL as a key
const PACK_URL = "https://game-pack.invalid/";

/** [south, west, north, east], the order Overpass uses */
export type Bounds = [number, number, number, number];

export type Condition = { key: string; op?: "=" | "!=" | "~"; value?: string };

export interface PackPart {
    conditions: Condition[];
    bounds: Bounds;
    count: number;
}

export interface PackManifest {
    areaKey: string;
    /** Outline of the game area */
    area: any;
    parts: Record<string, PackPart>;
}

/** Identifies the game area, so that a pack is never used for another one */
export const currentAreaKey = () => {
    const polygon = polyGeoJSON.get();
    if (polygon) return JSON.stringify(turf.coordAll(polygon as any));

    return JSON.stringify([
        [mapGeoLocation.get().properties.osm_id, true],
        ...additionalMapGeoLocations
            .get()
            .map((x) => [x.location.properties.osm_id, x.added]),
    ]);
};

const parts = new Map<string, any[]>();
let manifest: PackManifest | null | undefined;

const openPack = () => caches.open(PACK_CACHE);

const readJSON = async (name: string) => {
    const response = await (await openPack()).match(PACK_URL + name);
    return response ? await response.json() : null;
};

const writeJSON = async (name: string, data: unknown) => {
    await (
        await openPack()
    ).put(PACK_URL + name, new Response(JSON.stringify(data)));
};

export const readManifest = async (): Promise<PackManifest | null> => {
    if (manifest === undefined) manifest = await readJSON("manifest");
    return manifest ?? null;
};

export const writePart = async (
    next: PackManifest,
    id: string,
    part: Omit<PackPart, "count">,
    elements: any[],
) => {
    await writeJSON(`part/${id}`, elements);
    next.parts[id] = { ...part, count: elements.length };
    await writeJSON("manifest", next);
    parts.set(id, elements);
    manifest = next;
};

export const removePack = async () => {
    await caches.delete(PACK_CACHE);
    parts.clear();
    manifest = null;
};

const readPart = async (id: string): Promise<any[] | null> => {
    if (!parts.has(id)) {
        const elements = await readJSON(`part/${id}`);
        if (!elements) return null;
        parts.set(id, elements);
    }
    return parts.get(id)!;
};

/** Written by scripts/fetch-game-pack.py, which prints both of these values */
const BUNDLED_VERSION = "2026-12-23-a2470e60";
const BUNDLED_COVERS: Bounds = [53.9374, -1.64784, 54.04892, -1.39495];

const loadBundledPack = _.once(async () => {
    const response = await cacheFetch(
        `${import.meta.env.BASE_URL}/game-pack-harrogate.json?v=${BUNDLED_VERSION}`,
        "Loading map data...",
        CacheType.PERMANENT_CACHE,
    );
    return await response.json();
});

const isCovered = (lat: number, lng: number) =>
    circleInBounds(lat, lng, 0, BUNDLED_COVERS);

/** Whether the data that ships with the app covers the current game area */
export const isAreaBundled = () => {
    const area = mapGeoJSON.get() ?? polyGeoJSON.get();
    if (area) {
        const [west, south, east, north] = turf.bbox(area);
        return isCovered(south, west) && isCovered(north, east);
    }
    // The outline isn't loaded yet, so go by where the chosen places are
    return [
        mapGeoLocation.get(),
        ...additionalMapGeoLocations.get().map((x) => x.location),
    ].every((x) =>
        isCovered(x.geometry.coordinates[0], x.geometry.coordinates[1]),
    );
};

interface CurrentPack {
    area: any;
    parts: Record<string, Pick<PackPart, "conditions" | "bounds">>;
    read: (id: string) => Promise<any[] | null>;
}

/** The pack for the current game area, if there is one */
const currentPack = async (): Promise<CurrentPack | null> => {
    if (isAreaBundled()) {
        try {
            const bundled = await loadBundledPack();
            return {
                area: mapGeoJSON.get() ?? polyGeoJSON.get(),
                parts: bundled.parts,
                read: async (id) => bundled.parts[id]?.elements ?? null,
            };
        } catch (e) {
            console.log(e); // Use a download or the live servers instead
        }
    }

    const pack = await readManifest();
    return pack && pack.areaKey === currentAreaKey()
        ? { area: pack.area, parts: pack.parts, read: readPart }
        : null;
};

// Reads filters such as ["aeroway"="aerodrome"]["iata"] or [subway!=yes]
export const parseFilter = (filter: string): Condition[] | null => {
    const pattern =
        /\[\s*(?:"([^"]*)"|([^\]=!~"\s]+))\s*(?:(!=|=|~)\s*(?:"([^"]*)"|([^\]"]*?)))?\s*\]/y;
    const conditions: Condition[] = [];
    while (pattern.lastIndex < filter.length) {
        const match = pattern.exec(filter);
        if (!match) return null;
        const op = match[3] as Condition["op"];
        conditions.push({
            key: match[1] ?? match[2],
            ...(op && { op, value: match[4] ?? match[5] }),
        });
    }
    return conditions.length > 0 ? conditions : null;
};

export const matchesTags = (
    tags: Record<string, string> = {},
    conditions: Condition[],
) =>
    conditions.every(({ key, op, value }) => {
        const tag = tags[key];
        if (op === "!=") return tag !== value;
        if (tag === undefined) return false;
        if (op === "=") return tag === value;
        if (op === "~") return new RegExp(value!).test(tag);
        return true;
    });

/** A part answers a filter if it holds everything that filter could match */
export const covers = (part: Condition[], wanted: Condition[]) =>
    part.every((a) => wanted.some((b) => _.isEqual(a, b)));

const MILES_PER_DEGREE = 69; // Slightly under the true figure, to be cautious

export const circleInBounds = (
    lat: number,
    lng: number,
    miles: number,
    [south, west, north, east]: Bounds,
) => {
    const dLat = miles / MILES_PER_DEGREE;
    const dLng = dLat / Math.cos((lat * Math.PI) / 180);
    return (
        lat - dLat >= south &&
        lat + dLat <= north &&
        lng - dLng >= west &&
        lng + dLng <= east
    );
};

const positionOf = (element: any): [number, number] | null => {
    const at = element.center ?? element;
    return typeof at.lat === "number" && typeof at.lon === "number"
        ? [at.lon, at.lat]
        : null;
};

const isPolygon = (feature: any) =>
    feature.geometry?.type === "Polygon" ||
    feature.geometry?.type === "MultiPolygon";

export const elementInArea = (element: any, area: any) => {
    const polygons = turf.flatten(area).features.filter(isPolygon) as any[];
    const contains = (position: [number, number]) =>
        polygons.some((p) => turf.booleanPointInPolygon(position, p));

    const position = positionOf(element);
    if (position) return contains(position);

    if (element.geometry) {
        return element.geometry.some((x: any) => x && contains([x.lon, x.lat]));
    }

    return osmtogeojson({ elements: [element] } as any).features.some(
        (feature: any) =>
            isPolygon(feature) &&
            polygons.some((p) => turf.booleanIntersects(feature, p)),
    );
};

const unique = (elements: any[]) =>
    _.uniqBy(elements, (x) => `${x.type}/${x.id}`);

/** The downloaded equivalent of a search restricted to the game area */
export const lookupInZone = async (
    filters: string[],
    searchType: string,
): Promise<{ elements: any[] } | null> => {
    try {
        const pack = await currentPack();
        if (!pack?.area) return null;

        const found: any[] = [];
        for (const filter of filters) {
            const wanted = parseFilter(filter);
            if (!wanted) return null;
            const id = _.findKey(pack.parts, (p) =>
                covers(p.conditions, wanted),
            );
            const elements = id && (await pack.read(id));
            if (!elements) return null;

            found.push(
                ...elements.filter(
                    (x) =>
                        (searchType === "nwr" || x.type === searchType) &&
                        matchesTags(x.tags, wanted),
                ),
            );
        }

        return {
            elements: unique(found).filter((x) => elementInArea(x, pack.area)),
        };
    } catch (e) {
        console.log(e); // e.g. caches not supported
        return null;
    }
};

const lookupBundled = async (id: string) => {
    if (!isAreaBundled()) return null;
    const pack = await currentPack();
    return (await pack?.read(id)) ?? null;
};

/**
 * The places of one kind that count in the area that the app ships data for, or
 * null elsewhere. They include those around it, as the nearest can be outside.
 * scripts/fetch-game-pack.py picks them.
 */
export const lookupPlaces = async (
    location: string,
): Promise<{ elements: any[]; remark?: string } | null> => {
    const elements = await lookupBundled(`place-${location}`);
    return elements && { elements };
};

/** Train stations, whatever the hiding zones are. Null outside that area. */
export const lookupRailStations = () =>
    lookupBundled("stations-railway-station");

/** The downloaded equivalent of a search within some distance of a point */
export const lookupAround = async (
    filter: string,
    lat: number,
    lng: number,
    miles: number,
): Promise<{ elements: any[]; failed?: boolean } | null> => {
    try {
        const pack = await currentPack();
        const wanted = parseFilter(filter);
        if (!pack || !wanted) return null;

        const id = _.findKey(
            pack.parts,
            (p) =>
                covers(p.conditions, wanted) &&
                circleInBounds(lat, lng, miles, p.bounds),
        );
        const elements = id && (await pack.read(id));
        if (!elements) return null;

        return {
            elements: elements.filter((x) => {
                const position = positionOf(x);
                return (
                    position &&
                    matchesTags(x.tags, wanted) &&
                    turf.distance([lng, lat], position, { units: "miles" }) <=
                        miles
                );
            }),
        };
    } catch (e) {
        console.log(e);
        return null;
    }
};

/**
 * All the lines around the game area that match a filter, whether or not they
 * cross it. Null if there are none, or if a nearer one might be missing.
 */
export const lookupLinesAround = async (
    filter: string,
    lat: number,
    lng: number,
): Promise<number[][][] | null> => {
    try {
        const pack = await currentPack();
        const wanted = parseFilter(filter);
        if (!pack?.area || !wanted) return null;
        const id = _.findKey(pack.parts, (p) => covers(p.conditions, wanted));
        const elements = id && (await pack.read(id));
        if (!elements) return null;

        const lines: number[][][] = elements
            .filter((x) => x.geometry && matchesTags(x.tags, wanted))
            .map((x) => x.geometry.map((p: any) => [p.lon, p.lat]));
        const nearest = Math.min(
            ...lines
                .flat()
                .map((p) => turf.distance([lng, lat], p, { units: "miles" })),
        );
        // Anything nearer than that to somewhere in the area is in the pack too
        const [west, south, east, north] = turf.bbox(pack.area);
        return circleInBounds(south, west, nearest, pack.parts[id].bounds) &&
            circleInBounds(north, east, nearest, pack.parts[id].bounds)
            ? lines
            : null;
    } catch (e) {
        console.log(e);
        return null;
    }
};

// "v2" added which ways are at sea, so earlier downloads fetch these again
export const boundaryPartId = (adminLevel: number) =>
    `boundary-v2-${adminLevel}`;

const boundaryFeatures = _.memoize(
    (elements: any[]) =>
        // The bare ways only mark which members are at sea. This takes a copy, as
        // osmtogeojson renames the members of what it's given.
        osmtogeojson({
            elements: structuredClone(
                elements.filter((x) => x.type === "relation"),
            ),
        } as any).features.filter(isPolygon) as any[],
);

/**
 * The division around a point. Null means that there is none at this level, and
 * undefined that the pack can't tell.
 */
export const lookupBoundary = async (
    lat: number,
    lng: number,
    adminLevel: number,
): Promise<any | null | undefined> => {
    try {
        const pack = await currentPack();
        const id = boundaryPartId(adminLevel);
        const part = pack?.parts[id];
        if (!pack || !part || !circleInBounds(lat, lng, 0, part.bounds))
            return undefined;
        const elements = await pack.read(id);
        if (!elements) return undefined;

        return (
            boundaryFeatures(elements).find(
                (f) =>
                    f.properties?.admin_level === String(adminLevel) &&
                    turf.booleanPointInPolygon([lng, lat], f),
            ) ?? null
        );
    } catch (e) {
        console.log(e);
        return undefined;
    }
};

/** A boundary's lines, leaving out those at sea or along the coast */
export const landLines = (relation: any, seaWays: Set<number>): number[][][] =>
    (relation.members ?? [])
        .filter(
            (m: any) => m.type === "way" && m.geometry && !seaWays.has(m.ref),
        )
        .map((m: any) =>
            m.geometry.filter(Boolean).map((x: any) => [x.lon, x.lat]),
        )
        .filter((line: number[][]) => line.length > 1);

export const lookupLandBorder = async (
    lat: number,
    lng: number,
    adminLevel: number,
): Promise<number[][][] | null> => {
    const boundary = await lookupBoundary(lat, lng, adminLevel);
    const pack = await currentPack();
    if (boundary === null) return [];
    if (!boundary || !pack) return null;
    const elements = await pack.read(boundaryPartId(adminLevel));
    if (!elements) return null;

    const relation = elements.find(
        (x) => `relation/${x.id}` === boundary.id && x.type === "relation",
    );
    const seaWays = new Set<number>(
        elements.filter((x) => x.type === "way").map((x) => x.id),
    );
    return relation ? landLines(relation, seaWays) : null;
};

/** The outline of a place, given its OpenStreetMap relation */
export const lookupOutline = async (osmId: string): Promise<any | null> => {
    try {
        const pack = await currentPack();
        if (!pack) return null;
        for (const [id, part] of Object.entries(pack.parts)) {
            if (part.conditions[0].key !== "admin_level") continue;
            const relation = (await pack.read(id))?.find(
                (x) => x.type === "relation" && String(x.id) === osmId,
            );
            if (relation) return { elements: [structuredClone(relation)] };
        }
    } catch (e) {
        console.log(e);
    }
    return null;
};

/** Every node on the lines serving a station, as trainLineNodeFinder does */
export const nodesOnLines = (elements: any[], stationId: number): number[] => {
    const nodesOf = (x: any): number[] =>
        x.type === "way"
            ? x.nodes
            : (x.members ?? [])
                  .filter((m: any) => m.type === "node")
                  .map((m: any) => m.ref);

    const atStation = elements.filter((x) => nodesOf(x).includes(stationId));
    const shared = atStation.flatMap((x) =>
        ["name", "name:en", "network"]
            .filter((key) => x.tags?.[key])
            .map((key) => [key, x.tags[key]] as const),
    );

    return _.uniq(
        elements
            .filter((x) =>
                shared.some(([key, value]) => x.tags?.[key] === value),
            )
            .flatMap(nodesOf),
    );
};

export const LINES_PART_ID = "train-lines";

export const lookupTrainLine = async (
    stationId: number,
): Promise<number[] | null> => {
    try {
        const pack = await currentPack();
        if (!pack?.parts[LINES_PART_ID]) return null;

        // Only answer for stations that the lines were downloaded for
        let known = false;
        for (const [id, part] of Object.entries(pack.parts)) {
            if (!part.conditions.some((c) => c.key === "railway")) continue;
            known ||= !!(await pack.read(id))?.some(
                (x) => x.type === "node" && x.id === stationId,
            );
        }
        const elements = known && (await pack.read(LINES_PART_ID));
        return elements ? nodesOnLines(elements, stationId) : null;
    } catch (e) {
        console.log(e);
        return null;
    }
};
