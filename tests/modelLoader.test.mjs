import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../app/utils/modelLoader.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { loadModel, flushModelBackgroundUpdate } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const bytes = new Uint8Array([1, 2, 3, 4]);
const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
const manifest = { version: 'v1', url: 'https://models.test/model.onnx?v=1', sha256 };
let entries, calls, current, offline, failWrite, badDownload;
const key = value => new URL(typeof value === 'string' ? value : value.url, 'https://get-deck.com').href;

beforeEach(() => {
    entries = new Map(); calls = []; current = manifest; offline = false; failWrite = false; badDownload = false;
    globalThis.location = { origin: 'https://get-deck.com' };
    globalThis.caches = { open: async () => ({
        match: async value => entries.get(key(value))?.clone(),
        put: async (value, response) => { if (failWrite) throw Error('Quota exceeded'); entries.set(key(value), response.clone()); },
        delete: async value => entries.delete(key(value)),
        keys: async () => [...entries.keys()].map(url => new Request(url)),
    }) };
    globalThis.fetch = async (url, options) => {
        calls.push({ url, options });
        if (offline) throw Error('Offline');
        if (url === '/model-manifest.json') return Response.json(current);
        return new Response(badDownload ? new Uint8Array([9]) : bytes, { headers: { 'content-length': '4' } });
    };
});

test('first download is verified; subsequent visits return cached model immediately without fetching model bytes', async () => {
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    const stages = [];
    assert.deepEqual(new Uint8Array(await loadModel(manifest, progress => stages.push(progress.stage))), bytes);
    await flushModelBackgroundUpdate();
    assert.equal(calls.filter(call => call.url === manifest.url).length, 1);
    assert.deepEqual(stages, ['cache', 'initialize']);
    assert.equal(calls[0].options.cache, 'no-store');
});

test('SWR updates to new version in background and replaces the old cached model', async () => {
    await loadModel(manifest, () => {});
    current = { ...manifest, version: 'v2', url: 'https://models.test/model.onnx?v=2' };
    // Second visit serves cached v1 immediately while updating v2 in background
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    await flushModelBackgroundUpdate();
    // Third visit serves cached v2 with no further model download
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    await flushModelBackgroundUpdate();
    assert.equal(calls.filter(call => call.url === current.url).length, 1);
    const models = [...entries.keys()].filter(url => url.includes('__model_cache__'));
    assert.equal(models.length, 1);
    assert.match(models[0], /v2/);
});

test('offline revisit reuses the last cached version in 0ms', async () => {
    await loadModel(manifest, () => {});
    offline = true;
    assert.deepEqual(new Uint8Array(await loadModel({ ...manifest, version: 'v3' }, () => {})), bytes);
    await flushModelBackgroundUpdate();
});

test('corrupt cache is discarded and downloaded again', async () => {
    await loadModel(manifest, () => {});
    const modelKey = [...entries.keys()].find(url => url.includes('__model_cache__'));
    entries.set(modelKey, new Response(new Uint8Array([9])));
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    assert.equal(calls.filter(call => call.url === manifest.url).length, 2);
});

test('bad background update is rejected and leaves the old version available offline', async () => {
    await loadModel(manifest, () => {});
    current = { ...manifest, version: 'v2', url: 'https://models.test/model.onnx?v=2' };
    badDownload = true;
    // Cached v1 still works immediately; corrupt v2 is silently rejected in background
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    await flushModelBackgroundUpdate();
    const models = [...entries.keys()].filter(url => url.includes('__model_cache__'));
    assert.equal(models.length, 1);
    assert.match(models[0], /v1/);
    offline = true;
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
});

test('storage disabled or full does not prevent recognition', async () => {
    failWrite = true;
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    assert.equal(entries.size, 0);
    delete globalThis.caches;
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
});

test('invalid manifest falls back to bundled metadata', async () => {
    current = { version: 'broken' };
    assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
});

test('falls back to same-origin /best.onnx when remote CDN fails for bundled version', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        calls.push({ url, options });
        if (url === '/model-manifest.json') return Response.json(current);
        if (url === manifest.url) return new Response(null, { status: 502 });
        if (url === '/best.onnx') return new Response(bytes, { headers: { 'content-length': '4' } });
        throw new Error(`Unexpected url: ${url}`);
    };
    try {
        assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
        assert.equal(calls.filter(c => c.url === '/best.onnx').length, 1);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test('slow trickle stream succeeds past connectTimeoutMs while stalled stream aborts cleanly', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        if (url === '/model-manifest.json') return Response.json(current);
        // 4 chunks spaced 35ms apart = 140ms total > connectTimeoutMs (60ms), each < stallTimeoutMs (100ms)
        const stream = new ReadableStream({
            async start(controller) {
                for (const byte of bytes) {
                    await new Promise(r => setTimeout(r, 35));
                    controller.enqueue(new Uint8Array([byte]));
                }
                controller.close();
            },
        });
        return new Response(stream, { headers: { 'content-length': '4' } });
    };
    try {
        const result = await loadModel(manifest, () => {}, {
            primaryConnectMs: 60,
            primaryStallMs: 120,
            fallbackConnectMs: 60,
            fallbackStallMs: 120,
        });
        assert.deepEqual(new Uint8Array(result), bytes);
    } finally {
        globalThis.fetch = origFetch;
    }

    // Now simulate a stalled stream on a non-bundled version (no /best.onnx fallback) -> must abort on stallTimeoutMs
    entries.clear();
    const v2 = { ...manifest, version: 'v2', url: 'https://models.test/model.onnx?v=2' };
    current = v2;
    globalThis.fetch = async (url, options) => {
        if (url === '/model-manifest.json') return Response.json(v2);
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(new Uint8Array([1]));
                options.signal.addEventListener('abort', () => controller.error(options.signal.reason));
            },
        });
        return new Response(stream, { headers: { 'content-length': '4' } });
    };
    try {
        await assert.rejects(
            loadModel(manifest, () => {}, { primaryConnectMs: 100, primaryStallMs: 80 }),
            /stalled/,
        );
    } finally {
        globalThis.fetch = origFetch;
    }
});

test('works without AbortSignal.timeout in legacy browsers', async () => {
    const origTimeout = AbortSignal.timeout;
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true, writable: true });
    try {
        assert.deepEqual(new Uint8Array(await loadModel(manifest, () => {})), bytes);
    } finally {
        Object.defineProperty(AbortSignal, 'timeout', { value: origTimeout, configurable: true, writable: true });
    }
});
