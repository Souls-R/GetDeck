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

const configSrc = (await readFile(new URL('../app/config.ts', import.meta.url), 'utf8'))
    .replace("'./utils/browserSafe'", `'${browserSafeDataUrl}'`);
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
const cardApiDataUrl = `data:text/javascript;base64,${Buffer.from(cardApiJs).toString('base64')}`;
const {
    normalizeYdkPassword,
    fetchCardInfoByPasswords,
    fetchCardInfoBatch,
    fetchCardInfo,
    fetchCardInfoByCids,
    globalCardInfoCache,
    getDeckCounts,
    getCardBadges,
    buildCardInfoFromYgocdb,
    resetCardInfoMemoryCacheForTests,
} = await import(cardApiDataUrl);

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

        // 3a. China client races cf vs eo on initial /stats: faster cf wins, aborts slow eo leg immediately, and locks cf for subsequent calls (including POST /v2/deck-code)
        configMod.resetApiCircuitForTests();
        const hitUrls = [];
        let eoAborted = false;
        globalThis.fetch = async (url, init) => {
            hitUrls.push(url);
            if (url.startsWith('https://eo-api.get-deck.com')) {
                await new Promise((resolve, reject) => {
                    const t = setTimeout(resolve, 120);
                    init?.signal?.addEventListener('abort', () => {
                        clearTimeout(t);
                        eoAborted = true;
                        reject(new Error('Aborted'));
                    }, { once: true });
                });
                return Response.json({ deckCount: 111 });
            }
            await new Promise((r) => setTimeout(r, 10));
            return Response.json({ deckCount: 222 });
        };

        const fastWin = await configMod.fetchApi('/stats');
        assert.equal((await fastWin.json()).deckCount, 222);
        assert.equal(eoAborted, true, 'slower losing leg must be aborted immediately once faster channel wins');

        // Subsequent read AND write requests go single-path straight to locked winner (api.get-deck.com)
        hitUrls.length = 0;
        const lockedRead = await configMod.fetchApi('/cards/query', { method: 'POST', body: '{"ids":[4007]}' });
        assert.equal(lockedRead.status, 200);
        const lockedWrite = await configMod.fetchApi(configMod.DECK_CODE_API_PATH, { method: 'POST', body: '{}' });
        assert.equal(lockedWrite.status, 200);
        assert.deepEqual(hitUrls, [
            'https://api.get-deck.com/cards/query',
            'https://api.get-deck.com/v2/deck-code',
        ]);

        // 3b. Bidirectional failover: if locked winner (cf) drops mid-session (e.g. VPN turned off / network reset), automatically fails over to eo-api and flips winner to eo
        hitUrls.length = 0;
        globalThis.fetch = async (url) => {
            hitUrls.push(url);
            if (url.startsWith('https://api.get-deck.com')) {
                throw new TypeError('Failed to fetch (CF blocked)');
            }
            return Response.json({ deckCount: 777 });
        };
        const failoverToEo = await configMod.fetchApi('/stats');
        assert.equal((await failoverToEo.json()).deckCount, 777);
        assert.deepEqual(hitUrls, ['https://api.get-deck.com/stats', 'https://eo-api.get-deck.com/stats']);

        // Next call goes straight to eo-api without re-hitting blocked cf
        hitUrls.length = 0;
        const stickyEo = await configMod.fetchApi('/stats');
        assert.equal((await stickyEo.json()).deckCount, 777);
        assert.deepEqual(hitUrls, ['https://eo-api.get-deck.com/stats']);

        // 3c. Initial race where eo-api returns 502 gateway error -> cf wins seamlessly and opens 60s circuit on eo-api
        configMod.resetApiCircuitForTests();
        hitUrls.length = 0;
        globalThis.fetch = async (url) => {
            hitUrls.push(url);
            if (url.startsWith('https://eo-api.get-deck.com')) {
                return new Response('Upstream error', { status: 502 });
            }
            return Response.json({ deckCount: 12345 });
        };

        const r1 = await configMod.fetchApi('/stats');
        assert.equal((await r1.json()).deckCount, 12345);
        assert.equal(hitUrls.length, 2);

        // Second call within cooldown uses locked healthy cf only (0 wasted RTT!)
        hitUrls.length = 0;
        const r2 = await configMod.fetchApi('/stats');
        assert.equal((await r2.json()).deckCount, 12345);
        assert.deepEqual(hitUrls, ['https://api.get-deck.com/stats']);

        // 4. Cold non-probe request (POST /v2/deck-code or GET /v2/deck/:code) NEVER double-sends, and business JSON 503/500 returns immediately without tripping circuit or double-POSTing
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

        // Subsequent non-probe request (/v2/deck/:code) also runs single-path because eo circuit remained closed
        hitUrls.length = 0;
        const r4 = await configMod.fetchApi(configMod.getDeckDetailApiPath('68wbn96'));
        assert.equal(r4.status, 200);
        assert.deepEqual(hitUrls, ['https://eo-api.get-deck.com/v2/deck/68wbn96']);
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

test('evaluateDeckDiagnostics flags box/zone outliers, unpacked MD banlist violations, >3 copies, and deck size limits with zero false positives on clean decks', async () => {
    const mdRegJson = await readFile(new URL('../public/md_regulation.json', import.meta.url), 'utf8');
    const mdRegDataUrl = `data:text/javascript;base64,${Buffer.from(`export default ${mdRegJson};`).toString('base64')}`;

    const cardNameSrc = (await readFile(new URL('../app/i18n/cardName.ts', import.meta.url), 'utf8'))
        .replace("'../utils/cardApi'", `'${cardApiDataUrl}'`);
    const cardNameJs = ts.transpileModule(cardNameSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const cardNameDataUrl = `data:text/javascript;base64,${Buffer.from(cardNameJs).toString('base64')}`;

    const diagSrc = (await readFile(new URL('../app/utils/deckDiagnostics.ts', import.meta.url), 'utf8'))
        .replace("'../../public/md_regulation.json'", `'${mdRegDataUrl}'`)
        .replace("'../i18n/cardName'", `'${cardNameDataUrl}'`);
    const diagJs = ts.transpileModule(diagSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const diagDataUrl = `data:text/javascript;base64,${Buffer.from(diagJs).toString('base64')}`;
    const { evaluateDeckDiagnostics } = await import(diagDataUrl);

    const makeBox = (row, col, w = 80, h = 116) => ({
        x1: 100 + col * 85,
        y1: 50 + row * 125,
        x2: 100 + col * 85 + w,
        y2: 50 + row * 125 + h,
        conf: 0.96,
    });

    const infoMap = {};
    // 1. Clean 40 Main + 15 Extra deck (including normal monster Dark Magician 4041 x3!) -> 0 risks!
    const cleanCards = [];
    for (let i = 0; i < 40; i++) {
        const isDm = i < 3;
        const cid = isDm ? 4041 : 20000 + Math.floor(i / 2);
        const name = isDm ? '黑魔导' : `主卡测试_${Math.floor(i / 2)}`;
        infoMap[name] = {
            password: 30000000 + cid,
            card_type: isDm ? 'Monster' : 'Spell',
            monster_type_line: isDm ? 'Spellcaster / Normal' : undefined,
            name: { zh: name },
            text: {},
        };
        cleanCards.push({
            box: makeBox(Math.floor(i / 10), i % 10),
            index: cleanCards.length,
            matches: [
                { id: cid, name, distance: 22, cardType: 'standard', dbHash: '' },
                { id: 99999, name: '其他卡', distance: 88, cardType: 'standard', dbHash: '' },
            ],
            selectedMatchIndex: 0,
            hashStandard: '',
            hashPendulum: '',
        });
    }
    for (let j = 0; j < 15; j++) {
        const cid = 21000 + j;
        const name = `额外测试_${j}`;
        infoMap[name] = {
            password: 50000000 + cid,
            card_type: 'Monster',
            monster_type_line: 'Cyberse / Link / Effect',
            name: { zh: name },
            text: {},
        };
        cleanCards.push({
            box: makeBox(4 + Math.floor(j / 10), j % 10),
            index: cleanCards.length,
            matches: [
                { id: cid, name, distance: 18, cardType: 'standard', dbHash: '' },
                { id: 99998, name: '其他额外', distance: 92, cardType: 'standard', dbHash: '' },
            ],
            selectedMatchIndex: 0,
            hashStandard: '',
            hashPendulum: '',
        });
    }

    const cleanRes = evaluateDeckDiagnostics(cleanCards, infoMap, { sourceType: 'image', locale: 'zh' });
    assert.equal(cleanRes.risks.length, 0);
    assert.equal(cleanRes.cardSeverity.size, 0);

    // 2. Inject real-world failure modes:
    // - Large preview box outlier (3x area) recognized as Extra monster -> pushes Extra to 16!
    // - Forbidden card Last Will (4885) with high pHash distance 94
    // - Maxx "C" (9455, Limited=1 in unpacked md_regulation.json) x2
    // - 4th copy of Dark Magician via overframe CID 23487 (same password -> merged > 3 copies!)
    const noisyCards = structuredClone(cleanCards);
    infoMap['遗言状'] = { password: 85602018, card_type: 'Spell', name: { zh: '遗言状' }, text: {} };
    infoMap['增殖的Z'] = { password: 23434538, card_type: 'Monster', monster_type_line: 'Insect / Effect', name: { zh: '增殖的Z' }, text: {} };
    infoMap['重编梁龙'] = { password: 32995276, card_type: 'Monster', monster_type_line: 'Dinosaur / Link / Effect', name: { zh: '重编梁龙' }, text: {} };

    // Replace slot 10 with Forbidden Last Will (4885) at high pHash distance 94
    noisyCards[10].matches = [
        { id: 4885, name: '遗言状', distance: 94, cardType: 'standard', dbHash: '' },
        { id: 5328, name: '增援', distance: 96, cardType: 'standard', dbHash: '' },
    ];
    // Replace slot 11 with Extra monster inside Main Deck row 1 (zone mismatch!)
    noisyCards[11].matches = [
        { id: 13764, name: '重编梁龙', distance: 30, cardType: 'standard', dbHash: '' },
    ];
    // Replace slots 12 & 13 with Maxx "C" (9455) x2 (exceeds MD limit=1)
    noisyCards[12].matches = [{ id: 9455, name: '增殖的Z', distance: 20, cardType: 'standard', dbHash: '' }];
    noisyCards[13].matches = [{ id: 9455, name: '增殖的Z', distance: 20, cardType: 'standard', dbHash: '' }];
    // Add 4th Dark Magician via overframe CID 23487 + huge left-side preview box!
    noisyCards.push({
        box: { x1: 5, y1: 40, x2: 225, y2: 360, conf: 0.91 },
        index: noisyCards.length,
        matches: [{ id: 23487, name: '黑魔导', distance: 25, cardType: 'standard', dbHash: '' }],
        selectedMatchIndex: 0,
        hashStandard: '',
        hashPendulum: '',
    });

    const noisyRes = evaluateDeckDiagnostics(noisyCards, infoMap, { sourceType: 'image', locale: 'zh' });
    const categories = noisyRes.risks.map((r) => r.category);
    assert.ok(categories.includes('extra_over_15'));
    assert.ok(categories.includes('spatial_or_box_outlier'));
    assert.ok(categories.includes('over_three_copies'));
    assert.ok(categories.includes('md_forbidden'));
    assert.ok(categories.includes('md_limit_exceeded'));
    assert.ok(categories.includes('low_confidence'));
    assert.equal(noisyRes.cardSeverity.get(10), 'high');
    assert.equal(noisyRes.cardSeverity.get(11), 'high');
    assert.equal(noisyRes.cardSeverity.get(12), 'medium');
    assert.equal(noisyRes.cardSeverity.get(noisyCards.length - 1), 'high');
});

test('buildCardInfoFromYgocdb decodes Pendulum scales, Link arrows, and Xyz ranks without corrupted level/def badges', () => {
    // 1. Odd-Eyes Pendulum Dragon: raw level = 67371015 (0x04040007 -> scale 4, level 7)
    const oddEyes = buildCardInfoFromYgocdb({
        cid: 11213,
        id: 16178681,
        md_name: '异色眼灵摆龙',
        data: { type: 0x1000021, atk: 2500, def: 2000, level: 67371015, race: 0x2000, attribute: 0x20 },
        text: { pdesc: '灵摆效果文本', desc: '怪兽效果文本' },
    });
    assert.equal(oddEyes.cardInfo.level, 7);
    assert.equal(oddEyes.cardInfo.pendulum_scale, 4);
    assert.deepEqual(getCardBadges(oddEyes.cardInfo, 'zh'), ['怪兽/灵摆/效果', '龙/暗 ★7', '2500/2000']);

    // 2. I:P Masquerena: Link-2, def=5 (Bottom-Left 0x1 | Bottom-Right 0x4 = 5) -> LINK-2 & 800 (no /5!)
    const ip = buildCardInfoFromYgocdb({
        cid: 14676,
        id: 65741786,
        md_name: 'I：P百变莱娜',
        data: { type: 0x4000021, atk: 800, def: 5, level: 2, race: 0x1000000, attribute: 0x20 },
        text: { desc: '连接效果' },
    });
    assert.equal(ip.cardInfo.level, undefined);
    assert.equal(ip.cardInfo.def, undefined);
    assert.deepEqual(ip.cardInfo.link_arrows, ['Bottom-Left', 'Bottom-Right']);
    assert.deepEqual(getCardBadges(ip.cardInfo, 'zh'), ['怪兽/链接/效果', '电子界/暗 LINK-2', '800']);

    // 3. Zeus: Xyz Rank 12 -> ☆12 instead of ★12
    const zeus = buildCardInfoFromYgocdb({
        cid: 15524,
        id: 90448279,
        md_name: '天霆号 阿宙斯',
        data: { type: 0x800021, atk: 3000, def: 3000, level: 12, race: 0x20, attribute: 0x10 },
        text: { desc: '超量效果' },
    });
    assert.equal(zeus.cardInfo.rank, 12);
    assert.equal(zeus.cardInfo.level, undefined);
    assert.deepEqual(getCardBadges(zeus.cardInfo, 'zh'), ['怪兽/超量/效果', '机械/光 ☆12', '3000/3000']);
});
