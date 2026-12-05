import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { computeCardDataDiff, applyCardDataDiff as scriptApplyDiff } from '../scripts/generate-card-data-diff.mjs';

function sha256Hex(str) {
    return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

async function createTarGzBytes(filename, contentStr) {
    const encoder = new TextEncoder();
    const contentBytes = encoder.encode(contentStr);
    const header = new Uint8Array(512);
    header.set(encoder.encode(filename), 0);
    header.set(encoder.encode('0000644\0'), 100);
    header.set(encoder.encode('0000000\0'), 108);
    header.set(encoder.encode('0000000\0'), 116);
    header.set(encoder.encode(contentBytes.byteLength.toString(8).padStart(11, '0') + '\0'), 124);
    header.set(encoder.encode('00000000000\0'), 136);
    header.set(encoder.encode('        '), 148);
    header[156] = 48;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.set(encoder.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);

    const dataBlock = new Uint8Array(Math.ceil(contentBytes.byteLength / 512) * 512);
    dataBlock.set(contentBytes, 0);
    const tar = new Uint8Array(512 + dataBlock.byteLength + 1024);
    tar.set(header, 0);
    tar.set(dataBlock, 512);

    return new Uint8Array(
        await new Response(new Blob([tar]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
    );
}

async function loadCardModules() {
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
        diffMod: await import(diffUrl),
        cardLoader: await import(cardLoaderUrl),
    };
}

test('three-way diff accurately handles added cards, modified phash/name/type, deleted tokens, and multi-art IDs', async () => {
    const { diffMod } = await loadCardModules();
    const base = [
        { id: 3401, name: '拉之翼神龙', phash: 'aaaa', card_type: 'standard' },
        { id: 3999, name: '衍生物Token', phash: 'bbbb', card_type: 'standard' },
        { id: 4041, name: '黑魔术师', phash: 'cccc', card_type: 'standard' },
        { id: 5000, name: '旧灵摆卡', phash: 'dddd', card_type: 'standard' },
    ];
    const target = [
        { id: 3401, name: '拉之翼神龙', phash: 'aaaa', card_type: 'standard' }, // unchanged
        // 3999 deleted
        { id: 4041, name: '黑魔导', phash: 'cccc_new_1', card_type: 'standard' }, // renamed + phash updated + 2nd alt art!
        { id: 4041, name: '黑魔导', phash: 'cccc_alt_2', card_type: 'standard' },
        { id: 5000, name: '旧灵摆卡', phash: 'dddd', card_type: 'pendulum' }, // card_type changed
        { id: 22999, name: '新卡包王牌', phash: 'ffff', card_type: 'standard' }, // brand new card
    ];

    const baseJson = JSON.stringify(base);
    const meta = { baseVersion: '2026.12.5', baseSha256: sha256Hex(baseJson) };
    const diff = computeCardDataDiff(base, target, meta);

    assert.deepEqual(diff.removedIds, [3999]);
    assert.equal(diff.upserts.length, 4);

    const clientMerged = diffMod.applyCardDataDiff(base, diff);
    const scriptMerged = scriptApplyDiff(base, diff);
    assert.deepEqual(clientMerged, target);
    assert.deepEqual(scriptMerged, target);
    assert.equal(sha256Hex(JSON.stringify(clientMerged)), diff.targetSha256);
});

test('loadCardDataRawText uses 0-Vercel npmmirror fast path, 0ms hash cache, Base+Diff merge on update, and fallback on error', async () => {
    const { cardLoader } = await loadCardModules();
    const origFetch = globalThis.fetch;
    const origCaches = globalThis.caches;
    const origLoc = globalThis.location;

    const store = new Map();
    const normalizeKey = (req) => new URL(typeof req === 'string' ? req : req.url, 'https://get-deck.com').href;
    globalThis.location = { origin: 'https://get-deck.com' };
    globalThis.caches = {
        open: async () => ({
            match: async (req) => store.get(normalizeKey(req))?.clone(),
            put: async (req, resp) => { store.set(normalizeKey(req), resp.clone()); },
            delete: async (req) => store.delete(normalizeKey(req)),
            keys: async () => [...store.keys()].map((u) => new Request(u)),
        }),
    };

    const baseArr = [
        { id: 1001, name: '青眼白龙', phash: '11'.repeat(32), card_type: 'standard' },
        { id: 1002, name: '黑魔导', phash: '22'.repeat(32), card_type: 'standard' },
    ];
    const baseJson = JSON.stringify(baseArr);
    const baseSha256 = sha256Hex(baseJson);
    const baseUrl = 'https://registry.npmmirror.com/getdeck-card-data/-/getdeck-card-data-2026.12.5.tgz';
    const baseTgz = await createTarGzBytes('package/card_data.json', baseJson);

    const calls = [];

    try {
        // Phase 1: Cold start in China when target === base -> hits ONLY npmmirror (.tgz), 0 Vercel requests!
        const manifestV1 = {
            targetHash: baseSha256.slice(0, 16),
            targetSha256: baseSha256,
            baseVersion: '2026.12.5',
            baseUrl,
            baseSha256,
            diffBytes: 180,
            removedCount: 0,
            upsertCount: 0,
            useFull: false,
        };

        globalThis.fetch = async (url) => {
            calls.push(url);
            if (url === baseUrl) return new Response(baseTgz, { headers: { 'content-length': String(baseTgz.byteLength) } });
            throw new Error(`Unexpected fetch: ${url}`);
        };

        cardLoader.resetCardDataMemoryCacheForTests();
        const v1Result = await cardLoader.loadCardDataRawText({ manifest: manifestV1, chinaClient: true });
        assert.equal(v1Result, baseJson);
        assert.deepEqual(calls, [baseUrl]);

        // Phase 2: Repeat visit with unchanged hash -> 0 network requests!
        calls.length = 0;
        cardLoader.resetCardDataMemoryCacheForTests();
        const v1Cached = await cardLoader.loadCardDataRawText({ manifest: manifestV1, chinaClient: true });
        assert.equal(v1Cached, baseJson);
        assert.deepEqual(calls, []);

        // Phase 3: Card data updated (phash modified + new card added) -> reuses cached Base (0 npmmirror fetch!) + fetches ONLY tiny diff!
        const targetV2Arr = [
            { id: 1001, name: '青眼白龙', phash: '99'.repeat(32), card_type: 'standard' }, // modified phash!
            { id: 1002, name: '黑魔导', phash: '22'.repeat(32), card_type: 'standard' },
            { id: 2001, name: '红莲魔龙', phash: '33'.repeat(32), card_type: 'standard' }, // added!
        ];
        const diffV2 = computeCardDataDiff(baseArr, targetV2Arr, { baseVersion: '2026.12.5', baseSha256 });
        const manifestV2 = {
            targetHash: diffV2.targetHash,
            targetSha256: diffV2.targetSha256,
            baseVersion: '2026.12.5',
            baseUrl,
            baseSha256,
            diffBytes: JSON.stringify(diffV2).length,
            removedCount: 0,
            upsertCount: 2,
            useFull: false,
        };

        globalThis.fetch = async (url) => {
            calls.push(url);
            if (url === `/card_data_diff.json?h=${manifestV2.targetHash}`) {
                return new Response(JSON.stringify(diffV2), { headers: { 'content-type': 'application/json' } });
            }
            throw new Error(`Unexpected fetch during V2 update: ${url}`);
        };

        cardLoader.resetCardDataMemoryCacheForTests();
        const v2Result = await cardLoader.loadCardDataRawText({ manifest: manifestV2, chinaClient: true });
        assert.equal(v2Result, JSON.stringify(targetV2Arr));
        assert.deepEqual(calls, [`/card_data_diff.json?h=${manifestV2.targetHash}`]);

        // Old V1 target cache must be evicted so phone storage never accumulates old snapshots
        const cachedTargetKeys = [...store.keys()].filter((k) => k.includes('/__card_data_cache__/'));
        assert.equal(cachedTargetKeys.length, 1);
        assert.match(cachedTargetKeys[0], new RegExp(manifestV2.targetSha256));

        // Phase 4: If npmmirror Base fails on a fresh device, cleanly falls back to /card_data.json?h=<hash>
        store.clear();
        calls.length = 0;
        globalThis.fetch = async (url) => {
            calls.push(url);
            if (url === baseUrl) return new Response(null, { status: 404 });
            if (url.startsWith('/card_data_diff.json')) return new Response(JSON.stringify(diffV2));
            if (url === `/card_data.json?h=${manifestV2.targetHash}`) {
                return new Response(JSON.stringify(targetV2Arr));
            }
            throw new Error(`Unexpected fallback fetch: ${url}`);
        };

        cardLoader.resetCardDataMemoryCacheForTests();
        const fallbackResult = await cardLoader.loadCardDataRawText({ manifest: manifestV2, chinaClient: true });
        assert.equal(fallbackResult, JSON.stringify(targetV2Arr));
        assert.ok(calls.includes(`/card_data.json?h=${manifestV2.targetHash}`));
    } finally {
        globalThis.fetch = origFetch;
        globalThis.caches = origCaches;
        globalThis.location = origLoc;
    }
});
