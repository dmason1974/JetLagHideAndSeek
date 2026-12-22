import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, Polygon } from "geojson";

import { cacheFetch } from "./cache";
import { CacheType } from "./types";

/**
 * Electoral wards aren't divisions that OpenStreetMap can be asked for, so
 * they ship with the app and take the level after OpenStreetMap's last one.
 */
export const WARD_LEVEL = 11;

export const fetchWards = async (): Promise<FeatureCollection<Polygon>> => {
    const response = await cacheFetch(
        import.meta.env.BASE_URL + "/wards-harrogate.geojson",
        "Fetching ward boundaries...",
        CacheType.PERMANENT_CACHE,
    );
    return await response.json();
};

export const findWard = async (
    latitude: number,
    longitude: number,
): Promise<Feature<Polygon> | undefined> =>
    (await fetchWards()).features.find((ward) =>
        turf.booleanPointInPolygon([longitude, latitude], ward),
    );
