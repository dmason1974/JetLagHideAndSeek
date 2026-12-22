import { describe, expect, test } from "vitest";

import {
    circleInBounds,
    covers,
    elementInArea,
    landLines,
    matchesTags,
    nodesOnLines,
    parseFilter,
} from "@/maps/api/gamepack";

const square = {
    type: "Feature",
    properties: {},
    geometry: {
        type: "Polygon",
        coordinates: [
            [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 1],
                [0, 0],
            ],
        ],
    },
};

describe("filters", () => {
    test("reads each form the app uses", () => {
        expect(parseFilter('["aeroway"="aerodrome"]["iata"]')).toEqual([
            { key: "aeroway", op: "=", value: "aerodrome" },
            { key: "iata" },
        ]);
        expect(parseFilter("[railway=station][subway!=yes]")).toEqual([
            { key: "railway", op: "=", value: "station" },
            { key: "subway", op: "!=", value: "yes" },
        ]);
        expect(
            parseFilter('[place=city]["population"~"^[1-9]+[0-9]{6}$"]')![1],
        ).toEqual({ key: "population", op: "~", value: "^[1-9]+[0-9]{6}$" });
        expect(parseFilter('[admin_level=8]["name:en"~"^A.+"]')).toHaveLength(
            2,
        );
        expect(parseFilter("nonsense")).toBeNull();
    });

    test("matches tags", () => {
        const wanted = parseFilter("[railway=station][subway!=yes]")!;
        expect(matchesTags({ railway: "station" }, wanted)).toBe(true);
        expect(matchesTags({ railway: "station", subway: "yes" }, wanted)).toBe(
            false,
        );
        expect(matchesTags({}, wanted)).toBe(false);
    });

    test("a broad download covers a narrower search, not the reverse", () => {
        const broad = parseFilter("[railway=station]")!;
        const narrow = parseFilter("[railway=station][subway=yes]")!;
        expect(covers(broad, narrow)).toBe(true);
        expect(covers(narrow, broad)).toBe(false);
    });
});

test("only answers for circles that were wholly downloaded", () => {
    expect(circleInBounds(54, -1.5, 30, [53, -3, 55, 0])).toBe(true);
    expect(circleInBounds(54, -1.5, 90, [53, -3, 55, 0])).toBe(false);
});

test("limits places to the game area", () => {
    expect(elementInArea({ lat: 0.5, lon: 0.5 }, square)).toBe(true);
    expect(elementInArea({ center: { lat: 2, lon: 2 } }, square)).toBe(false);
    expect(
        elementInArea(
            {
                type: "way",
                geometry: [
                    { lat: 2, lon: 2 },
                    { lat: 0.5, lon: 0.5 },
                ],
            },
            square,
        ),
    ).toBe(true);
});

test("follows a train line from a station", () => {
    const elements = [
        { type: "way", nodes: [1, 2], tags: { name: "Harrogate Line" } },
        { type: "way", nodes: [3, 4], tags: { name: "Harrogate Line" } },
        { type: "way", nodes: [5], tags: { name: "Other Line" } },
    ];
    expect(nodesOnLines(elements, 1)).toEqual([1, 2, 3, 4]);
    expect(nodesOnLines(elements, 9)).toEqual([]);
});

test("leaves sea boundaries out of a border", () => {
    const geometry = [
        { lat: 0, lon: 0 },
        { lat: 1, lon: 1 },
    ];
    const relation = {
        members: [
            { type: "way", ref: 1, geometry },
            { type: "way", ref: 2, geometry },
            { type: "node", ref: 3 },
        ],
    };
    expect(landLines(relation, new Set([2]))).toEqual([
        [
            [0, 0],
            [1, 1],
        ],
    ]);
});
