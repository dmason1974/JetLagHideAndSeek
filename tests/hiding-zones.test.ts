import * as turf from "@turf/turf";
import { expect, test } from "vitest";

import { matchesStationSearch, unionInPairs } from "@/maps/geo-utils";

test("merges any number of zones, including none", () => {
    const zones = [0, 0.5, 1, 5, 9].map((x) =>
        turf.circle([x, 54], 30, { steps: 32 }),
    );

    expect(unionInPairs([])).toBeNull();
    expect(unionInPairs([zones[0]])).toBe(zones[0]);
    expect(turf.area(unionInPairs(zones)!)).toBeCloseTo(
        turf.area(turf.union(turf.featureCollection(zones))!),
        -3,
    );
});

test("finds stations by the words in their name", () => {
    const station = turf.point([-1.5, 54], { name: "K'Boro York Place" });

    expect(matchesStationSearch(station, "")).toBe(true);
    expect(matchesStationSearch(station, "york kboro ")).toBe(true);
    expect(matchesStationSearch(station, "york road")).toBe(false);
});
