import { readFileSync } from "node:fs";

import * as turf from "@turf/turf";
import { expect, test, vi } from "vitest";

import { mapGeoJSON } from "@/lib/context";
import {
    lookupBoundary,
    lookupLandBorder,
    lookupLinesAround,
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

test("finds the nearest 125 mph track outside the game area", async () => {
    const miles = async (lat: number, lng: number) => {
        const lines = await lookupLinesAround("[highspeed=yes]", lat, lng);
        return Math.min(
            ...lines!.map((line) =>
                turf.pointToLineDistance([lng, lat], turf.lineString(line), {
                    units: "miles",
                }),
            ),
        );
    };

    expect(await miles(53.9933, -1.5376)).toBeCloseTo(14.2, 0); // Harrogate
    expect(await miles(54.0088, -1.4706)).toBeCloseTo(11.3, 0); // Knaresborough
    expect(await miles(53.9594, -1.5335)).toBeCloseTo(14.9, 0); // Pannal
});

test("only counts mountains of 600 m or more", async () => {
    const { elements } = (await lookupPlaces("peak"))!;
    const nearest = (lat: number, lng: number) =>
        turf.nearestPoint(
            [lng, lat],
            turf.featureCollection(
                elements.map((x) => turf.point([x.lon, x.lat], x.tags)),
            ),
        ).properties.name;

    expect(elements.some((x) => x.tags?.name === "Harlow Hill")).toBe(false);
    expect(nearest(53.9594, -1.5335)).toBe("Great Whernside"); // Pannal
    expect(nearest(54.0088, -1.4706)).toBe("Little Whernside"); // Knaresborough
});

test("names the places that distant questions are about", async () => {
    const names = async (location: string) =>
        (await lookupPlaces(location))!.elements.map((x) => x.tags.name);

    expect(await names("zoo")).toEqual(["Yorkshire Wildlife Park"]);
    expect(await names("aquarium")).toEqual(["The Deep"]);
    expect(await names("theme_park")).toEqual(["Lightwater Valley"]);
    expect(await names("hospital")).not.toContain("Vida Grange");
    expect(await names("golf_course")).toContain("Rudding Park Golf Course");
    expect(
        (await names("park")).filter((x) => x.includes("Two Hundred Acre")),
    ).toEqual([]);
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
