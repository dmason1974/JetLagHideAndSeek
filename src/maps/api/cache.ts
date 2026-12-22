import _ from "lodash";
import { toast } from "react-toastify";

import { CacheType } from "./types";

const determineQuestionCache = _.memoize(() => caches.open(CacheType.CACHE));
const determineZoneCache = _.memoize(() => caches.open(CacheType.ZONE_CACHE));
const determinePermanentCache = _.memoize(() =>
    caches.open(CacheType.PERMANENT_CACHE),
);

const inFlightFetches = new Map<string, Promise<Response>>();

export const determineCache = async (cacheType: CacheType) => {
    switch (cacheType) {
        case CacheType.CACHE:
            return await determineQuestionCache();
        case CacheType.ZONE_CACHE:
            return await determineZoneCache();
        case CacheType.PERMANENT_CACHE:
            return await determinePermanentCache();
    }
};

export const cacheFetch = async (
    url: string,
    loadingText?: string,
    cacheType: CacheType = CacheType.CACHE,
    {
        isValid = async (response: Response) => response.ok,
        timeoutMs,
    }: {
        /** Only responses passing this are cached or served from the cache */
        isValid?: (response: Response) => Promise<boolean>;
        timeoutMs?: number;
    } = {},
) => {
    const request = () =>
        fetch(
            url,
            timeoutMs
                ? { signal: AbortSignal.timeout(timeoutMs) }
                : undefined,
        );

    let cache: Cache;
    try {
        cache = await determineCache(cacheType);
    } catch (e) {
        console.log(e); // Probably a caches not supported error

        return request();
    }

    const cachedResponse = await cache.match(url);
    if (cachedResponse) {
        if (await isValid(cachedResponse.clone())) {
            return cachedResponse.clone();
        }
        await cache.delete(url);
    }

    const inflightKey = `${cacheType}:${url}`;
    const existingFetch = inFlightFetches.get(inflightKey);
    if (existingFetch) {
        const response = await existingFetch;
        return response.clone();
    }

    const fetchAndMaybeCache = async () => {
        const response = await request();
        try {
            if (await isValid(response.clone())) {
                await cache.put(url, response.clone());
            } else {
                await cache.delete(url);
            }
        } catch (e) {
            console.log(e); // e.g. storage quota exceeded
        }
        return response;
    };

    const fetchPromise = fetchAndMaybeCache();
    inFlightFetches.set(inflightKey, fetchPromise);

    try {
        const response = await (loadingText
            ? toast.promise(fetchPromise, {
                  pending: loadingText,
              })
            : fetchPromise);

        return response.clone();
    } finally {
        inFlightFetches.delete(inflightKey);
    }
};

export const clearCache = async (cacheType: CacheType = CacheType.CACHE) => {
    try {
        const cache = await determineCache(cacheType);
        await cache.keys().then((keys) => {
            keys.forEach((key) => {
                cache.delete(key);
            });
        });
    } catch (e) {
        console.log(e); // Probably a caches not supported error
    }
};
