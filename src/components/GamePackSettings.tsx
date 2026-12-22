import { useStore } from "@nanostores/react";
import { useEffect } from "react";

import {
    downloadGamePack,
    packStatus,
    refreshPackStatus,
    removeGamePack,
} from "@/maps/api/gamepack-download";

import { Button } from "./ui/button";
import { Label } from "./ui/label";

export const GamePackSettings = () => {
    const { builtIn, busy, message } = useStore(packStatus);

    useEffect(() => {
        refreshPackStatus();
    }, []);

    return (
        <div className="flex flex-col items-center gap-2">
            <Label>Offline Game Data</Label>
            {!builtIn && (
                <div className="flex flex-row gap-4">
                    <Button onClick={downloadGamePack} disabled={busy}>
                        Download game area
                    </Button>
                    <Button onClick={removeGamePack} disabled={busy}>
                        Remove
                    </Button>
                </div>
            )}
            <p className="text-xs text-center" role="status">
                {message}
            </p>
            {!builtIn && (
                <p className="text-xs text-gray-500 text-center">
                    Do this on each device before the game. It doesn&apos;t
                    include the background map images.
                </p>
            )}
        </div>
    );
};
