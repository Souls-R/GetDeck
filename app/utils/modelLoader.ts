export interface ModelManifest {
    version: string;
    url: string;
    sha256: string;
}

export type ModelProgress = {
    stage: 'cache' | 'download' | 'initialize';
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

function validManifest(value: unknown): value is ModelManifest {
    if (!value || typeof value !== 'object') return false;
    const item = value as ModelManifest;
    return typeof item.version === 'string' && item.version.length > 0
        && typeof item.url === 'string' && (/^https:\/\//.test(item.url) || item.url.startsWith('/'))
        && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256);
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

// Self-contained streaming fetch with separate connect (TTFB) and stream-stall (0 B/s idle) timeouts.
// Compatible with iOS < 16 & legacy WebViews without AbortSignal.timeout.
async function fetchBufferWithStallTimeout(
    url: string,
    init: RequestInit,
    connectTimeoutMs: number,
    stallTimeoutMs: number,
    onProgress?: (received: number, total: number) => void,
): Promise<ArrayBuffer> {
    const controller = new AbortController();
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;

    const clearConnect = () => {
        if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
        }
    };
    const clearStall = () => {
        if (stallTimer !== null) {
            clearTimeout(stallTimer);
            stallTimer = null;
        }
    };
    const armStall = () => {
        clearStall();
        stallTimer = setTimeout(() => {
            controller.abort(new Error(`Download stalled for ${stallTimeoutMs}ms`));
        }, stallTimeoutMs);
    };

    let response: Response;
    connectTimer = setTimeout(() => {
        controller.abort(new Error(`Connect timed out after ${connectTimeoutMs}ms`));
    }, connectTimeoutMs);
    try {
        response = await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearConnect();
    }

    if (!response.ok) {
        throw new Error(`Model download failed: ${response.status}`);
    }

    const totalHeader = Number(response.headers.get('content-length'));
    const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

    if (!response.body) {
        armStall();
        try {
            const buffer = await response.arrayBuffer();
            onProgress?.(buffer.byteLength, total || buffer.byteLength);
            return buffer;
        } finally {
            clearStall();
        }
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    try {
        while (true) {
            armStall();
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
                chunks.push(value);
                received += value.byteLength;
                onProgress?.(received, total);
            }
        }
    } finally {
        clearStall();
        reader.releaseLock();
    }

    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes.buffer;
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
    onProgress?: (received: number, total: number) => void,
): Promise<ArrayBuffer> {
    const candidates: Array<{ url: string; connectMs: number; stallMs: number }> = [
        { url: manifest.url, connectMs: timeouts.primaryConnectMs, stallMs: timeouts.primaryStallMs },
    ];
    if (
        manifest.version === fallback.version
        && manifest.sha256 === fallback.sha256
        && manifest.url !== SAME_ORIGIN_MODEL_PATH
    ) {
        candidates.push({
            url: SAME_ORIGIN_MODEL_PATH,
            connectMs: timeouts.fallbackConnectMs,
            stallMs: timeouts.fallbackStallMs,
        });
    }

    let lastError: unknown = null;
    for (const candidate of candidates) {
        try {
            const init: RequestInit = candidate.url.startsWith('/')
                ? { cache: 'no-store' }
                : { mode: 'cors', cache: 'no-store' };
            const downloaded = await fetchBufferWithStallTimeout(
                candidate.url,
                init,
                candidate.connectMs,
                candidate.stallMs,
                onProgress,
            );
            if (!await verified(downloaded, manifest)) {
                throw new Error('Model checksum mismatch; please retry');
            }
            return downloaded;
        } catch (error) {
            lastError = error;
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
        manifestConnectMs: timeoutOverrides.manifestConnectMs ?? 10_000,
        manifestStallMs: timeoutOverrides.manifestStallMs ?? 10_000,
        primaryConnectMs: timeoutOverrides.primaryConnectMs ?? 10_000,
        primaryStallMs: timeoutOverrides.primaryStallMs ?? 15_000,
        fallbackConnectMs: timeoutOverrides.fallbackConnectMs ?? 15_000,
        fallbackStallMs: timeoutOverrides.fallbackStallMs ?? 20_000,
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

    // Cold path: check remote manifest, fallback to bundled manifest on error/timeout.
    const remoteManifest = await fetchRemoteManifest(timeouts.manifestConnectMs, timeouts.manifestStallMs);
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

    report({ stage: 'download', percent: 0, received: 0, total: 0 });
    const buffer = await downloadVerifiedModel(manifest, fallback, timeouts, (received, total) => {
        report({
            stage: 'download',
            percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
            received,
            total,
        });
    });

    if (cache) {
        await saveModelToCache(cache, manifest, buffer);
    }
    report({ stage: 'initialize', percent: null });
    return buffer;
}
