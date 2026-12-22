import * as turf from "@turf/turf";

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

/**
 * The stretches of some lines that can affect a measurement in the game area.
 *
 * Every place in the area is at most `reach` from the seeker, so if it is
 * nearer to the lines than the seeker is, then it is nearer to a stretch that
 * is within `reach` of the seeker's own distance.
 */
export const relevantLines = (
    lines: number[][][],
    lat: number,
    lng: number,
    area: any,
): number[][][] => {
    const seeker = [lng, lat];
    const miles = (a: number[], b: number[]) =>
        turf.distance(a, b, { units: "miles" });
    const [west, south, east, north] = turf.bbox(area);
    const reach = Math.max(
        ...[west, east].flatMap((x) =>
            [south, north].map((y) => miles(seeker, [x, y])),
        ),
    );

    const distances = lines.map((line) => line.map((p) => miles(seeker, p)));
    let nearest = Infinity;
    for (const line of distances) {
        for (const distance of line) nearest = Math.min(nearest, distance);
    }
    // Allow for the difference between a sphere and the real earth
    const limit = (nearest + reach) * 1.01;

    const kept: number[][][] = [];
    lines.forEach((line, i) => {
        let run: number[][] = [];
        for (let j = 1; j < line.length; j++) {
            // No point of a piece is nearer than this
            const closest =
                (distances[i][j - 1] +
                    distances[i][j] -
                    miles(line[j - 1], line[j])) /
                2;
            if (closest <= limit) {
                if (run.length === 0) run.push(line[j - 1]);
                run.push(line[j]);
            } else if (run.length > 0) {
                kept.push(run);
                run = [];
            }
        }
        if (run.length > 0) kept.push(run);
    });
    return kept;
};
