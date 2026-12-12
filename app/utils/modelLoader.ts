import {
    fetchBytesWithStallTimeout,
    isLikelyChinaClient,
    isPageHidden,
    isTransientStreamError,
    waitUntilPageVisible,
} from './browserSafe';

export interface ModelManifest {
    version: string;
    url: string;
    chinaUrl?: string;
    sha256: string;
}

export type ModelProgress = {
    stage: 'cache' | 'download' | 'verify' | 'prepare' | 'initialize';
    percent: number | null;
    received?: number;
    total?: number;
};

export interface ModelLoaderTimeouts {
    manifestConnectMs?: number;
    manifestStallMs?: number;
    primaryConnectMs?: number;
    primaryStallMs?: number;
    fallbackConnectMs?: number;
    fallbackStallMs?: number;
    chinaClient?: boolean;
}

const CACHE_NAME = 'getdeck-models-v1';
const MANIFEST_PATH = '/model-manifest.json';
const SAME_ORIGIN_MODEL_PATH = '/best.onnx';

let lastBackgroundUpdate: Promise<void> | null = null;

export async function flushModelBackgroundUpdate(): Promise<void> {
    if (lastBackgroundUpdate) {
        await lastBackgroundUpdate;
    }
}

function isAllowedAssetUrl(url: unknown): url is string {
    return typeof url === 'string' && (/^https:\/\//.test(url) || url.startsWith('/'));
}

function validManifest(value: unknown): value is ModelManifest {
    if (!value || typeof value !== 'object') return false;
    const item = value as ModelManifest;
    return typeof item.version === 'string' && item.version.length > 0
        && isAllowedAssetUrl(item.url)
        && (item.chinaUrl === undefined || isAllowedAssetUrl(item.chinaUrl))
        && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256);
}

function isTarGzUrl(url: string): boolean {
    try {
        const pathname = new URL(url, 'https://get-deck.com').pathname.toLowerCase();
        return pathname.endsWith('.tgz') || pathname.endsWith('.tar.gz');
    } catch {
        return false;
    }
}

async function extractOnnxFromTarGz(tgzBuffer: ArrayBuffer): Promise<ArrayBuffer> {
    if (typeof DecompressionStream !== 'function') {
        throw new Error('DecompressionStream unavailable');
    }
    const tarBuf = await new Response(
        new Blob([tgzBuffer]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer();
    const tar = new Uint8Array(tarBuf);
    const decoder = new TextDecoder();
    let offset = 0;

    while (offset + 512 <= tar.byteLength) {
        const header = tar.subarray(offset, offset + 512);
        const rawName = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
        if (!rawName) break;
        const prefix = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/, '');
        const fullName = prefix ? `${prefix}/${rawName}` : rawName;
        const sizeStr = decoder.decode(header.subarray(124, 136)).replace(/[\0\s]+$/g, '').trim();
        const size = sizeStr ? parseInt(sizeStr, 8) : 0;
        const typeFlag = header[156];
        const dataStart = offset + 512;

        if (!Number.isFinite(size) || size < 0 || dataStart + size > tar.byteLength) {
            throw new Error('Corrupt model tar archive');
        }
        if ((typeFlag === 0 || typeFlag === 48) && fullName.toLowerCase().endsWith('.onnx')) {
            return tar.buffer.slice(dataStart, dataStart + size);
        }
        offset = dataStart + Math.ceil(size / 512) * 512;
    }

    throw new Error('No .onnx entry found in model archive');
}

function cacheKeyFor(manifest: ModelManifest): string {
    return new URL(`/__model_cache__/${encodeURIComponent(manifest.version)}/${manifest.sha256}`, location.origin).href;
}

async function verified(buffer: ArrayBuffer, manifest: ModelManifest) {
    if (!crypto?.subtle?.digest) return true;
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return hash === manifest.sha256;
}

// Cache storage is best effort: private browsing or quota failures must not block recognition.
async function bestEffort<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try { return await operation(); } catch { return undefined; }
}

async function fetchBufferWithStallTimeout(
    url: string,
    init: RequestInit,
    connectTimeoutMs: number,
    stallTimeoutMs: number,
    onProgress?: (received: number, total: number) => void,
): Promise<ArrayBuffer> {
    const bytes = await fetchBytesWithStallTimeout(url, {
        init,
        connectTimeoutMs,
        stallTimeoutMs,
        onProgress,
    });
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
        return bytes.buffer as ArrayBuffer;
    }
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function fetchRemoteManifest(connectMs: number, stallMs: number): Promise<ModelManifest | null> {
    try {
        const buffer = await fetchBufferWithStallTimeout(
            MANIFEST_PATH,
            { cache: 'no-store' },
            connectMs,
            stallMs,
        );
        const value: unknown = JSON.parse(new TextDecoder().decode(buffer));
        return validManifest(value) ? value : null;
    } catch {
        return null;
    }
}

async function saveModelToCache(cache: Cache, manifest: ModelManifest, buffer: ArrayBuffer): Promise<void> {
    const key = cacheKeyFor(manifest);
    await bestEffort(async () => {
        await cache.put(key, new Response(buffer));
        await cache.put(MANIFEST_PATH, Response.json(manifest));
        // Never remove unrelated site caches, including recognition history.
        for (const request of await cache.keys()) {
            if (new URL(request.url).pathname.startsWith('/__model_cache__/') && request.url !== key) {
                await cache.delete(request);
            }
        }
    });
}

async function downloadVerifiedModel(
    manifest: ModelManifest,
    fallback: ModelManifest,
    timeouts: Required<ModelLoaderTimeouts>,
    report?: (progress: ModelProgress) => void,
): Promise<ArrayBuffer> {
    const hasSameOrigin = manifest.version === fallback.version && manifest.sha256 === fallback.sha256;
    const orderedUrls = manifest.chinaUrl
        ? (timeouts.chinaClient
            ? [manifest.chinaUrl, ...(hasSameOrigin ? [SAME_ORIGIN_MODEL_PATH] : []), manifest.url]
            : [manifest.url, ...(hasSameOrigin ? [SAME_ORIGIN_MODEL_PATH] : []), manifest.chinaUrl])
        : [manifest.url, ...(hasSameOrigin ? [SAME_ORIGIN_MODEL_PATH] : [])];

    const seen = new Set<string>();
    const candidates: Array<{ url: string; connectMs: number; stallMs: number }> = [];
    const supportsTarGz = typeof DecompressionStream === 'function';
    for (const url of orderedUrls) {
        if (!url || seen.has(url)) continue;
        if (isTarGzUrl(url) && !supportsTarGz) continue;
        seen.add(url);
        const isPrimary = candidates.length === 0;
        candidates.push({
            url,
            connectMs: isPrimary ? timeouts.primaryConnectMs : timeouts.fallbackConnectMs,
            stallMs: isPrimary ? timeouts.primaryStallMs : timeouts.fallbackStallMs,
        });
    }

    let lastError: unknown = null;
    for (const candidate of candidates) {
        try {
            if (isPageHidden()) {
                await waitUntilPageVisible();
            }
            const init: RequestInit = candidate.url.startsWith('/')
                ? { cache: 'no-store' }
                : { mode: 'cors', cache: 'no-store' };
            report?.({ stage: 'download', percent: 0, received: 0, total: 0 });
            const downloaded = await fetchBufferWithStallTimeout(
                candidate.url,
                init,
                candidate.connectMs,
                candidate.stallMs,
                (received, total) => report?.({
                    stage: 'download', received, total,
                    percent: total && received <= total ? Math.min(99, Math.floor(received * 100 / total)) : null,
                }),
            );
            report?.({ stage: 'verify', percent: null, received: downloaded.byteLength, total: downloaded.byteLength });
            const modelBuffer = isTarGzUrl(candidate.url)
                ? await extractOnnxFromTarGz(downloaded)
                : downloaded;
            if (!await verified(modelBuffer, manifest)) {
                throw new Error('Model checksum mismatch; please retry');
            }
            return modelBuffer;
        } catch (error) {
            lastError = error;
            if (isPageHidden() && isTransientStreamError(error)) {
                await waitUntilPageVisible();
            }
        }
    }

    throw lastError instanceof Error ? lastError : new Error('Model download failed');
}

async function revalidateModelInBackground(
    cache: Cache,
    activeManifest: ModelManifest,
    fallback: ModelManifest,
    timeouts: Required<ModelLoaderTimeouts>,
): Promise<void> {
    try {
        const remote = await fetchRemoteManifest(timeouts.manifestConnectMs, timeouts.manifestStallMs);
        if (!remote) return;
        if (remote.version === activeManifest.version && remote.sha256 === activeManifest.sha256) return;

        const remoteKey = cacheKeyFor(remote);
        const alreadyCached = await bestEffort(async () => (await cache.match(remoteKey))?.arrayBuffer());
        if (alreadyCached && await verified(alreadyCached, remote)) {
            await saveModelToCache(cache, remote, alreadyCached);
            return;
        }

        const downloaded = await downloadVerifiedModel(remote, fallback, timeouts);
        await saveModelToCache(cache, remote, downloaded);
    } catch {
        // Silent failure: keep the already-verified cached model intact for the user.
    }
}

export async function loadModel(
    fallback: ModelManifest,
    report: (progress: ModelProgress) => void,
    timeoutOverrides: ModelLoaderTimeouts = {},
): Promise<ArrayBuffer> {
    const timeouts: Required<ModelLoaderTimeouts> = {
        manifestConnectMs: timeoutOverrides.manifestConnectMs ?? 5_000,
        manifestStallMs: timeoutOverrides.manifestStallMs ?? 8_000,
        primaryConnectMs: timeoutOverrides.primaryConnectMs ?? 4_500,
        primaryStallMs: timeoutOverrides.primaryStallMs ?? 12_000,
        fallbackConnectMs: timeoutOverrides.fallbackConnectMs ?? 8_000,
        fallbackStallMs: timeoutOverrides.fallbackStallMs ?? 20_000,
        chinaClient: timeoutOverrides.chinaClient ?? isLikelyChinaClient(),
    };

    report({ stage: 'cache', percent: null });
    const cache = await bestEffort(() => caches.open(CACHE_NAME));
    const savedManifest = await bestEffort(async () => (await cache?.match(MANIFEST_PATH))?.json());
    const activeCandidate = validManifest(savedManifest) ? savedManifest : fallback;

    // Fast path (SWR): if a verified model is already in Cache API, return immediately with 0ms network wait
    // and check for newer model versions silently in the background.
    if (cache) {
        const candidateKey = cacheKeyFor(activeCandidate);
        const cached = await bestEffort(async () => (await cache.match(candidateKey))?.arrayBuffer());
        if (cached && await verified(cached, activeCandidate)) {
            await bestEffort(() => cache.put(MANIFEST_PATH, Response.json(activeCandidate)));
            lastBackgroundUpdate = revalidateModelInBackground(cache, activeCandidate, fallback, timeouts);
            report({ stage: 'initialize', percent: null });
            return cached;
        }
        if (cached) await bestEffort(() => cache.delete(candidateKey));
    }

    // Cold path: in China when bundled manifest already has chinaUrl, start domestic mirror download immediately
    // without blocking on cross-border /model-manifest.json; revalidate silently in background afterwards.
    const skipBlockingManifest = Boolean(timeouts.chinaClient && activeCandidate.chinaUrl);
    const remoteManifest = skipBlockingManifest
        ? null
        : await fetchRemoteManifest(timeouts.manifestConnectMs, timeouts.manifestStallMs);
    const manifest = remoteManifest ?? activeCandidate;

    if (cache) {
        const key = cacheKeyFor(manifest);
        const cached = await bestEffort(async () => (await cache.match(key))?.arrayBuffer());
        if (cached && await verified(cached, manifest)) {
            await bestEffort(() => cache.put(MANIFEST_PATH, Response.json(manifest)));
            report({ stage: 'initialize', percent: null });
            return cached;
        }
        if (cached) await bestEffort(() => cache.delete(key));
    }

    const buffer = await downloadVerifiedModel(manifest, fallback, timeouts, report);

    if (cache) {
        await saveModelToCache(cache, manifest, buffer);
        if (skipBlockingManifest) {
            lastBackgroundUpdate = revalidateModelInBackground(cache, manifest, fallback, timeouts);
        }
    }
    report({ stage: 'initialize', percent: null });
    return buffer;
}
