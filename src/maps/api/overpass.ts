import * as turf from "@turf/turf";
import type { FeatureCollection, MultiPolygon } from "geojson";
import _ from "lodash";
import osmtogeojson from "osmtogeojson";
import { toast } from "react-toastify";

import {
    additionalMapGeoLocations,
    mapGeoJSON,
    mapGeoLocation,
    overpassCustomHost,
    overpassHost,
    polyGeoJSON,
} from "@/lib/context";
import { safeUnion } from "@/maps/geo-utils";

import { BUS_STOP_FILTER, findBusStops, withoutBusStops } from "./bus-stops";
import { cacheFetch, determineCache } from "./cache";
import { LOCATION_FIRST_TAG, OVERPASS_HOSTS } from "./constants";
import { findBundledBorder, findBundledDivision } from "./divisions";
import {
    lookupAround,
    lookupBoundary,
    lookupInZone,
    lookupLandBorder,
    lookupOutline,
    lookupTrainLine,
} from "./gamepack";
import type {
    EncompassingTentacleQuestionSchema,
    HomeGameMatchingQuestions,
    HomeGameMeasuringQuestions,
    QuestionSpecificLocation,
} from "./types";
import { CacheType } from "./types";

type TentacleLocationQuery = Pick<
    EncompassingTentacleQuestionSchema,
    "lat" | "lng" | "radius" | "unit" | "locationType"
>;

// Long enough for big queries, short enough that a dead server is given up on
const OVERPASS_TIMEOUT_MS = 90_000;

// A broken server can answer "200 OK" with an error page, or with JSON that
// carries a runtime error. Neither is usable, so neither may be cached.
const isUsableOverpassResponse = async (response: Response) => {
    if (!response.ok) return false;
    try {
        const data = await response.json();
        return (
            Array.isArray(data.elements) &&
            !data.remark?.startsWith("runtime error")
        );
    } catch {
        return false;
    }
};

export const getOverpassData = async (
    query: string,
    loadingText?: string,
    cacheType: CacheType = CacheType.CACHE,
) => {
    const encodedQuery = encodeURIComponent(query);
    const allHostUrls: string[] = Object.values(OVERPASS_HOSTS);
    const selectedHost = overpassHost.get();
    const customUrl = overpassCustomHost.get();

    const primaryBaseUrl =
        selectedHost === "custom"
            ? customUrl || allHostUrls[0]
            : selectedHost || allHostUrls[0];
    const baseUrls = [
        primaryBaseUrl,
        ...allHostUrls.filter((h) => h !== primaryBaseUrl),
    ];
    const primaryUrl = `${primaryBaseUrl}?data=${encodedQuery}`;

    let failure = "no server could be reached";
    let remark: string | undefined;

    for (const baseUrl of baseUrls) {
        try {
            const response = await cacheFetch(
                `${baseUrl}?data=${encodedQuery}`,
                loadingText,
                cacheType,
                {
                    isValid: isUsableOverpassResponse,
                    timeoutMs: OVERPASS_TIMEOUT_MS,
                },
            );

            if (await isUsableOverpassResponse(response.clone())) {
                if (baseUrl !== primaryBaseUrl) {
                    try {
                        const cache = await determineCache(cacheType);
                        await cache.put(primaryUrl, response.clone());
                    } catch (e) {
                        console.log(e);
                    }
                }
                return await response.json();
            }

            failure = `${response.status} ${response.statusText}`;
            try {
                remark = (await response.json()).remark ?? remark;
            } catch {
                failure = "the server sent an error page";
            }
        } catch (e) {
            console.log(e); // Network error or timeout; try the next server
        }
    }

    toast.error(`Could not load data from Overpass: ${failure}`, {
        toastId: "overpass-error",
    });
    return { elements: [], remark, failed: true };
};

export const determineGeoJSON = async (
    osmId: string,
    osmTypeLetter: "W" | "R" | "N",
): Promise<any> => {
    const osmTypeMap: { [key: string]: string } = {
        W: "way",
        R: "relation",
        N: "node",
    };
    const osmType = osmTypeMap[osmTypeLetter];
    const query = `[out:json];${osmType}(${osmId});out geom;`;
    const data =
        (osmTypeLetter === "R" ? await lookupOutline(osmId) : null) ??
        (await getOverpassData(
            query,
            "Loading map data...",
            CacheType.PERMANENT_CACHE,
        ));
    const geo = osmtogeojson(data);
    return {
        ...geo,
        features: geo.features.filter(
            (feature: any) => feature.geometry.type !== "Point",
        ),
    };
};

export const findTentacleLocations = async (
    question: TentacleLocationQuery,
    text: string = "Determining tentacle locations...",
) => {
    const query = `
[out:json][timeout:25];
nwr["${LOCATION_FIRST_TAG[question.locationType]}"="${question.locationType}"](around:${turf.convertLength(
        question.radius,
        question.unit,
        "meters",
    )}, ${question.lat}, ${question.lng});
out center;
    `;
    const data =
        (await lookupAround(
            `["${LOCATION_FIRST_TAG[question.locationType]}"="${question.locationType}"]`,
            question.lat,
            question.lng,
            turf.convertLength(question.radius, question.unit, "miles"),
        )) ?? (await getOverpassData(query, text));
    const elements = data.elements;
    const response: ReturnType<typeof turf.points> & { failed?: boolean } =
        turf.points([]);
    response.failed = data.failed;
    elements.forEach((element: any) => {
        if (!element.tags["name"] && !element.tags["name:en"]) return;
        if (element.lat && element.lon) {
            const name = element.tags["name:en"] ?? element.tags["name"];
            if (
                response.features.find(
                    (feature: any) => feature.properties.name === name,
                )
            )
                return;
            response.features.push(
                turf.point([element.lon, element.lat], { name }),
            );
        }
        if (!element.center || !element.center.lon || !element.center.lat)
            return;
        const name = element.tags["name:en"] ?? element.tags["name"];
        if (
            response.features.find(
                (feature: any) => feature.properties.name === name,
            )
        )
            return;
        response.features.push(
            turf.point([element.center.lon, element.center.lat], { name }),
        );
    });
    return response;
};

export const findAdminBoundary = async (
    latitude: number,
    longitude: number,
    adminLevel: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11,
) => {
    const bundled = await findBundledDivision(latitude, longitude, adminLevel);
    if (bundled) return bundled;

    const downloaded = await lookupBoundary(latitude, longitude, adminLevel);
    if (downloaded !== undefined) return downloaded ?? undefined;

    const query = `
[out:json];
is_in(${latitude}, ${longitude})->.a;
rel(pivot.a)["admin_level"="${adminLevel}"];
out geom;
    `;
    const data = await getOverpassData(query, "Determining matching zone...");
    const geo = osmtogeojson(data);
    return geo.features?.[0];
};

/**
 * The land border of the division at a point. OpenStreetMap divisions also run
 * out to sea, which doesn't count as a border in the game.
 */
export const findLandBorder = async (
    latitude: number,
    longitude: number,
    adminLevel: number,
): Promise<number[][][]> => {
    const bundled = await findBundledBorder(latitude, longitude, adminLevel);
    if (bundled) return bundled;

    const downloaded = await lookupLandBorder(latitude, longitude, adminLevel);
    if (downloaded) return downloaded;

    const query = `
[out:json];
is_in(${latitude}, ${longitude})->.a;
rel(pivot.a)["admin_level"="${adminLevel}"];
way(r)["maritime"!="yes"]["natural"!="coastline"];
out geom;
    `;
    const data = await getOverpassData(query, "Finding the border...");
    return data.elements
        .filter((x: any) => x.type === "way" && x.geometry)
        .map((x: any) => x.geometry.map((p: any) => [p.lon, p.lat]));
};

export const fetchCoastline = async () => {
    const response = await cacheFetch(
        import.meta.env.BASE_URL + "/coastline50.geojson",
        "Fetching coastline data...",
        CacheType.PERMANENT_CACHE,
    );
    const data = await response.json();
    return data;
};

export const trainLineNodeFinder = async (node: string): Promise<number[]> => {
    const nodeId = node.split("/")[1];
    if (!/^\d+$/.test(nodeId)) return []; // A bus stop, not an OSM station
    const downloaded = await lookupTrainLine(parseInt(nodeId));
    if (downloaded) return downloaded;

    const tagQuery = `
[out:json];
node(${nodeId});
wr(bn);
out tags;
`;
    const tagData = await getOverpassData(tagQuery, "Finding train line...");
    const query = `
[out:json];
(
${tagData.elements
    .map((element: any) => {
        if (
            !element.tags.name &&
            !element.tags["name:en"] &&
            !element.tags.network
        )
            return "";
        let query = "";
        if (element.tags.name) query += `wr["name"="${element.tags.name}"];`;
        if (element.tags["name:en"])
            query += `wr["name:en"="${element.tags["name:en"]}"];`;
        if (element.tags["network"])
            query += `wr["network"="${element.tags["network"]}"];`;
        return query;
    })
    .join("\n")}
);
out geom;
`;
    const data = await getOverpassData(query, "Finding train lines...");
    const geoJSON = osmtogeojson(data);
    const nodes: number[] = [];
    geoJSON.features.forEach((feature: any) => {
        if (feature && feature.id && feature.id.startsWith("node")) {
            nodes.push(parseInt(feature.id.split("/")[1]));
        }
    });
    data.elements.forEach((element: any) => {
        if (element && element.type === "node") {
            nodes.push(element.id);
        } else if (element && element.type === "way") {
            nodes.push(...element.nodes);
        }
    });
    const uniqNodes = _.uniq(nodes);
    return uniqNodes;
};

export const findPlacesInZone = async (
    filter: string,
    loadingText?: string,
    searchType:
        | "node"
        | "way"
        | "relation"
        | "nwr"
        | "nw"
        | "wr"
        | "nr"
        | "area" = "nwr",
    outType: "center" | "geom" = "center",
    alternatives: string[] = [],
    timeoutDuration: number = 0,
): Promise<any> => {
    const filters = [filter, ...alternatives];
    const busStops =
        filters.includes(BUS_STOP_FILTER) && (await findBusStops());
    if (busStops) {
        const [next, ...others] = withoutBusStops(filters);
        if (!next) return { elements: busStops };
        const rest = await findPlacesInZone(
            next,
            loadingText,
            searchType,
            outType,
            others,
            timeoutDuration,
        );
        return { ...rest, elements: [...rest.elements, ...busStops] };
    }

    let query = "";
    const $polyGeoJSON = polyGeoJSON.get();
    if ($polyGeoJSON) {
        query = `
[out:json]${timeoutDuration != 0 ? `[timeout:${timeoutDuration}]` : ""};
(
${searchType}${filter}(poly:"${turf
            .getCoords($polyGeoJSON.features)
            .flatMap((polygon) => polygon.geometry.coordinates)
            .flat()
            .map((coord) => [coord[1], coord[0]].join(" "))
            .join(" ")}");
${
    alternatives.length > 0
        ? alternatives
              .map(
                  (alternative) =>
                      `${searchType}${alternative}(poly:"${turf
                          .getCoords($polyGeoJSON.features)
                          .flatMap((polygon) => polygon.geometry.coordinates)
                          .flat()
                          .map((coord) => [coord[1], coord[0]].join(" "))
                          .join(" ")}");`,
              )
              .join("\n")
        : ""
}
);
out ${outType};
`;
    } else {
        const primaryLocation = mapGeoLocation.get();
        const additionalLocations = additionalMapGeoLocations
            .get()
            .filter((entry) => entry.added)
            .map((entry) => entry.location);
        const allLocations = [primaryLocation, ...additionalLocations];
        const relationToAreaBlocks = allLocations
            .map((loc, idx) => {
                const regionVar = `.region${idx}`;
                return `relation(${loc.properties.osm_id});map_to_area->${regionVar};`;
            })
            .join("\n");
        const searchBlocks = allLocations
            .map((_, idx) => {
                const regionVar = `area.region${idx}`;
                const altQueries =
                    alternatives.length > 0
                        ? alternatives
                              .map(
                                  (alt) => `${searchType}${alt}(${regionVar});`,
                              )
                              .join("\n")
                        : "";
                return `
            ${searchType}${filter}(${regionVar});
            ${altQueries}
          `;
            })
            .join("\n");
        query = `
        [out:json]${timeoutDuration !== 0 ? `[timeout:${timeoutDuration}]` : ""};
        ${relationToAreaBlocks}
        (
        ${searchBlocks}
        );
        out ${outType};
        `;
    }
    const data =
        (await lookupInZone([filter, ...alternatives], searchType)) ??
        (await getOverpassData(query, loadingText, CacheType.ZONE_CACHE));
    const subtractedEntries = additionalMapGeoLocations
        .get()
        .filter((e) => !e.added);
    const subtractedPolygons = subtractedEntries.map((entry) => entry.location);
    if (subtractedPolygons.length > 0 && data && data.elements) {
        const turfPolys = await Promise.all(
            subtractedPolygons.map(
                async (location) =>
                    turf.combine(
                        await determineGeoJSON(
                            location.properties.osm_id.toString(),
                            location.properties.osm_type,
                        ),
                    ).features[0],
            ),
        );
        data.elements = data.elements.filter((el: any) => {
            const lon = el.center ? el.center.lon : el.lon;
            const lat = el.center ? el.center.lat : el.lat;
            if (typeof lon !== "number" || typeof lat !== "number")
                return false;
            const pt = turf.point([lon, lat]);
            return !turfPolys.some((poly) =>
                turf.booleanPointInPolygon(pt, poly as any),
            );
        });
    }
    return data;
};

// Only commercial airports have IATA codes
const AIRPORT_FILTER = '["aeroway"="aerodrome"]["iata"]';
const AIRPORT_SEARCH_MILES = [60, 150, 300];

/**
 * The airports in the game area or, as most small areas have none, those in
 * the surrounding region.
 */
export const findAirports = async () => {
    let data: any = await findPlacesInZone(
        AIRPORT_FILTER,
        "Finding airports...",
    );

    const area = mapGeoJSON.get();
    if (area) {
        const [west, south, east, north] = turf.bbox(area);
        const lat = (south + north) / 2;
        const lng = (west + east) / 2;
        const reach = turf.distance([lng, lat], [west, south], {
            units: "miles",
        });

        for (const beyond of AIRPORT_SEARCH_MILES) {
            if (data.failed || data.elements.length > 0) break;
            const miles = reach + beyond;
            data =
                (await lookupAround(AIRPORT_FILTER, lat, lng, miles)) ??
                (await getOverpassData(
                    `[out:json];nwr${AIRPORT_FILTER}(around:${Math.round(turf.convertLength(miles, "miles", "meters"))},${lat},${lng});out center;`,
                    "Finding airports outside the game area...",
                    CacheType.ZONE_CACHE,
                ));
        }
    }

    return _.uniqBy(data.elements as any[], (x) => x.tags.iata).map((x) =>
        turf.point([x.center?.lon ?? x.lon, x.center?.lat ?? x.lat]),
    );
};

export const findPlacesSpecificInZone = async (
    location: `${QuestionSpecificLocation}`,
) => {
    const locations = (
        await findPlacesInZone(
            location,
            `Finding ${
                location === '["brand:wikidata"="Q38076"]'
                    ? "McDonald's"
                    : "7-Elevens"
            }...`,
        )
    ).elements;
    return turf.featureCollection(
        locations.map((x: any) =>
            turf.point([
                x.center ? x.center.lon : x.lon,
                x.center ? x.center.lat : x.lat,
            ]),
        ),
    );
};

export const nearestToQuestion = async (
    question: HomeGameMatchingQuestions | HomeGameMeasuringQuestions,
) => {
    let radius = 30;
    let instances: any = { features: [] };
    while (instances.features.length === 0) {
        if (instances.failed || radius > 600)
            throw new Error("No matching locations found");
        instances = await findTentacleLocations(
            {
                lat: question.lat,
                lng: question.lng,
                radius: radius,
                unit: "miles",
                locationType: question.type,
            },
            "Finding matching locations...",
        );
        radius += 30;
    }
    const questionPoint = turf.point([question.lng, question.lat]);
    return turf.nearestPoint(questionPoint, instances as any);
};

const BOUNDARY_ATTEMPTS = 3;
const BOUNDARY_RETRY_DELAY_MS = 5_000;

// A failed request comes back with no features, so try a few times
const determineBoundaryWithRetry = async (
    location: ReturnType<typeof mapGeoLocation.get>,
) => {
    for (let attempt = 1; ; attempt++) {
        const data = await determineGeoJSON(
            location.properties.osm_id.toString(),
            location.properties.osm_type,
        );
        if (data.features.length > 0 || attempt === BOUNDARY_ATTEMPTS) {
            return data;
        }
        await new Promise((resolve) =>
            setTimeout(resolve, BOUNDARY_RETRY_DELAY_MS),
        );
    }
};

export const determineMapBoundaries = async () => {
    const locations = [
        {
            location: mapGeoLocation.get(),
            added: true,
            base: true,
        },
        ...additionalMapGeoLocations.get(),
    ];

    // One at a time, to go easy on the free servers
    const mapGeoDatum = [];
    const missing: string[] = [];
    for (const { location, added } of locations) {
        const data = await determineBoundaryWithRetry(location);
        if (data.features.length === 0) {
            missing.push(location.properties.name);
        }
        mapGeoDatum.push({ added, data });
    }

    if (missing.length > 0) {
        toast.error(
            `The map is incomplete. Could not load: ${missing.join(", ")}. Reload the page to try again.`,
            { toastId: "missing-boundaries", autoClose: false },
        );
    }

    let mapGeoData = turf.featureCollection([
        safeUnion(
            turf.featureCollection(
                mapGeoDatum
                    .filter((x) => x.added)
                    .flatMap((x) => x.data.features),
            ) as any,
        ),
    ]);

    const differences = mapGeoDatum.filter((x) => !x.added).map((x) => x.data);

    if (differences.length > 0) {
        mapGeoData = turf.featureCollection([
            turf.difference(
                turf.featureCollection([
                    mapGeoData.features[0],
                    ...differences.flatMap((x) => x.features),
                ]),
            )!,
        ]);
    }

    if (turf.coordAll(mapGeoData).length > 10000) {
        turf.simplify(mapGeoData, {
            tolerance: 0.0005,
            highQuality: true,
            mutate: true,
        });
    }

    return turf.combine(mapGeoData) as FeatureCollection<MultiPolygon>;
};
