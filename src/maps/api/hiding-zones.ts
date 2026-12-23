import osmtogeojson from "osmtogeojson";

import {
    customStations,
    displayHidingZonesOptions,
    hidingRadius,
    hidingRadiusUnits,
    includeDefaultStations,
    mergeDuplicates,
    useCustomStations,
} from "@/lib/context";
import { mergeDuplicateStation } from "@/maps/geo-utils";

import { normalizeToStationFeatures } from "./importers";
import { findPlacesInZone } from "./overpass";
import type { StationPlace } from "./types";

/** Every station or stop with a hiding zone, whatever the questions rule out */
export const findHidingZonePlaces = async (): Promise<StationPlace[]> => {
    const options = displayHidingZonesOptions.get();
    const useCustom = useCustomStations.get();
    const includeDefault = includeDefaultStations.get();
    let places: StationPlace[] = [];

    if (useCustom && !includeDefault) {
        // Custom only
        places = normalizeToStationFeatures(customStations.get()).features.map(
            (f) => ({
                type: "Feature",
                geometry: f.geometry,
                properties: {
                    id:
                        f.properties?.id ||
                        `${(f.geometry as any).coordinates[1]},${(f.geometry as any).coordinates[0]}`,
                    name: f.properties?.name,
                },
            }),
        );
    } else {
        // Fetch default, optionally merge custom
        // @ts-expect-error osmtogeojson always defines properties with an "id" string
        places = osmtogeojson(
            await findPlacesInZone(
                options[0],
                "Finding stations. This may take a while. Do not press any buttons while this is processing. Don't worry, it will be cached.",
                "nwr",
                "center",
                options.slice(1),
            ),
        ).features;

        if (useCustom && customStations.get().length > 0 && includeDefault) {
            const customFeatures = normalizeToStationFeatures(
                customStations.get(),
            ).features.map(
                (f) =>
                    ({
                        type: "Feature",
                        geometry: f.geometry,
                        properties: {
                            id:
                                f.properties?.id ||
                                `${f.geometry.coordinates[1]},${f.geometry.coordinates[0]}`,
                            name: f.properties?.name,
                        },
                    }) as StationPlace,
            );
            const seen = new Set<string>();
            const merged: StationPlace[] = [];
            const add = (feat: StationPlace) => {
                const id = feat.properties.id as string | undefined;
                const key =
                    id && id.includes("/")
                        ? `id:${id}`
                        : `pt:${feat.geometry.coordinates[1]},${feat.geometry.coordinates[0]}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    merged.push(feat);
                }
            };
            places.forEach(add);
            customFeatures.forEach(add);
            places = merged;
        }
    }

    // merge duplicate stations if selected
    if (mergeDuplicates.get()) {
        places = await mergeDuplicateStation(
            places,
            hidingRadius.get(),
            hidingRadiusUnits.get(),
        );
    }

    return places;
};

const RAIL_STOPS = ["station", "halt", "stop", "tram_stop"];

/** Those that trains or trams stop at. All of them if the map doesn't say. */
export const onlyRailStops = (places: StationPlace[]) => {
    const rail = places.filter((x) =>
        RAIL_STOPS.includes((x.properties as any).railway),
    );
    return rail.length > 0 ? rail : places;
};
