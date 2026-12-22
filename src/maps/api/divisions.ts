import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";

import { cacheFetch } from "./cache";
import { CacheType } from "./types";

/**
 * Divisions that ship with the app, so that no server is needed for them. Each
 * file is a collection of division outlines and, optionally, a line feature
 * marked "border" that holds their land borders in more detail.
 *
 * Electoral wards aren't on OpenStreetMap, so they take the level after its
 * last one.
 */
const BUNDLED_FILES: Record<number, string> = {
    4: "division-england.geojson",
    6: "division-north-yorkshire.geojson",
    11: "wards-harrogate.geojson",
};

/** The choices offered first for a division question */
export const MAIN_DIVISIONS = {
    4: "1st division: England",
    6: "2nd division: North Yorkshire",
    11: "3rd division: Wards",
};

/** The remaining choices, which are looked up on OpenStreetMap */
export const OTHER_DIVISIONS = {
    2: "OSM Zone 2 (Country)",
    3: "OSM Zone 3",
    5: "OSM Zone 5",
    7: "OSM Zone 7",
    8: "OSM Zone 8",
    9: "OSM Zone 9",
    10: "OSM Zone 10",
};

type Division = Feature<Polygon | MultiPolygon>;

const isDivision = (feature: Feature): feature is Division =>
    !feature.properties?.border;

const fetchCollection = async (adminLevel: number): Promise<Feature[]> => {
    const file = BUNDLED_FILES[adminLevel];
    if (!file) return [];
    const response = await cacheFetch(
        `${import.meta.env.BASE_URL}/${file}`,
        "Fetching division borders...",
        CacheType.PERMANENT_CACHE,
    );
    return (await response.json()).features;
};

export const findBundledDivision = async (
    latitude: number,
    longitude: number,
    adminLevel: number,
): Promise<Division | undefined> =>
    (await fetchCollection(adminLevel))
        .filter(isDivision)
        .find((x) => turf.booleanPointInPolygon([longitude, latitude], x));

/** Every division in the collection that covers a point, or null if none does */
export const findBundledCollection = async (
    latitude: number,
    longitude: number,
    adminLevel: number,
): Promise<Division[] | null> =>
    (await findBundledDivision(latitude, longitude, adminLevel))
        ? (await fetchCollection(adminLevel)).filter(isDivision)
        : null;

/**
 * The borders of the collection that covers a point. It includes those of the
 * neighbouring wards, as the hider may be nearer to one of them than to any
 * border of the seeker's own ward.
 */
export const findBundledBorder = async (
    latitude: number,
    longitude: number,
    adminLevel: number,
): Promise<number[][][] | null> => {
    const divisions = await findBundledCollection(
        latitude,
        longitude,
        adminLevel,
    );
    if (!divisions) return null;

    const border = (await fetchCollection(adminLevel)).find(
        (x) => !isDivision(x),
    );
    return border
        ? (border.geometry as any).coordinates
        : divisions
              .flatMap((x) => turf.flatten(x).features)
              .flatMap((x) => x.geometry.coordinates as number[][][]);
};

/** The levels whose bundled divisions cover the whole game area */
export const bundledLevels = async (area: any) => {
    const points = turf.coordAll(area);
    const levels: number[] = [];
    // Every file is loaded, which also keeps a copy of it on the device
    for (const level of Object.keys(BUNDLED_FILES).map(Number)) {
        const divisions = (await fetchCollection(level)).filter(isDivision);
        const covered = points.every((point) =>
            divisions.some((x) => turf.booleanPointInPolygon(point, x)),
        );
        if (covered) levels.push(level);
    }
    return levels;
};
