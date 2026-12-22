import { readFileSync } from "node:fs";

import * as turf from "@turf/turf";
import { expect, test } from "vitest";

import { landLines } from "@/maps/api/gamepack";
import { clipToArea, relevantLines } from "@/maps/geo-utils/clip";

const area = turf.featureCollection([
    turf.polygon([
        [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
        ],
    ]),
]);

test("trims an outline to the game area", () => {
    // A box that only its left side crosses the area
    const box = turf.lineString([
        [0.5, -1],
        [0.5, 2],
        [3, 2],
        [3, -1],
        [0.5, -1],
    ]);
    const clipped = clipToArea(box, area);

    expect(clipped.features).toHaveLength(1);
    const [west, south, east, north] = turf.bbox(clipped);
    expect([west, south, east, north].map((x) => Math.round(x * 10))).toEqual([
        5, 0, 5, 10,
    ]);
});

test("keeps every stretch of border that can affect an answer", () => {
    const read = (name: string) =>
        JSON.parse(readFileSync(`public/${name}`, "utf8"));
    const wards = read("wards-harrogate.geojson");
    const points = turf.coordAll(wards);
    const pack = read("game-pack-harrogate.json").parts;
    const linesOf = (level: number, name: string) =>
        landLines(
            pack[`boundary-v2-${level}`].elements.find(
                (x: any) => x.tags?.name === name,
            ),
            new Set(
                pack[`boundary-v2-${level}`].elements
                    .filter((x: any) => x.type === "way")
                    .map((x: any) => x.id),
            ),
        );
    const nearest = (lines: number[][][], p: number[]) =>
        Math.min(...lines.flat().map((q) => turf.distance(p, q)));

    for (const lines of [
        linesOf(2, "United Kingdom"),
        linesOf(5, "York and North Yorkshire"),
    ]) {
        const [lng, lat] = [-1.5376, 53.9933];
        const kept = relevantLines(lines, lat, lng, wards);
        expect(kept.flat().length).toBeLessThan(lines.flat().length);

        const seeker = nearest(lines, [lng, lat]);
        expect(nearest(kept, [lng, lat])).toBe(seeker);
        for (let i = 0; i < points.length; i += 25) {
            const full = nearest(lines, points[i]);
            if (full < seeker) expect(nearest(kept, points[i])).toBe(full);
        }
    }
});
