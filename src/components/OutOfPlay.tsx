import { useStore } from "@nanostores/react";
import * as React from "react";

import { mapGeoJSON } from "@/lib/context";
import { isAreaBundled } from "@/maps/api/gamepack";

/**
 * Whether the game area has none of what a question is about. Only where the
 * app ships data, as elsewhere a failed search would look the same.
 */
export const useOutOfPlay = <T extends { lat: number; lng: number }>(
    data: T,
    check: (question: T) => Promise<boolean>,
) => {
    const area = useStore(mapGeoJSON);
    const [outOfPlay, setOutOfPlay] = React.useState(false);
    const key = JSON.stringify([
        (data as any).type,
        data.lat,
        data.lng,
        (data as any).cat?.adminLevel,
    ]);

    React.useEffect(() => {
        let current = true;
        const run = async () => {
            const result = !!area && isAreaBundled() && (await check(data));
            if (current) setOutOfPlay(result);
        };
        run().catch((e) => {
            console.log(e);
            if (current) setOutOfPlay(false);
        });
        return () => {
            current = false;
        };
    }, [area, key]);

    return outOfPlay;
};

export const OutOfPlayNotice = () => (
    <p className="p-2 text-center text-orange-500">
        There are none inside the map, so this question can&apos;t be used.
    </p>
);
