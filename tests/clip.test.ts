import * as turf from "@turf/turf";
import { expect, test } from "vitest";

import { clipToArea } from "@/maps/geo-utils/clip";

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
