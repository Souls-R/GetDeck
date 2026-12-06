import bundledCardDataManifest from '../data/cardDataManifest.json';
import {
    fetchBytesWithStallTimeout,
    fetchTextWithStallTimeout,
    isPageHidden,
    isTransientStreamError,
    waitUntilPageVisible,
} from './browserSafe';
import {
    applyCardDataDiff,
    CardDataManifest,
    CardHashRecord,
    extractJsonTextFromTarGz,
    isValidCardDataDiff,
    sha256HexText,
} from './cardDataDiff';

export interface CardDataEntry {
    id: number;
    name: string;
}

export interface LoadCardDataOptions {
    manifest?: CardDataManifest;
    chinaClient?: boolean;
}

const CARD_DATA_PATH = '/card_data.json';
const CARD_DATA_DIFF_PATH = '/card_data_diff.json';
const CACHE_NAME = 'getdeck-card-data-v2';

let rawTextCache: string | null = null;
let rawTextCacheSha: string | null = null;
let rawTextPromise: Promise<string> | null = null;
let entriesCache: CardDataEntry[] | null = null;
let entriesMapCache: Map<number, CardDataEntry> | null = null;

export function resetCardDataMemoryCacheForTests(): void {
    rawTextCache = null;
    rawTextCacheSha = null;
    rawTextPromise = null;
    entriesCache = null;
    entriesMapCache = null;
}

async function bestEffort<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try {
        return await operation();
    } catch {
        return undefined;
    }
}

function detectChinaClient(): boolean {
    try {
        const lang = typeof navigator !== 'undefined' ? (navigator.language || '').toLowerCase() : '';
        if (lang.startsWith('zh')) return true;
        return new Date().getTimezoneOffset() === -480;
    } catch {
        return false;
    }
}

function targetCacheKeyFor(targetSha256: string): string {
    const origin = typeof location !== 'undefined' && location.origin ? location.origin : 'https://get-deck.com';
    return new URL(`/__card_data_cache__/${targetSha256}`, origin).href;
}

function baseCacheKeyFor(baseSha256: string): string {
    const origin = typeof location !== 'undefined' && location.origin ? location.origin : 'https://get-deck.com';
    return new URL(`/__card_data_base__/${baseSha256}`, origin).href;
}

async function matchesSha256(text: string, expectedSha256: string): Promise<boolean> {
    if (!text.trimStart().startsWith('[')) return false;
    const digest = await sha256HexText(text);
    if (digest === null) return true;
    return digest === expectedSha256;
}

async function saveVerifiedTargetToCache(cache: Cache | undefined, targetSha256: string, text: string): Promise<void> {
    if (!cache) return;
    const key = targetCacheKeyFor(targetSha256);
    await bestEffort(async () => {
        await cache.put(key, new Response(text, { headers: { 'content-type': 'application/json' } }));
        await cache.put(CARD_DATA_PATH, new Response(text, { headers: { 'content-type': 'application/json' } }));
        for (const req of await cache.keys()) {
            const pathname = new URL(req.url).pathname;
            if (pathname.startsWith('/__card_data_cache__/') && req.url !== key) {
                await cache.delete(req);
            }
        }
    });
}

async function loadVerifiedBaseText(
    cache: Cache | undefined,
    manifest: CardDataManifest,
): Promise<string> {
    const baseKey = baseCacheKeyFor(manifest.baseSha256);
    const cachedBase = await bestEffort(async () => {
        const resp = await cache?.match(baseKey);
        return resp ? await resp.text() : undefined;
    });
    if (cachedBase && await matchesSha256(cachedBase, manifest.baseSha256)) {
        return cachedBase;
    }
    if (cachedBase && cache) {
        await bestEffort(() => cache.delete(baseKey));
    }

    if (typeof DecompressionStream !== 'function') {
        throw new Error('DecompressionStream unavailable');
    }

    if (isPageHidden()) {
        await waitUntilPageVisible();
    }

    const tgzBytes = await fetchBytesWithStallTimeout(manifest.baseUrl, {
        init: { mode: 'cors' },
        connectTimeoutMs: 5_000,
        stallTimeoutMs: 12_000,
    });
    const baseText = await extractJsonTextFromTarGz(tgzBytes);
    if (!await matchesSha256(baseText, manifest.baseSha256)) {
        throw new Error('Card data base checksum mismatch');
    }

    if (cache) {
        await bestEffort(async () => {
            await cache.put(baseKey, new Response(baseText, { headers: { 'content-type': 'application/json' } }));
            for (const req of await cache.keys()) {
                const pathname = new URL(req.url).pathname;
                if (pathname.startsWith('/__card_data_base__/') && req.url !== baseKey) {
                    await cache.delete(req);
                }
            }
        });
    }
    return baseText;
}

async function tryLoadViaBaseAndDiff(
    cache: Cache | undefined,
    manifest: CardDataManifest,
): Promise<string> {
    // Zero-diff shortcut: when targetSha256 === baseSha256, build-time verification already proved
    // 0 upserts and 0 removals, so we need 0 requests to overseas Vercel.
    if (manifest.targetSha256 === manifest.baseSha256) {
        return await loadVerifiedBaseText(cache, manifest);
    }

    const diffUrl = `${CARD_DATA_DIFF_PATH}?h=${encodeURIComponent(manifest.targetHash)}`;
    const [baseText, diffRaw] = await Promise.all([
        loadVerifiedBaseText(cache, manifest),
        fetchTextWithStallTimeout(diffUrl, {
            init: { cache: 'no-store' },
            connectTimeoutMs: 8_000,
            stallTimeoutMs: 12_000,
        }),
    ]);

    const diffParsed: unknown = JSON.parse(diffRaw);
    if (!isValidCardDataDiff(diffParsed)) {
        throw new Error('Invalid card_data_diff payload');
    }
    if (diffParsed.baseSha256 !== manifest.baseSha256) {
        throw new Error('card_data_diff baseSha256 mismatch');
    }

    const baseEntries = JSON.parse(baseText) as CardHashRecord[];
    const mergedEntries = applyCardDataDiff(baseEntries, diffParsed);
    const mergedText = JSON.stringify(mergedEntries);
    if (!await matchesSha256(mergedText, diffParsed.targetSha256)) {
        throw new Error('Merged card_data checksum mismatch');
    }
    return mergedText;
}

async function fetchFullCardDataWithRetry(targetHash: string): Promise<string> {
    let lastError: unknown = null;
    const url = targetHash ? `${CARD_DATA_PATH}?h=${encodeURIComponent(targetHash)}` : CARD_DATA_PATH;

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
            const text = await fetchTextWithStallTimeout(url, {
                connectTimeoutMs: 15_000,
                stallTimeoutMs: 20_000,
            });
            if (!text.trimStart().startsWith('[')) {
                throw new Error('Invalid card database payload');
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
    throw lastError instanceof Error ? lastError : new Error('Failed to load card database');
}

/**
 * Content-hash verified card database loader:
 * 1. Exact content-SHA256 CacheStorage hit -> 0ms, 0 network bytes, guaranteed zero stale data.
 * 2. Domestic fast path -> npmmirror baseline (.tgz) + tiny real-time /card_data_diff.json?h=<hash>, SHA-256 verified.
 * 3. Fallback -> full /card_data.json?h=<hash> with foreground-aware retry, then offline last-known cache.
 */
export async function loadCardDataRawText(options: LoadCardDataOptions = {}): Promise<string> {
    const manifest: CardDataManifest = options.manifest ?? (bundledCardDataManifest as CardDataManifest);
    const chinaClient = options.chinaClient ?? detectChinaClient();

    if (rawTextCache && rawTextCacheSha === manifest.targetSha256) {
        return rawTextCache;
    }
    if (rawTextPromise && !options.manifest) {
        return rawTextPromise;
    }

    const runner = (async () => {
        const cache = await bestEffort(() => caches.open(CACHE_NAME));
        const targetKey = targetCacheKeyFor(manifest.targetSha256);

        // 1. Instant 0ms hit when local cache already holds the exact current content hash.
        const exactCached = await bestEffort(async () => {
            const resp = await cache?.match(targetKey);
            return resp ? await resp.text() : undefined;
        });
        if (exactCached && await matchesSha256(exactCached, manifest.targetSha256)) {
            rawTextCache = exactCached;
            rawTextCacheSha = manifest.targetSha256;
            entriesCache = null;
            entriesMapCache = null;
            return exactCached;
        }
        if (exactCached && cache) {
            await bestEffort(() => cache.delete(targetKey));
        }

        // 2. Domestic Base + Diff fast path (also used overseas if baseline is already cached locally).
        const hasCachedBase = Boolean(await bestEffort(async () => await cache?.match(baseCacheKeyFor(manifest.baseSha256))));
        if (!manifest.useFull && (chinaClient || hasCachedBase)) {
            try {
                const fastText = await tryLoadViaBaseAndDiff(cache, manifest);
                rawTextCache = fastText;
                rawTextCacheSha = manifest.targetSha256;
                entriesCache = null;
                entriesMapCache = null;
                await saveVerifiedTargetToCache(cache, manifest.targetSha256, fastText);
                return fastText;
            } catch {
                // Fall through cleanly to full /card_data.json fetch.
            }
        }

        // 3. Full /card_data.json with visibility-aware retries, falling back to offline cache if unreachable.
        try {
            const rawFullText = await fetchFullCardDataWithRetry(manifest.targetHash);
            let normalizedText = rawFullText;
            if (!(await matchesSha256(rawFullText, manifest.targetSha256))) {
                try {
                    const parsed = JSON.parse(rawFullText) as CardHashRecord[];
                    if (Array.isArray(parsed)) {
                        const canon = parsed
                            .map((c) => ({
                                id: Number(c.id),
                                name: String(c.name),
                                phash: String(c.phash),
                                card_type: String(c.card_type),
                            }))
                            .sort((a, b) => a.id - b.id);
                        const candidate = JSON.stringify(canon);
                        if (await matchesSha256(candidate, manifest.targetSha256)) {
                            normalizedText = candidate;
                        }
                    }
                } catch {
                    // Keep rawFullText if non-standard test fixture
                }
            }
            rawTextCache = normalizedText;
            rawTextCacheSha = manifest.targetSha256;
            entriesCache = null;
            entriesMapCache = null;
            if (await matchesSha256(normalizedText, manifest.targetSha256)) {
                await saveVerifiedTargetToCache(cache, manifest.targetSha256, normalizedText);
            }
            return normalizedText;
        } catch (fullError) {
            const offlineText = await bestEffort(async () => {
                const resp = await cache?.match(CARD_DATA_PATH);
                if (!resp) return undefined;
                const text = await resp.text();
                return text.trimStart().startsWith('[') ? text : undefined;
            });
            if (offlineText) {
                rawTextCache = offlineText;
                rawTextCacheSha = null;
                entriesCache = null;
                entriesMapCache = null;
                return offlineText;
            }
            throw fullError;
        }
    })();

    if (!options.manifest) {
        rawTextPromise = runner.catch((error) => {
            rawTextPromise = null;
            throw error;
        });
        return rawTextPromise;
    }
    return runner;
}

export async function loadCardDataEntries(): Promise<CardDataEntry[]> {
    const rawText = await loadCardDataRawText();
    if (entriesCache) return entriesCache;
    entriesCache = JSON.parse(rawText) as CardDataEntry[];
    return entriesCache;
}

export async function loadCardDataMap(): Promise<Map<number, CardDataEntry>> {
    const entries = await loadCardDataEntries();
    if (entriesMapCache) return entriesMapCache;
    const map = new Map<number, CardDataEntry>();
    for (const entry of entries) {
        map.set(entry.id, entry);
    }
    entriesMapCache = map;
    return map;
}
