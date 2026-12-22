import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

test("the bundled bus stops are unique, named and inside their bounds", () => {
    const { bounds, stops } = JSON.parse(
        readFileSync("public/bus-stops-harrogate.json", "utf8"),
    );
    const [south, west, north, east] = bounds;

    expect(new Set(stops.map((x: any) => x[0])).size).toBe(stops.length);
    for (const [, name, lng, lat] of stops) {
        expect(name).toBeTruthy();
        expect(lat >= south && lat <= north).toBe(true);
        expect(lng >= west && lng <= east).toBe(true);
    }
    // Two unmarked stops that OpenStreetMap doesn't have
    expect(stops.filter((x: any) => x[1] === "Fairways Drive")).toHaveLength(2);
});
