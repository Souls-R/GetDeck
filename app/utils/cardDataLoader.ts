import { fetchTextWithStallTimeout, isPageHidden, isTransientStreamError, waitUntilPageVisible } from './browserSafe';

export interface CardDataEntry {
    id: number;
    name: string;
}

const CARD_DATA_PATH = '/card_data.json';
const CACHE_NAME = 'getdeck-card-data-v1';

let rawTextCache: string | null = null;
let rawTextPromise: Promise<string> | null = null;
let entriesCache: CardDataEntry[] | null = null;
let entriesMapCache: Map<number, CardDataEntry> | null = null;

async function bestEffort<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try {
        return await operation();
    } catch {
        return undefined;
    }
}

/**
 * Network-first card database loader (freshness prioritized).
 * Uses TTFB (15s) + stream stall (20s) timeouts with no total-duration cap so slow
 * domestic Vercel connections finish cleanly; falls back to Cache API only on error/stall.
 */
export async function loadCardDataRawText(): Promise<string> {
    if (rawTextCache) return rawTextCache;
    if (rawTextPromise) return rawTextPromise;

    rawTextPromise = (async () => {
        const cache = await bestEffort(() => caches.open(CACHE_NAME));
        let lastError: unknown = null;

        for (let attempt = 0; attempt < 3; attempt++) {
            let hiddenDuringAttempt = isPageHidden();
            const onVis = () => {
                if (isPageHidden()) hiddenDuringAttempt = true;
            };
            const hasDocListener = typeof document !== 'undefined' && typeof document.addEventListener === 'function';
            if (attempt > 0) {
                await waitUntilPageVisible();
                await new Promise((r) => setTimeout(r, attempt === 1 ? 200 : 600));
                hiddenDuringAttempt = isPageHidden();
            }
            if (hasDocListener) {
                document.addEventListener('visibilitychange', onVis);
            }
            try {
                const text = await fetchTextWithStallTimeout(CARD_DATA_PATH, {
                    connectTimeoutMs: 15_000,
                    stallTimeoutMs: 20_000,
                });
                if (!text.trimStart().startsWith('[')) {
                    throw new Error('Invalid card database payload');
                }
                rawTextCache = text;
                if (cache) {
                    await bestEffort(() =>
                        cache.put(CARD_DATA_PATH, new Response(text, { headers: { 'content-type': 'application/json' } })),
                    );
                }
                return text;
            } catch (error) {
                lastError = error;
                if (!hiddenDuringAttempt && !isTransientStreamError(error)) {
                    break;
                }
            } finally {
                if (hasDocListener) {
                    document.removeEventListener('visibilitychange', onVis);
                }
            }
        }

        const cachedText = await bestEffort(async () => {
            const resp = await cache?.match(CARD_DATA_PATH);
            if (!resp) return undefined;
            const text = await resp.text();
            return text.trimStart().startsWith('[') ? text : undefined;
        });
        if (cachedText) {
            rawTextCache = cachedText;
            return cachedText;
        }
        throw lastError instanceof Error ? lastError : new Error('Failed to load card database');
    })().catch((error) => {
        rawTextPromise = null;
        throw error;
    });

    return rawTextPromise;
}

export async function loadCardDataEntries(): Promise<CardDataEntry[]> {
    if (entriesCache) return entriesCache;
    const rawText = await loadCardDataRawText();
    entriesCache = JSON.parse(rawText) as CardDataEntry[];
    return entriesCache;
}

export async function loadCardDataMap(): Promise<Map<number, CardDataEntry>> {
    if (entriesMapCache) return entriesMapCache;
    const entries = await loadCardDataEntries();
    const map = new Map<number, CardDataEntry>();
    for (const entry of entries) {
        map.set(entry.id, entry);
    }
    entriesMapCache = map;
    return map;
}
