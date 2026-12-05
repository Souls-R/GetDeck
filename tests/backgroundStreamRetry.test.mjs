import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function loadTsModules() {
    const browserSafeSrc = await readFile(new URL('../app/utils/browserSafe.ts', import.meta.url), 'utf8');
    const browserSafeJs = ts.transpileModule(browserSafeSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const browserSafeUrl = `data:text/javascript;base64,${Buffer.from(browserSafeJs).toString('base64')}`;

    const diffSrc = await readFile(new URL('../app/utils/cardDataDiff.ts', import.meta.url), 'utf8');
    const diffJs = ts.transpileModule(diffSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const diffUrl = `data:text/javascript;base64,${Buffer.from(diffJs).toString('base64')}`;

    const manifestJson = await readFile(new URL('../app/data/cardDataManifest.json', import.meta.url), 'utf8');
    const manifestUrl = `data:text/javascript;base64,${Buffer.from(`export default ${manifestJson};`).toString('base64')}`;

    const cardLoaderSrc = (await readFile(new URL('../app/utils/cardDataLoader.ts', import.meta.url), 'utf8'))
        .replace(`from '../data/cardDataManifest.json'`, `from '${manifestUrl}'`)
        .replace(`from './browserSafe'`, `from '${browserSafeUrl}'`)
        .replace(`from './cardDataDiff'`, `from '${diffUrl}'`);
    const cardLoaderJs = ts.transpileModule(cardLoaderSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const cardLoaderUrl = `data:text/javascript;base64,${Buffer.from(cardLoaderJs).toString('base64')}`;

    return {
        browserSafe: await import(browserSafeUrl),
        cardLoader: await import(cardLoaderUrl),
    };
}

function createMockDocument(initialState = 'visible') {
    const listeners = new Set();
    const doc = {
        visibilityState: initialState,
        addEventListener(type, fn) {
            if (type === 'visibilitychange') listeners.add(fn);
        },
        removeEventListener(type, fn) {
            if (type === 'visibilitychange') listeners.delete(fn);
        },
        setVisibility(state) {
            doc.visibilityState = state;
            for (const fn of [...listeners]) fn();
        },
        listenerCount() {
            return listeners.size;
        },
    };
    return doc;
}

test('fetchBytesWithStallTimeout pauses stall countdown while document is hidden and resumes cleanly', async () => {
    const { browserSafe } = await loadTsModules();
    const origDoc = globalThis.document;
    const origFetch = globalThis.fetch;
    const doc = createMockDocument('visible');
    globalThis.document = doc;

    globalThis.fetch = async () => {
        const stream = new ReadableStream({
            async start(controller) {
                controller.enqueue(new Uint8Array([1, 2]));
                // Tab goes to background (e.g. Android photo picker) for 160ms (> 70ms stallTimeoutMs!)
                doc.setVisibility('hidden');
                await new Promise((r) => setTimeout(r, 160));
                // Tab returns to foreground and delivers remaining bytes within 20ms
                doc.setVisibility('visible');
                await new Promise((r) => setTimeout(r, 20));
                controller.enqueue(new Uint8Array([3, 4]));
                controller.close();
            },
        });
        return new Response(stream, { headers: { 'content-length': '4' } });
    };

    try {
        const result = await browserSafe.fetchBytesWithStallTimeout('https://get-deck.com/test.bin', {
            connectTimeoutMs: 60,
            stallTimeoutMs: 70,
        });
        assert.deepEqual(result, new Uint8Array([1, 2, 3, 4]));
        assert.equal(doc.listenerCount(), 0, 'visibilitychange listener must be cleaned up');
    } finally {
        globalThis.document = origDoc;
        globalThis.fetch = origFetch;
    }
});

test('loadCardDataRawText waits for foreground and silently retries after BodyStreamBuffer was aborted', async () => {
    const { cardLoader } = await loadTsModules();
    const origDoc = globalThis.document;
    const origFetch = globalThis.fetch;
    const origCaches = globalThis.caches;
    const doc = createMockDocument('visible');
    globalThis.document = doc;
    delete globalThis.caches;

    let attempts = 0;
    globalThis.fetch = async () => {
        attempts++;
        if (attempts === 1) {
            const stream = new ReadableStream({
                start(controller) {
                    doc.setVisibility('hidden');
                    // Simulate Quark/Blink aborting background stream when switching to photo picker
                    setTimeout(() => {
                        const abortErr = new DOMException('BodyStreamBuffer was aborted', 'AbortError');
                        controller.error(abortErr);
                        setTimeout(() => doc.setVisibility('visible'), 60);
                    }, 20);
                },
            });
            return new Response(stream);
        }
        assert.equal(doc.visibilityState, 'visible', 'retry must wait until tab is visible again');
        return new Response('[{"id":4041,"name":"黑魔导"}]', {
            headers: { 'content-type': 'application/json' },
        });
    };

    try {
        cardLoader.resetCardDataMemoryCacheForTests();
        const raw = await cardLoader.loadCardDataRawText({ chinaClient: false });
        assert.equal(attempts, 2);
        assert.match(raw, /4041/);
        assert.equal(doc.listenerCount(), 0);
    } finally {
        globalThis.document = origDoc;
        globalThis.fetch = origFetch;
        globalThis.caches = origCaches;
    }
});

test('shouldSkipIdleWarmup skips automatic predownload on saveData or 2g networks only', async () => {
    const { browserSafe } = await loadTsModules();
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    const setConn = (connection) => {
        Object.defineProperty(globalThis, 'navigator', {
            value: { userAgent: 'Mozilla/5.0', connection },
            configurable: true,
        });
    };

    try {
        setConn(undefined);
        assert.equal(browserSafe.shouldSkipIdleWarmup(), false);

        setConn({ saveData: true, effectiveType: '4g' });
        assert.equal(browserSafe.shouldSkipIdleWarmup(), true);

        setConn({ saveData: false, effectiveType: '2g' });
        assert.equal(browserSafe.shouldSkipIdleWarmup(), true);

        setConn({ saveData: false, effectiveType: 'slow-2g' });
        assert.equal(browserSafe.shouldSkipIdleWarmup(), true);

        setConn({ saveData: false, effectiveType: '4g' });
        assert.equal(browserSafe.shouldSkipIdleWarmup(), false);
    } finally {
        if (origDesc) Object.defineProperty(globalThis, 'navigator', origDesc);
    }
});
