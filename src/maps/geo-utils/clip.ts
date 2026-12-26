import * as turf from "@turf/turf";

import { safeUnion } from "./operators";

/** The parts of an outline that fall inside the game area */
export const clipToArea = (shape: any, area: any) => {
    const polygons = turf.flatten(area).features as any[];
    const edges = polygons.flatMap(
        (p) => turf.flatten(turf.polygonToLine(p) as any).features as any[],
    );
    const inside = (point: any) =>
        polygons.some((p) => turf.booleanPointInPolygon(point, p));

    const lines = turf
        .flatten(shape)
        .features.flatMap((feature: any) =>
            feature.geometry.type === "Polygon"
                ? (turf.flatten(turf.polygonToLine(feature) as any)
                      .features as any[])
                : feature.geometry.type === "LineString"
                  ? [feature]
                  : [],
        );

    const kept = lines.flatMap((line: any) => {
        // Cut the line wherever it crosses an edge, then keep what's inside
        let pieces = [line];
        for (const edge of edges) {
            pieces = pieces.flatMap((piece) => {
                const split = turf.lineSplit(piece, edge).features;
                return split.length > 0 ? split : [piece];
            });
        }
        return pieces.filter((piece: any) => {
            const half = turf.length(piece) / 2;
            return inside(turf.along(piece, half));
        });
    });

    return turf.featureCollection(kept);
};

const EDGE_MILES = 0.03; // So that borders along the edge of the area count

/** The stretches of some lines that are in the game area, or along its edge */
export const linesInArea = (lines: number[][][], area: any): number[][][] => {
    const within = turf.buffer(safeUnion(area), EDGE_MILES, {
        units: "miles",
    })!;
    const [west, south, east, north] = turf.bbox(within);

    // Borders can have a great many points, so drop the far ones first
    const near: number[][][] = [];
    for (const line of lines) {
        let run: number[][] = [];
        for (let i = 1; i < line.length; i++) {
            const [a, b] = [line[i - 1], line[i]];
            if (
                Math.max(a[0], b[0]) >= west &&
                Math.min(a[0], b[0]) <= east &&
                Math.max(a[1], b[1]) >= south &&
                Math.min(a[1], b[1]) <= north
            ) {
                if (run.length === 0) run.push(a);
                run.push(b);
            } else if (run.length > 0) {
                near.push(run);
                run = [];
            }
        }
        if (run.length > 0) near.push(run);
    }
    if (near.length === 0) return [];

    return clipToArea(turf.multiLineString(near), within).features.map(
        (x: any) => x.geometry.coordinates,
    );
};
