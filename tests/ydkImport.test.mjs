import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const browserSafeSrc = await readFile(new URL('../app/utils/browserSafe.ts', import.meta.url), 'utf8');
const browserSafeJs = ts.transpileModule(browserSafeSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const browserSafeDataUrl = `data:text/javascript;base64,${Buffer.from(browserSafeJs).toString('base64')}`;

const cacheDbSrc = await readFile(new URL('../app/utils/cardInfoCacheDb.ts', import.meta.url), 'utf8');
const cacheDbJs = ts.transpileModule(cacheDbSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const cacheDbDataUrl = `data:text/javascript;base64,${Buffer.from(cacheDbJs).toString('base64')}`;
const { setCardInfoPersistenceAdapterForTests } = await import(cacheDbDataUrl);

const manifestJson = await readFile(new URL('../app/data/cardDataManifest.json', import.meta.url), 'utf8');
const manifestDataUrl = `data:text/javascript;base64,${Buffer.from(`export default ${manifestJson};`).toString('base64')}`;

const configSrc = await readFile(new URL('../app/config.ts', import.meta.url), 'utf8');
const configJs = ts.transpileModule(configSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const configDataUrl = `data:text/javascript;base64,${Buffer.from(configJs).toString('base64')}`;
const configMod = await import(configDataUrl);

const cardApiSrc = (await readFile(new URL('../app/utils/cardApi.ts', import.meta.url), 'utf8'))
    .replace("'../data/cardDataManifest.json'", `'${manifestDataUrl}'`)
    .replace("'../config'", `'${configDataUrl}'`)
    .replace("'./browserSafe'", `'${browserSafeDataUrl}'`)
    .replace("'./cardInfoCacheDb'", `'${cacheDbDataUrl}'`);
const cardApiJs = ts.transpileModule(cardApiSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const {
    normalizeYdkPassword,
    fetchCardInfoByPasswords,
    fetchCardInfoBatch,
    fetchCardInfo,
    fetchCardInfoByCids,
    globalCardInfoCache,
    getDeckCounts,
    resetCardInfoMemoryCacheForTests,
} = await import(
    `data:text/javascript;base64,${Buffer.from(cardApiJs).toString('base64')}`
);

let fetchCalls = [];

beforeEach(() => {
    fetchCalls = [];
    setCardInfoPersistenceAdapterForTests(null);
    resetCardInfoMemoryCacheForTests('test_v1');
    globalThis.fetch = async (url, options) => {
        fetchCalls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
        if (url === 'https://api.get-deck.com/cards/query') {
            const body = JSON.parse(options.body);
            if (body.id_type === 'password') {
                const cards = {};
                if (body.ids.includes(423585)) {
                    cards['423585'] = {
                        konami_id: 6983,
                        password: 423585,
                        card_type: 'Monster',
                        monster_type_line: 'Spellcaster / Effect',
                        name: { 'zh-CN': '召唤僧', en: 'Summoner Monk' },
                        text: { 'zh-CN': '效果文本' },
                    };
                }
                return Response.json({ cards });
            }
            const cards = {};
            if (body.ids.includes(12950)) {
                cards['12950'] = {
                    konami_id: 12950,
                    password: 14558127,
                    card_type: 'Monster',
                    monster_type_line: 'Zombie / Tuner / Effect',
                    name: { 'zh-CN': '灰流丽', ja: '灰流うらら', en: 'Ash Blossom & Joyous Spring' },
                    text: { 'zh-CN': '灰流丽效果' },
                };
            }
            return Response.json({ cards });
        }
        if (url.startsWith('https://ygocdb.com/api/v0/?search=14558128')) {
            return Response.json({
                result: [{
                    cid: 12950,
                    id: 14558127,
                    artid: 14558128,
                    cn_name: '灰流丽',
                    md_name: '灰流丽',
                    jp_name: '灰流うらら',
                    en_name: 'Ash Blossom & Joyous Spring',
                    data: { type: 4129, atk: 0, def: 1800, level: 3 },
                    text: { desc: '灰流丽效果' },
                }],
            });
        }
        if (url.startsWith('https://ygocdb.com/api/v0/?search=65741787')) {
            return Response.json({
                result: [{
                    cid: 14676,
                    id: 65741786,
                    artid: 65741787,
                    cn_name: 'I：P百变莱娜',
                    md_name: 'I：P百变莱娜',
                    jp_name: 'I：Pマスカレーナ',
                    en_name: 'I:P Masquerena',
                    data: { type: 0x4000021, atk: 800, def: 0, level: 2 },
                    text: { desc: 'IP效果' },
                }],
            });
        }
        return Response.json({ result: [] });
    };
});

test('normalizeYdkPassword strips leading zeros and rejects invalid lines', () => {
    assert.equal(normalizeYdkPassword('00423585'), '423585');
    assert.equal(normalizeYdkPassword(' 02422483 '), '2422483');
    assert.equal(normalizeYdkPassword('14558128'), '14558128');
    assert.equal(normalizeYdkPassword('0'), null);
    assert.equal(normalizeYdkPassword('#main'), null);
    assert.equal(normalizeYdkPassword(''), null);
});

test('fetchCardInfoByPasswords resolves leading-zero passcodes, alt-art artid via ygocdb, and preserves unknown passcodes', async () => {
    const map = await fetchCardInfoByPasswords(['00423585', '14558128', '65741787', '99999991']);

    assert.equal(map.size, 4);
    assert.equal(map.get('423585')?.name, '召唤僧');
    assert.equal(map.get('423585')?.konamiId, 6983);

    // Alt-art 14558128 resolved via ygocdb artid -> upgraded via api.get-deck.com cid 12950
    assert.equal(map.get('14558128')?.name, '灰流丽');
    assert.equal(map.get('14558128')?.konamiId, 12950);
    assert.equal(map.get('14558128')?.password, 14558127);

    // Alt-art 65741787 resolved via ygocdb directly (when api.get-deck.com has no cid entry)
    assert.equal(map.get('65741787')?.name, 'I：P百变莱娜');
    assert.equal(map.get('65741787')?.konamiId, 14676);
    assert.equal(map.get('65741787')?.password, 65741786);
    assert.match(map.get('65741787')?.cardInfo.monster_type_line || '', /Link/);

    // Unknown passcode is preserved as placeholder instead of silently dropped
    assert.equal(map.get('99999991')?.password, 99999991);
});

test('persistent card info cache survives reloads with 0 network requests and invalidates automatically when card_data version changes', async () => {
    // Simulate IndexedDB versioned persistence adapter
    let persistedHash = null;
    const persistedMap = new Map();
    setCardInfoPersistenceAdapterForTests({
        async loadAll(versionHash) {
            if (persistedHash !== versionHash) {
                persistedMap.clear();
                persistedHash = versionHash;
                return [];
            }
            return [...persistedMap.values()];
        },
        async saveMany(versionHash, records) {
            if (persistedHash !== versionHash) {
                persistedMap.clear();
                persistedHash = versionHash;
            }
            for (const rec of records) {
                if (rec.cardInfo?.password > 0) {
                    persistedMap.set(rec.cid, rec);
                }
            }
        },
    });

    // 1. Initial recognition batch fetch on version hash_v1 (12950 exists, 99999 missing -> password: 0 placeholder)
    resetCardInfoMemoryCacheForTests('hash_v1');
    await fetchCardInfoBatch([
        { id: 12950, name: '灰流丽' },
        { id: 99999, name: '未知占位卡' },
    ]);
    assert.equal(fetchCalls.length, 1);
    assert.equal(globalCardInfoCache['灰流丽']?.password, 14558127);
    assert.equal(persistedMap.has('12950'), true);
    assert.equal(persistedMap.has('99999'), false, 'must never persist password=0 fallback placeholders');

    // 2. Simulate full page reload on same card_data version hash_v1 -> 0 network requests across batch, single, CID, and YDK!
    fetchCalls = [];
    resetCardInfoMemoryCacheForTests('hash_v1');

    await fetchCardInfoBatch([{ id: 12950, name: '灰流丽' }]);
    const single = await fetchCardInfo('灰流丽', 12950);
    const byCid = await fetchCardInfoByCids([12950]);
    const byPw = await fetchCardInfoByPasswords(['14558127']);

    assert.equal(fetchCalls.length, 0, 'all four lookup paths must hit persisted cache with 0 network requests');
    assert.equal(single?.password, 14558127);
    assert.equal(byCid['12950']?.password, 14558127);
    assert.equal(byPw.get('14558127')?.konamiId, 12950);

    // 3. Simulate card_data update (hash_v1 -> hash_v2) -> old cache is wiped automatically and fresh data is fetched!
    fetchCalls = [];
    resetCardInfoMemoryCacheForTests('hash_v2');
    await fetchCardInfoBatch([{ id: 12950, name: '灰流丽' }]);
    assert.equal(fetchCalls.length, 1, 'must re-fetch after card_data version hash changes');
    assert.equal(persistedHash, 'hash_v2');
});

test('card image split & fetchApi EO->CF circuit breaker behave accurately for China vs Overseas', async () => {
    const origWin = globalThis.window;
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
        // 1. Overseas client (en-US) -> all images go to img.get-deck.com, API goes straight to api.get-deck.com
        globalThis.window = {};
        Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true });
        // Force non-UTC+8 offset check fallback via mock if local machine is UTC+8:
        const origTz = Date.prototype.getTimezoneOffset;
        Date.prototype.getTimezoneOffset = () => 0;
        try {
            assert.equal(configMod.getCardImageUrl(89631139, 'zh'), 'https://img.get-deck.com/zh/89631139');
            assert.equal(configMod.getCardImageUrl(89631139, 'ja'), 'https://img.get-deck.com/ja/89631139');
            assert.equal(configMod.getCardImageUrl(89631139, 'en'), 'https://img.get-deck.com/en/89631139');
        } finally {
            Date.prototype.getTimezoneOffset = origTz;
        }

        // 2. Domestic client (zh-CN) -> zh/ja display uses UpYun momobako, en & ShareModal CORS use img.get-deck.com
        Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
        assert.equal(configMod.getCardImageUrl(89631139, 'zh'), 'https://cdn.233.momobako.com/ygoimg/sc/89631139.webp');
        assert.equal(configMod.getCardImageUrl(89631139, 'ja'), 'https://cdn.233.momobako.com/ygoimg/jp/89631139.webp');
        assert.equal(configMod.getCardImageUrl(89631139, 'en'), 'https://img.get-deck.com/en/89631139');
        assert.equal(configMod.getCorsCardImageUrl(89631139, 'zh'), 'https://img.get-deck.com/zh/89631139');
        assert.equal(configMod.getCardThumbnailUrl(89631139, 'zh', 'half'), 'https://cdn.233.momobako.com/ygoimg/sc/89631139.webp!half');
        assert.equal(configMod.getCardThumbnailUrl(89631139, 'zh', 'mini'), 'https://cdn.233.momobako.com/ygoimg/sc/89631139.webp!thumb2');
        assert.equal(
            configMod.resolveFallbackCardImageUrl('https://cdn.233.momobako.com/ygoimg/sc/89631139.webp'),
            'https://img.get-deck.com/zh/89631139',
        );
        assert.equal(
            configMod.resolveFallbackCardImageUrl('https://cdn.233.momobako.com/ygoimg/sc/89631139.webp!half'),
            'https://img.get-deck.com/zh/89631139',
        );

        // 3. fetchApi tries eo-api.get-deck.com first in China, falls back on 5xx/network error, and opens 60s circuit breaker
        configMod.resetApiCircuitForTests();
        const hitUrls = [];
        globalThis.fetch = async (url) => {
            hitUrls.push(url);
            if (url.startsWith('https://eo-api.get-deck.com')) {
                return new Response('Upstream error', { status: 502 });
            }
            return Response.json({ deckCount: 12345 });
        };

        const r1 = await configMod.fetchApi('/stats');
        assert.equal((await r1.json()).deckCount, 12345);
        assert.deepEqual(hitUrls, ['https://eo-api.get-deck.com/stats', 'https://api.get-deck.com/stats']);

        // Second call within 60s cooldown skips eo-api immediately (0 wasted RTT!)
        hitUrls.length = 0;
        const r2 = await configMod.fetchApi('/stats');
        assert.equal((await r2.json()).deckCount, 12345);
        assert.deepEqual(hitUrls, ['https://api.get-deck.com/stats']);

        // 4. Business JSON 503/500 from Worker (e.g. Konami outage / accounts cooling down) returns immediately without tripping EO circuit or double-POSTing
        assert.equal(configMod.DECK_CODE_API_PATH, '/v2/deck-code');
        assert.equal(configMod.getDeckDetailApiPath('68wbn96'), '/v2/deck/68wbn96');
        configMod.resetApiCircuitForTests();
        hitUrls.length = 0;
        globalThis.fetch = async (url) => {
            hitUrls.push(url);
            if (url.endsWith('/v2/deck-code')) {
                return Response.json({ error: 'All accounts failed: upstream_http_503' }, { status: 503 });
            }
            return Response.json({ deckCount: 999 });
        };

        const r3 = await configMod.fetchApi(configMod.DECK_CODE_API_PATH, { method: 'POST', body: '{}' });
        assert.equal(r3.status, 503);
        assert.deepEqual(hitUrls, ['https://eo-api.get-deck.com/v2/deck-code']);

        // Subsequent request still uses healthy eo-api (circuit remained closed)
        hitUrls.length = 0;
        const r4 = await configMod.fetchApi('/stats');
        assert.equal((await r4.json()).deckCount, 999);
        assert.deepEqual(hitUrls, ['https://eo-api.get-deck.com/stats']);
    } finally {
        globalThis.window = origWin;
        if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    }
});

test('getDeckCounts waits until card metadata is ready and accurately counts Main vs Extra Deck', async () => {
    resetCardInfoMemoryCacheForTests('deck_counts_v1');
    const mockCards = [
        { matches: [{ id: 12950, name: '灰流丽' }], selectedMatchIndex: 0 },
        { matches: [{ id: 12950, name: '灰流丽' }], selectedMatchIndex: 0 },
        { matches: [{ id: 14676, name: 'I：P百变莱娜' }], selectedMatchIndex: 0 },
    ];

    // Before metadata arrives -> returns null (never flashes bogus 3 Main / 0 Extra)
    assert.equal(getDeckCounts(mockCards), null);

    // Partial metadata -> still null
    globalCardInfoCache['灰流丽'] = { password: 14558127, card_type: 'Monster', monster_type_line: 'Zombie / Tuner / Effect' };
    assert.equal(getDeckCounts(mockCards), null);

    // Full metadata ready -> accurate Main + Extra breakdown
    globalCardInfoCache['I：P百变莱娜'] = { password: 65741786, card_type: 'Monster', monster_type_line: 'Cyberse / Link / Effect' };
    assert.deepEqual(getDeckCounts(mockCards), { main: 2, extra: 1 });
});
