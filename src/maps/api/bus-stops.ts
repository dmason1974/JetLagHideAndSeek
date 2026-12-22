import * as turf from "@turf/turf";
import _ from "lodash";

import { mapGeoJSON } from "@/lib/context";

import { cacheFetch } from "./cache";
import { bundledLevels } from "./divisions";
import { type Bounds, elementInArea } from "./gamepack";
import { CacheType } from "./types";

/** The hiding zone option that the bundled stops answer */
export const BUS_STOP_FILTER = "[highway=bus_stop]";

interface BusStops {
    bounds: Bounds;
    /** ATCO code, name, longitude, latitude */
    stops: [string, string, number, number][];
}

/**
 * The official bus stops for the area around Harrogate, or null if they don't
 * cover the whole game area. OpenStreetMap lacks most of these, particularly
 * the ones without a pole or shelter.
 */
const fetchBusStops = async (area: any): Promise<BusStops | null> => {
    const response = await cacheFetch(
        import.meta.env.BASE_URL + "/bus-stops-harrogate.json",
        "Fetching bus stops...",
        CacheType.PERMANENT_CACHE,
    );
    const data: BusStops = await response.json();
    const [south, west, north, east] = data.bounds;
    const [minLng, minLat, maxLng, maxLat] = turf.bbox(area);

    const inBounds =
        minLat >= south && maxLat <= north && minLng >= west && maxLng <= east;
    // The list is North Yorkshire's, so it stops at the county border
    return inBounds && (await bundledLevels(area)).includes(6) ? data : null;
};

export const hasBusStops = async (area: any) => !!(await fetchBusStops(area));

/** The bus stops in the game area, in the form that Overpass returns places */
export const findBusStops = async (): Promise<any[] | null> => {
    const area = mapGeoJSON.get();
    const data = area && (await fetchBusStops(area));
    if (!data) return null;

    return data.stops
        .map(([code, name, lon, lat]) => ({
            type: "node",
            id: `naptan-${code}`,
            lat,
            lon,
            tags: { highway: "bus_stop", name },
        }))
        .filter((stop) => elementInArea(stop, area));
};

export const withoutBusStops = (filters: string[]) =>
    _.without(filters, BUS_STOP_FILTER);
