import { readFileSync } from "node:fs";

import * as turf from "@turf/turf";
import { expect, test, vi } from "vitest";

import { mapGeoJSON } from "@/lib/context";
import {
    hasNoPlaces,
    lookupBoundary,
    lookupLandBorder,
    lookupPlaces,
    lookupRailStations,
    lookupTrainLine,
} from "@/maps/api/gamepack";

test("finds the land border in the data that ships with the app", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
        const name = url.split("/").pop()!.split("?")[0];
        return new Response(readFileSync(`public/${name}`, "utf8"));
    });
    mapGeoJSON.set(
        JSON.parse(readFileSync("public/wards-harrogate.geojson", "utf8")),
    );
    const [lat, lng] = [53.9933, -1.5376];

    // Harrogate has no division at level 3
    expect(await lookupBoundary(lat, lng, 3)).toBeNull();
    expect(await lookupLandBorder(lat, lng, 3)).toEqual([]);

    // The United Kingdom's is with Ireland, not in the North Sea. Looked up
    // twice, as the first time used to spoil the data for the next.
    for (let i = 0; i < 2; i++) {
        const lines = await lookupLandBorder(lat, lng, 2);
        const nearest = Math.min(
            ...lines!
                .flat()
                .map((p) => turf.distance([lng, lat], p, { units: "miles" })),
        );
        expect(nearest).toBeGreaterThan(190);
        expect(nearest).toBeLessThan(197);
    }
});

test("only counts places in the game area", async () => {
    const names = async (location: string) =>
        (await lookupPlaces(location))!.elements.map((x) => x.tags.name);

    for (const none of ["zoo", "aquarium", "theme_park", "consulate", "peak"]) {
        expect(await names(none)).toEqual([]);
        expect(await hasNoPlaces(none)).toBe(true);
    }
    expect(await names("hospital")).toHaveLength(3);
    expect(await names("hospital")).not.toContain("Vida Grange");
    expect((await names("golf_course")).sort()).toEqual([
        "Harrogate Golf Club",
        "Knaresborough Golf Club",
        "Oakdale Golf Club",
        "Pannal Golf Club",
    ]);
    expect(await names("park")).toContain("The Stray");
});

test("has every station on the Harrogate line", async () => {
    const stations = (await lookupRailStations())!.map((x) => x.id);
    expect(stations).toHaveLength(5);
    for (const id of stations) {
        expect(await lookupTrainLine(id)).toEqual(
            expect.arrayContaining(stations),
        );
    }
});
