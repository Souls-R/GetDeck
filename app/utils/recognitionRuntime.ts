import type * as ortTypes from 'onnxruntime-web/wasm';
import type { Database, get_phash_raw } from 'core-wasm';
import manifest from '../../public/model-manifest.json';
import { fetchBytesWithStallTimeout, isPageHidden, isTransientStreamError, waitUntilPageVisible } from './browserSafe';
import { loadCardDataRawText } from './cardDataLoader';
import { loadModel, ModelProgress } from './modelLoader';

export type Runtime = {
    session: ortTypes.InferenceSession;
    database: Database;
    getPhashRaw: typeof get_phash_raw;
    createFloat32Tensor: (data: Float32Array, dims: readonly number[]) => ortTypes.Tensor;
};

const ORT_VERSION = '1.23.2';
const ORT_WASM_FILENAME = 'ort-wasm-simd-threaded.wasm';
const ORT_MJS_PATH = `/ort-wasm-simd-threaded.${ORT_VERSION}.mjs`;
const ORT_WASM_CACHE_NAME = 'getdeck-ort-wasm-v1';
const EXPECTED_ORT_WASM_BYTES = 11_905_541;

let pending: Promise<Runtime> | null = null;
let coreInit: Promise<typeof import('core-wasm')> | null = null;
let ortWasmBinaryPromise: Promise<ArrayBuffer> | null = null;
let progress: ModelProgress = { stage: 'cache', percent: null };
const listeners = new Set<(value: ModelProgress) => void>();

export function subscribeRuntime(listener: (value: ModelProgress) => void) {
    listeners.add(listener);
    listener(progress);
    return () => { listeners.delete(listener); };
}

function report(value: ModelProgress) {
    progress = value;
    listeners.forEach(listener => listener(value));
}

async function bestEffort<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try { return await operation(); } catch { return undefined; }
}

function isValidWasmBinary(buffer: ArrayBuffer): boolean {
    if (buffer.byteLength < 1_000_000) return false;
    const magic = new Uint8Array(buffer, 0, 4);
    return magic[0] === 0x00 && magic[1] === 0x61 && magic[2] === 0x73 && magic[3] === 0x6d;
}

async function loadOrtWasmBinary(
    onDownloadProgress?: (received: number, total: number) => void,
): Promise<ArrayBuffer> {
    if (ortWasmBinaryPromise) return ortWasmBinaryPromise;

    ortWasmBinaryPromise = (async () => {
        const cache = await bestEffort(() => caches.open(ORT_WASM_CACHE_NAME));
        const cacheKey = new URL(`/__ort_wasm_cache__/${ORT_VERSION}/${ORT_WASM_FILENAME}`, location.origin).href;

        const cached = await bestEffort(async () => (await cache?.match(cacheKey))?.arrayBuffer());
        if (cached && isValidWasmBinary(cached)) {
            return cached;
        }
        if (cached && cache) await bestEffort(() => cache.delete(cacheKey));

        const china = (navigator.language || '').toLowerCase().startsWith('zh')
            || new Date().getTimezoneOffset() === -480;

        const npmmirror = {
            url: `https://registry.npmmirror.com/onnxruntime-web/${ORT_VERSION}/files/dist/${ORT_WASM_FILENAME}`,
            connectTimeoutMs: china ? 6_000 : 8_000,
            stallTimeoutMs: china ? 12_000 : 15_000,
        };
        const sameOrigin = {
            url: `/${ORT_WASM_FILENAME}`,
            connectTimeoutMs: china ? 15_000 : 10_000,
            stallTimeoutMs: china ? 20_000 : 15_000,
        };
        const jsdelivr = {
            url: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/${ORT_WASM_FILENAME}`,
            connectTimeoutMs: 8_000,
            stallTimeoutMs: 15_000,
        };

        const candidates = china
            ? [npmmirror, sameOrigin, jsdelivr]
            : [sameOrigin, jsdelivr, npmmirror];

        let lastError: unknown = null;
        for (const candidate of candidates) {
            try {
                if (isPageHidden()) {
                    await waitUntilPageVisible();
                }
                const init: RequestInit = candidate.url.startsWith('/') ? {} : { mode: 'cors' };
                const bytes = await fetchBytesWithStallTimeout(candidate.url, {
                    init,
                    connectTimeoutMs: candidate.connectTimeoutMs,
                    stallTimeoutMs: candidate.stallTimeoutMs,
                    onProgress: onDownloadProgress,
                });
                const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
                if (!isValidWasmBinary(buffer)) throw new Error('Invalid ORT WASM binary');
                if (cache) {
                    await bestEffort(() =>
                        cache.put(cacheKey, new Response(buffer, { headers: { 'content-type': 'application/wasm' } })),
                    );
                }
                return buffer;
            } catch (error) {
                lastError = error;
                if (isPageHidden() && isTransientStreamError(error)) {
                    await waitUntilPageVisible();
                }
            }
        }

        throw lastError instanceof Error ? lastError : new Error('Failed to load ONNX Runtime WASM');
    })().catch((error) => {
        ortWasmBinaryPromise = null;
        throw error;
    });

    return ortWasmBinaryPromise;
}

async function initCoreWasm(): Promise<typeof import('core-wasm')> {
    if (coreInit) return coreInit;
    coreInit = (async () => {
        const mod = await import('core-wasm');
        await mod.default();
        return mod;
    })().catch((error) => {
        coreInit = null;
        throw error;
    });
    return coreInit;
}

async function loadRecognitionRuntimeOnce(): Promise<Runtime> {
        // Track combined download progress across best.onnx and ort-wasm-simd-threaded.wasm.
        const dlState = {
            modelActive: false,
            modelReceived: 0,
            modelTotal: 0,
            wasmActive: false,
            wasmReceived: 0,
            wasmTotal: 0,
        };

        const emitCombinedDownload = () => {
            const received = (dlState.modelActive ? dlState.modelReceived : 0)
                + (dlState.wasmActive ? dlState.wasmReceived : 0);
            const total = (dlState.modelActive ? dlState.modelTotal : 0)
                + (dlState.wasmActive ? dlState.wasmTotal : 0);
            report({
                stage: 'download',
                percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
            });
        };

        const onModelProgress = (p: ModelProgress) => {
            if (p.stage === 'download') {
                dlState.modelActive = true;
                dlState.modelReceived = p.received ?? dlState.modelReceived;
                dlState.modelTotal = p.total ?? dlState.modelTotal;
                emitCombinedDownload();
            } else if (!dlState.wasmActive) {
                report(p);
            }
        };

        const onWasmProgress = (received: number, total: number) => {
            dlState.wasmActive = true;
            dlState.wasmReceived = received;
            dlState.wasmTotal = total > 0 ? total : Math.max(received, EXPECTED_ORT_WASM_BYTES);
            emitCombinedDownload();
        };

        const tasks = [
            import('onnxruntime-web/wasm'),
            initCoreWasm(),
            loadOrtWasmBinary(onWasmProgress),
            loadModel(manifest, onModelProgress),
            loadCardDataRawText(),
        ] as const;

        const [ort, coreMod, ortWasmBuffer, modelBuffer, cardDataText] = await Promise.all(tasks).catch(async (error) => {
            await Promise.allSettled(tasks);
            throw error;
        });

        report({ stage: 'initialize', percent: null });

        // Configure WASM binary AFTER download succeeds so a network failure never poisons ORT's singleton init state.
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = { mjs: ORT_MJS_PATH };
        ort.env.wasm.wasmBinary = ortWasmBuffer;

        const session = await ort.InferenceSession.create(modelBuffer, {
            executionProviders: ['wasm'],
            graphOptimizationLevel: 'all',
        });

        const database = new coreMod.Database();
        try {
            database.load_database(cardDataText);
        } catch (error) {
            database.free();
            await session.release();
            throw error;
        }

        return {
            session,
            database,
            getPhashRaw: coreMod.get_phash_raw,
            createFloat32Tensor: (data: Float32Array, dims: readonly number[]) =>
                new ort.Tensor('float32', data, dims),
        };
}

export function getRecognitionRuntime(): Promise<Runtime> {
    if (pending) return pending;
    pending = (async () => {
        try {
            return await loadRecognitionRuntimeOnce();
        } catch (error) {
            if (!isTransientStreamError(error) && !isPageHidden()) {
                throw error;
            }
            // Stream was aborted while backgrounded (e.g. Android photo picker) or hit a transient drop:
            // wait until the tab returns to foreground, then silently retry once (already-cached files load in 0ms).
            await waitUntilPageVisible();
            await new Promise((r) => setTimeout(r, 200));
            return await loadRecognitionRuntimeOnce();
        }
    })().catch((error) => {
        pending = null;
        throw error;
    });
    return pending;
}
