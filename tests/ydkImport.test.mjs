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

test('CID, batch, individual, password and fallback lookups all request just the current language', async () => {
    await fetchCardInfoBatch([{ id: 4007, name: 'Blue-Eyes' }]);
    await fetchCardInfo('Dark Magician', 4041);
    await fetchCardInfoByCids([5000]);
    await fetchCardInfoByPasswords(['00423585', '14558128']);
    const queries = fetchCalls.filter(c => c.url.endsWith('/cards/query')).map(c => c.body);
    assert.deepEqual(queries.map(q => q.ids), [[4007], [4041], [5000], [423585, 14558128], [12950]]);
    assert.equal(queries[3].id_type, 'password');
    for (const query of queries) {
        assert.deepEqual(query.langs, ['zh-CN']);
        assert.equal(query.lang, undefined);
    }
});

function localizedResponse(lang, ids = [12950]) {
    const cards = {};
    for (const cid of ids) {
        cards[cid] = {
            konami_id: cid, password: 14558127, card_type: 'Monster',
            name: { [lang]: 'name-' + lang }, text: { [lang]: 'text-' + lang },
            pendulum_effect: { [lang]: 'pe-' + lang },
        };
    }
    return Response.json({ cards });
}

test('rapid language changes coalesce matching CIDs, merge out of order and survive a reload', async () => {
    const stored = new Map();
    setCardInfoPersistenceAdapterForTests({
        async loadAll() { return structuredClone([...stored.values()]); },
        async saveMany(_, records) { for (const r of records) stored.set(r.cid, structuredClone(r)); },
    });
    const pending = new Map();
    const calls = [];
    globalThis.fetch = async (_, options) => {
        const { langs, ids } = JSON.parse(options.body);
        calls.push([langs, ids]);
        return new Promise(resolve => pending.set(langs[0], resolve));
    };
    const en = fetchCardInfoByCids([12950], 'en');
    const ja = fetchCardInfo('灰流丽', 12950, 'ja');
    const enAgain = fetchCardInfo('灰流丽', 12950, 'en');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [[['en'],[12950]], [['ja'],[12950]]]);
    pending.get('ja')(localizedResponse('ja'));
    const info = await ja;
    pending.get('en')(localizedResponse('en'));
    await Promise.all([en,enAgain]);
    assert.deepEqual(info.text, { ja:'text-ja', en:'text-en' });
    assert.equal(info.name.zh, '灰流丽');
    assert.deepEqual(info.pendulum_effect, { ja:'pe-ja', en:'pe-en' });
    resetCardInfoMemoryCacheForTests();
    await fetchCardInfoByPasswords(['14558127'],'en');
    await fetchCardInfoByCids([12950],'ja');
    assert.equal(calls.length,2);
    globalThis.fetch = async (_,options) => {
        assert.deepEqual(JSON.parse(options.body).langs, ['zh-CN']);
        return localizedResponse('zh-CN');
    };
    const merged = await fetchCardInfo('灰流丽',12950,'zh');
    assert.deepEqual(merged.text, { zh:'text-zh-CN', ja:'text-ja', en:'text-en' });
    assert.equal(merged.name.en, 'name-en');
    assert.equal(merged.name.ja, 'name-ja');
});

test('legacy trilingual records stay usable and an absent translation only counts after a successful query', async () => {
    setCardInfoPersistenceAdapterForTests({
        async loadAll() { return [{cid:'4007',name:'old',password:1,cardInfo:{password:1,name:{zh:'old'},text:{en:'existing'}}}]; },
        async saveMany() {},
    });
    for (const locale of ['zh','en','ja']) await fetchCardInfo('old',4007,locale);
    assert.equal(fetchCalls.length,0);
    let requests = 0;
    globalThis.fetch = async () => {
        requests++;
        return Response.json({cards:{12950:{konami_id:12950,password:14558127,card_type:'Monster',name:{},text:{}}}});
    };
    await fetchCardInfo('灰流丽',12950,'ja');
    await fetchCardInfoByCids([12950],'ja');
    assert.equal(requests,1);
    await fetchCardInfoByCids([12950],'en');
    assert.equal(requests,2);
});

test('known alt-art passwords reuse their CID for translations without another external lookup', async () => {
    const first = await fetchCardInfoByPasswords(['14558128'], 'zh');
    assert.equal(first.get('14558128').konamiId, 12950);
    fetchCalls = [];
    const second = await fetchCardInfoByPasswords(['14558128'], 'ja');
    assert.equal(second.get('14558128').cardInfo.name.ja, '灰流うらら');
    await fetchCardInfoByPasswords(['14558128'], 'zh');
    assert.deepEqual(fetchCalls.map(c => c.body), [{ids:[12950], langs:['ja']}]);
});

test('only missing CIDs load after a language switch; more than 200 IDs are chunked', async () => {
    const sent = [];
    globalThis.fetch = async (_, options) => {
        const {langs,ids} = JSON.parse(options.body);
        sent.push([langs,ids]);
        return localizedResponse(langs[0],ids);
    };
    const ids = Array.from({length:205},(_,i)=>4000+i);
    await fetchCardInfoByCids(ids,'en');
    await fetchCardInfoByCids([4000],'ja');
    await fetchCardInfoByCids([4000,4001,4002],'ja');
    await fetchCardInfoByCids(ids,'en');
    assert.deepEqual(sent,[[['en'],ids.slice(0,200)],[['en'],ids.slice(200)],[['ja'],[4000]],[['ja'],[4001,4002]]]);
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

test('Master Duel deterministic sort-order heuristic catches interior misrecognitions, auto-refines near-ties, and has 0 false positives on Pendulum, dragged tail cards, or YGOPro screenshots', async () => {
    const mdRegRaw = await readFile(new URL('../public/md_regulation.json', import.meta.url), 'utf8');
    const mdRegDataUrl = `data:text/javascript;base64,${Buffer.from(`export default ${mdRegRaw};`).toString('base64')}`;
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
    const { evaluateDeckDiagnostics, autoRefineRecognizedCardsByMdSort } = await import(
        `data:text/javascript;base64,${Buffer.from(diagJs).toString('base64')}`
    );

    assert.deepEqual(
        getCardBadges({ password: 24224830, card_type: 'Spell', property: 'Quick-Play', name: { zh: '墓穴指名者' }, text: {} }, 'zh'),
        ['魔法/速攻']
    );

    const makeBox = (row, col, w = 80, h = 116) => ({
        x1: 100 + col * 85,
        y1: 50 + row * 125,
        x2: 100 + col * 85 + w,
        y2: 50 + row * 125 + h,
        conf: 0.96,
    });

    const infoMap = {
        黑魔导: { password: 46986414, card_type: 'Monster', monster_type_line: 'Spellcaster / Normal', level: 7, name: { zh: '黑魔导' }, text: {} },
        土瓶草蟾蜍: { password: 10000001, card_type: 'Monster', monster_type_line: 'Plant / Pendulum / Effect', level: 1, name: { zh: '土瓶草蟾蜍' }, text: {} },
        小丑与锁鸟: { password: 94145021, card_type: 'Monster', monster_type_line: 'Spellcaster / Effect', level: 1, name: { zh: '小丑与锁鸟' }, text: {} },
        蜂兰蝎: { password: 10000002, card_type: 'Monster', monster_type_line: 'Plant / Effect', level: 3, name: { zh: '蜂兰蝎' }, text: {} },
        屋敷童子: { password: 73642296, card_type: 'Monster', monster_type_line: 'Zombie / Tuner / Effect', level: 3, name: { zh: '屋敷童子' }, text: {} },
        软绵雀精: { password: 42141493, card_type: 'Monster', monster_type_line: 'Winged Beast / Effect', level: 4, name: { zh: '软绵雀精' }, text: {} },
        黏菖蒲螳螂: { password: 10000003, card_type: 'Monster', monster_type_line: 'Plant / Pendulum / Effect', level: 8, name: { zh: '黏菖蒲螳螂' }, text: {} },
        尼比鲁: { password: 27204311, card_type: 'Monster', monster_type_line: 'Rock / Effect', level: 11, name: { zh: '尼比鲁' }, text: {} },
        超魔剑士: { password: 10000004, card_type: 'Monster', monster_type_line: 'Spellcaster / Ritual / Effect', level: 8, name: { zh: '超魔剑士' }, text: {} },
        皮瑞雷斯地图: { password: 10000005, card_type: 'Spell', property: 'Normal', name: { zh: '皮瑞雷斯地图' }, text: {} },
        三战之才: { password: 25311006, card_type: 'Spell', property: 'Normal', name: { zh: '三战之才' }, text: {} },
        魔法效果之剑: { password: 10000006, card_type: 'Spell', property: 'Equip', name: { zh: '魔法效果之剑' }, text: {} },
        神艺学都: { password: 74733322, card_type: 'Spell', property: 'Field', name: { zh: '神艺学都' }, text: {} },
        光与暗的仪式: { password: 10000007, card_type: 'Spell', property: 'Ritual', name: { zh: '光与暗的仪式' }, text: {} },
        腐朽的祭仪要录: { password: 10000008, card_type: 'Spell', property: 'Continuous', name: { zh: '腐朽的祭仪要录' }, text: {} },
        黑之魔导的帘布: { password: 10000009, card_type: 'Spell', property: 'Quick-Play', name: { zh: '黑之魔导的帘布' }, text: {} },
        无限泡影: { password: 10045474, card_type: 'Trap', property: 'Normal', name: { zh: '无限泡影' }, text: {} },
        神之密告: { password: 10000011, card_type: 'Trap', property: 'Counter', name: { zh: '神之密告' }, text: {} },
        双心切换: { password: 10000012, card_type: 'Trap', property: 'Continuous', name: { zh: '双心切换' }, text: {} },
        // Extra Deck
        毁灭黑魔术师: { password: 20000001, card_type: 'Monster', monster_type_line: 'Spellcaster / Fusion / Effect', level: 8, name: { zh: '毁灭黑魔术师' }, text: {} },
        虹光之宣告者: { password: 79606837, card_type: 'Monster', monster_type_line: 'Fairy / Synchro / Effect', level: 4, name: { zh: '虹光之宣告者' }, text: {} },
        鲜花之女男爵: { password: 84815190, card_type: 'Monster', monster_type_line: 'Warrior / Synchro / Effect', level: 10, name: { zh: '鲜花之女男爵' }, text: {} },
        御影志士: { password: 20000002, card_type: 'Monster', monster_type_line: 'Rock / Xyz / Effect', rank: 4, name: { zh: '御影志士' }, text: {} },
        银河眼光子卿: { password: 20000003, card_type: 'Monster', monster_type_line: 'Warrior / Xyz / Effect', rank: 8, name: { zh: '银河眼光子卿' }, text: {} },
        纳祭魔阿尼玛: { password: 94259633, card_type: 'Monster', monster_type_line: 'Spellcaster / Link / Effect', link_arrows: ['Top'], name: { zh: '纳祭魔阿尼玛' }, text: {} },
        小夜骑士: { password: 29301450, card_type: 'Monster', monster_type_line: 'Warrior / Link / Effect', link_arrows: ['Left', 'Right'], name: { zh: '小夜骑士' }, text: {} },
        防火墙龙: { password: 5043010, card_type: 'Monster', monster_type_line: 'Cyberse / Link / Effect', link_arrows: ['Top', 'Bottom', 'Left', 'Right'], name: { zh: '防火墙龙' }, text: {} },
        // Misrecognition & dragged-tail test cards
        变形斗士打火机: { password: 30000001, card_type: 'Monster', monster_type_line: 'Pyro / Tuner / Effect', level: 3, name: { zh: '变形斗士打火机' }, text: {} },
        禁忌的圣衣: { password: 27243130, card_type: 'Spell', property: 'Quick-Play', name: { zh: '禁忌的圣衣' }, text: {} },
        霸王之逆鳞: { password: 30000002, card_type: 'Trap', property: 'Normal', name: { zh: '霸王之逆鳞' }, text: {} },
        无垢预幻视: { password: 48739627, card_type: 'Spell', property: 'Normal', name: { zh: '无垢预幻视' }, text: {} },
    };

    const mainPlan = [
        '黑魔导',
        '土瓶草蟾蜍', '小丑与锁鸟', '小丑与锁鸟',
        '蜂兰蝎', '蜂兰蝎', '蜂兰蝎', '屋敷童子', '屋敷童子',
        '软绵雀精', '软绵雀精', '软绵雀精',
        '黏菖蒲螳螂',
        '尼比鲁', '尼比鲁',
        '超魔剑士', '超魔剑士', '超魔剑士',
        '皮瑞雷斯地图', '皮瑞雷斯地图', '皮瑞雷斯地图', '三战之才', '三战之才',
        '魔法效果之剑',
        '神艺学都', '神艺学都',
        '光与暗的仪式', '光与暗的仪式',
        '腐朽的祭仪要录', '腐朽的祭仪要录', '腐朽的祭仪要录',
        '黑之魔导的帘布', '黑之魔导的帘布', '黑之魔导的帘布',
        '无限泡影', '无限泡影', '无限泡影',
        '神之密告',
        '双心切换', '双心切换',
    ];
    const extraPlan = [
        '毁灭黑魔术师', '毁灭黑魔术师',
        '虹光之宣告者', '鲜花之女男爵',
        '御影志士', '银河眼光子卿',
        '纳祭魔阿尼玛', '纳祭魔阿尼玛',
        '小夜骑士', '小夜骑士', '小夜骑士',
        '防火墙龙', '防火墙龙',
    ];

    const buildGridDeck = (mNames, eNames) => {
        const out = [];
        mNames.forEach((name, i) => {
            out.push({
                box: makeBox(Math.floor(i / 10), i % 10),
                index: out.length,
                matches: [{ id: 50000 + i, name, distance: 24, cardType: 'standard', dbHash: '' }],
                selectedMatchIndex: 0,
                hashStandard: '',
                hashPendulum: '',
            });
        });
        const extraBaseRow = Math.ceil(mNames.length / 10) + 1;
        eNames.forEach((name, j) => {
            out.push({
                box: makeBox(extraBaseRow + Math.floor(j / 10), j % 10),
                index: out.length,
                matches: [{ id: 60000 + j, name, distance: 22, cardType: 'standard', dbHash: '' }],
                selectedMatchIndex: 0,
                hashStandard: '',
                hashPendulum: '',
            });
        });
        return out;
    };

    // 1. Clean 40 Main + 13 Extra MD-sorted deck (including Lv1 Effect Pendulum before Lv1/Lv3 Effect!) -> 0 risks
    const cleanDeck = buildGridDeck(mainPlan, extraPlan);
    const cleanDiag = evaluateDeckDiagnostics(cleanDeck, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(cleanDiag.risks.length, 0);
    assert.equal(cleanDiag.cardSeverity.size, 0);

    // 2. Newly dragged crisp tail card at end of Main ('无垢预幻视' Normal Spell after Continuous Trap, dist=24) & end of Extra ('纳祭魔阿尼玛' Link-1 after Link-4, dist=22) -> exempted, 0 risks!
    const tailDraggedDeck = buildGridDeck([...mainPlan, '无垢预幻视'], [...extraPlan, '纳祭魔阿尼玛']);
    const tailDiag = evaluateDeckDiagnostics(tailDraggedDeck, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(tailDiag.risks.length, 0, 'single crisp newly-dragged tail card in MD editor must not false-alarm');

    // 3. YGOPro descending-level screenshot (Monster Lv11 -> Lv8 -> Lv4 -> Lv3 -> Lv1, Link-4 -> Link-2 -> Link-1):
    //    - 0 canvas yellow/red borders (cardSeverity.size === 0, no sort_order_outlier)
    //    - Surfaces pre-generation modal reminder 'non_md_screenshot' (medium severity, empty cardIndices)
    //    - Does NOT trigger when imported via YDK (sourceType: 'ydk')
    const ygoproMain = [
        '尼比鲁', '尼比鲁', '黏菖蒲螳螂', '超魔剑士', '超魔剑士', '超魔剑士',
        '软绵雀精', '软绵雀精', '软绵雀精', '蜂兰蝎', '蜂兰蝎', '蜂兰蝎', '屋敷童子', '屋敷童子',
        '小丑与锁鸟', '小丑与锁鸟', '土瓶草蟾蜍', '土瓶草蟾蜍',
        ...mainPlan.slice(18),
    ];
    const ygoproExtra = [...extraPlan].reverse();
    const ygoproDeck = buildGridDeck(ygoproMain, ygoproExtra);
    const ygoproDiag = evaluateDeckDiagnostics(ygoproDeck, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(ygoproDiag.cardSeverity.size, 0, 'YGOPro screenshot must never paint canvas yellow/red sort borders');
    assert.equal(ygoproDiag.risks.some((r) => r.category === 'sort_order_outlier'), false);
    assert.deepEqual(
        ygoproDiag.risks.map((r) => ({ category: r.category, severity: r.severity, cardIndices: r.cardIndices })),
        [{ category: 'non_md_screenshot', severity: 'medium', cardIndices: [] }],
        'YGOPro screenshot must trigger dedicated non_md_screenshot pre-generation modal reminder'
    );

    const ygoproAsYdkDiag = evaluateDeckDiagnostics(ygoproDeck, infoMap, { sourceType: 'ydk', locale: 'zh', regulationOverride: {} });
    assert.equal(ygoproAsYdkDiag.risks.length, 0, 'YDK import must never trigger non_md_screenshot warning');

    // 3b. Custom archetype-grouped / unsorted external deckbuilder screenshot (interleaving Monster -> Spell -> Trap -> Monster, <=3 copies each)
    const unsortedMain = [
        '蜂兰蝎', '皮瑞雷斯地图', '无限泡影', '黑之魔导的帘布',
        '屋敷童子', '三战之才', '神之密告', '神艺学都',
        '软绵雀精', '腐朽的祭仪要录', '双心切换', '超魔剑士',
        '小丑与锁鸟', '光与暗的仪式', '无限泡影', '尼比鲁',
        '蜂兰蝎', '皮瑞雷斯地图', '黑之魔导的帘布', '屋敷童子',
        '软绵雀精', '三战之才', '腐朽的祭仪要录', '双心切换',
        '小丑与锁鸟', '神艺学都', '无限泡影', '超魔剑士',
        '蜂兰蝎', '皮瑞雷斯地图', '黑之魔导的帘布', '软绵雀精',
        '土瓶草蟾蜍', '魔法效果之剑', '光与暗的仪式', '尼比鲁',
        '黑魔导', '腐朽的祭仪要录', '无垢预幻视', '黏菖蒲螳螂',
    ];
    const unsortedDeck = buildGridDeck(unsortedMain, extraPlan);
    const unsortedDiag = evaluateDeckDiagnostics(unsortedDeck, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(unsortedDiag.cardSeverity.size, 0, 'unsorted external screenshot must not paint per-card yellow/red borders');
    assert.deepEqual(
        unsortedDiag.risks.map((r) => r.category),
        ['non_md_screenshot'],
        'unsorted external screenshot must surface non_md_screenshot reminder before generation'
    );

    // 3c. Noisy real MD screenshot (6 glare cards with distance=72 misrecognized out of order, while 34 crisp cards remain strictly MD-sorted) -> must NOT falsely claim non-MD screenshot!
    const glareMdDeck = buildGridDeck(mainPlan, extraPlan);
    for (const slot of [2, 5, 9, 13, 19, 25]) {
        glareMdDeck[slot].matches = [
            { id: 39993 + slot, name: slot < 18 ? '霸王之逆鳞' : '无垢预幻视', distance: 72, cardType: 'standard', dbHash: '' },
        ];
    }
    const glareMdDiag = evaluateDeckDiagnostics(glareMdDeck, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(
        glareMdDiag.risks.some((r) => r.category === 'non_md_screenshot'),
        false,
        'real MD screenshot with a few high-distance glare cards must not be misclassified as non-MD screenshot'
    );

    // 3d. Mono-bucket MD screenshot (40 Normal Spells, <=3 copies each + 15 Link-2 monsters, <=3 copies each) -> MD-compatible narrow buckets, 0 false positives!
    const monoInfoMap = { ...infoMap };
    const monoMainNames = [];
    for (let i = 0; i < 40; i++) {
        const nm = `通常魔法_${Math.floor(i / 2)}`;
        monoInfoMap[nm] = { password: 71000000 + Math.floor(i / 2), card_type: 'Spell', property: 'Normal', name: { zh: nm }, text: {} };
        monoMainNames.push(nm);
    }
    const monoExtraNames = [];
    for (let j = 0; j < 15; j++) {
        const nm = `连接二_${Math.floor(j / 2)}`;
        monoInfoMap[nm] = {
            password: 72000000 + Math.floor(j / 2),
            card_type: 'Monster',
            monster_type_line: 'Cyberse / Link / Effect',
            link_arrows: ['Left', 'Right'],
            name: { zh: nm },
            text: {},
        };
        monoExtraNames.push(nm);
    }
    const monoMdDeck = buildGridDeck(monoMainNames, monoExtraNames);
    const monoMdDiag = evaluateDeckDiagnostics(monoMdDeck, monoInfoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(monoMdDiag.risks.length, 0, 'mono-bucket MD deck must not trigger non_md_screenshot');

    // 4. Real-world interior misrecognitions:
    // - Slot 14 (2nd Nibiru Lv11, before Ritual Lv8) misrecognized as '变形斗士打火机' (Lv3, dist=68) with runner-up '尼比鲁' (dist=79 -> gap=11 > 6 so flagged with suggestion!)
    // - Slot 18 (1st Normal Spell) misrecognized as '禁忌的圣衣' (Quick-Play Spell, dist=52)
    // - Extra Slot 3 (Synchro Lv10 '鲜花之女男爵', between Synchro Lv4 and Xyz Rank 4) misrecognized as '防火墙龙' (Link-4, dist=70)
    const misrecDeck = buildGridDeck(mainPlan, extraPlan);
    misrecDeck[14].matches = [
        { id: 39991, name: '变形斗士打火机', distance: 68, cardType: 'standard', dbHash: '' },
        { id: 14741, name: '尼比鲁', distance: 79, cardType: 'standard', dbHash: '' },
    ];
    misrecDeck[18].matches = [
        { id: 39992, name: '禁忌的圣衣', distance: 52, cardType: 'standard', dbHash: '' },
    ];
    const extraSlot3Idx = mainPlan.length + 3;
    misrecDeck[extraSlot3Idx].matches = [
        { id: 13082, name: '防火墙龙', distance: 70, cardType: 'standard', dbHash: '' },
    ];

    const misrecDiag = evaluateDeckDiagnostics(misrecDeck, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    const sortRisk = misrecDiag.risks.find((r) => r.category === 'sort_order_outlier');
    assert.ok(sortRisk, 'must report sort_order_outlier risk item');
    assert.deepEqual(sortRisk.cardIndices, [14, 18, extraSlot3Idx]);
    assert.equal(misrecDiag.cardSeverity.get(14), 'high');
    assert.equal(misrecDiag.cardSeverity.get(18), 'medium');
    assert.equal(misrecDiag.cardSeverity.get(extraSlot3Idx), 'high');
    const slot14Anomaly = misrecDiag.cardAnomalies.get(14)?.find((a) => a.code === 'sort_order_outlier');
    assert.equal(slot14Anomaly?.suggestedName, '尼比鲁', 'must surface fitting runner-up candidate as suggestion');

    // 5. Near-tie auto-refinement: blurry slot 6 (between Lv3 '蜂兰蝎' and Lv3 '屋敷童子') has Top-1 '霸王之逆鳞' (Trap, dist=66) vs Top-2 '屋敷童子' (Lv3 Effect, dist=70, gap=4 <= 6)
    const nearTieDeck = buildGridDeck(mainPlan, extraPlan);
    nearTieDeck[6].matches = [
        { id: 39993, name: '霸王之逆鳞', distance: 66, cardType: 'standard', dbHash: '' },
        { id: 13587, name: '屋敷童子', distance: 70, cardType: 'standard', dbHash: '' },
    ];
    const refinedRes = autoRefineRecognizedCardsByMdSort(nearTieDeck, infoMap);
    assert.deepEqual(refinedRes.refinedIndices, [6]);
    assert.equal(refinedRes.cards[6].selectedMatchIndex, 1);
    const postRefineDiag = evaluateDeckDiagnostics(refinedRes.cards, infoMap, { sourceType: 'image', locale: 'zh', regulationOverride: {} });
    assert.equal(postRefineDiag.risks.length, 0);
});

test('Auto-ROI pre-locator, preview stripper, conditional Stage-2 zoom, and auto-view-crop handle widescreen, portrait black-bar, and pre-cropped screenshots cleanly', async () => {
    const recSrc = await readFile(new URL('../app/utils/recognition.ts', import.meta.url), 'utf8');
    const recJs = ts.transpileModule(recSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const {
        locateFastPreRoiFromRgba,
        stripGiantPreviewBoxes,
        computeStage2ZoomRoi,
        computeAutoViewCrop,
    } = await import(`data:text/javascript;base64,${Buffer.from(recJs).toString('base64')}`);

    // 1. Widescreen 16:9 (180x101 thumbnail -> 1920x1080) with monochrome left text panel (x=0..62) and colorful high-edge card grid (x=66..168)
    const sw = 180;
    const sh = 101;
    const wideRgba = new Uint8Array(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
            const p = (y * sw + x) * 4;
            if (x >= 66 && x <= 168 && y >= 12 && y <= 94) {
                // Simulated colorful 12-column card grid with alternating borders & high saturation
                const isCardEdge = (x - 66) % 8 === 0 || (y - 12) % 12 === 0;
                wideRgba[p] = isCardEdge ? 235 : 195;
                wideRgba[p + 1] = isCardEdge ? 210 : 75;
                wideRgba[p + 2] = isCardEdge ? 60 : 160;
            } else {
                // Dark monochrome left card-detail panel
                const v = x < 60 && y > 40 && y % 5 === 0 ? 55 : 22;
                wideRgba[p] = v;
                wideRgba[p + 1] = v;
                wideRgba[p + 2] = v + 4;
            }
            wideRgba[p + 3] = 255;
        }
    }
    const wideRoi = locateFastPreRoiFromRgba(wideRgba, sw, sh, 1920, 1080);
    assert.ok(wideRoi.x1 >= 500 && wideRoi.x1 <= 720, `expected wideRoi.x1 in [500,720], got ${wideRoi.x1}`);
    assert.ok(wideRoi.x2 >= 1760, `expected wideRoi.x2 >= 1760, got ${wideRoi.x2}`);

    // 2. Mobile portrait screenshot (82x180 thumbnail -> 1080x2340) with top/bottom black bars (y=0..56 and y=124..180)
    const pw = 82;
    const ph = 180;
    const portRgba = new Uint8Array(pw * ph * 4);
    for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
            const p = (y * pw + x) * 4;
            if (y >= 57 && y <= 123) {
                const edge = x % 7 === 0 || y % 10 === 0;
                portRgba[p] = edge ? 220 : 80;
                portRgba[p + 1] = edge ? 160 : 140;
                portRgba[p + 2] = edge ? 50 : 210;
            }
            portRgba[p + 3] = 255;
        }
    }
    const portRoi = locateFastPreRoiFromRgba(portRgba, pw, ph, 1080, 2340);
    assert.ok(portRoi.y1 >= 650 && portRoi.y1 <= 760, `expected top black bar stripped, got y1=${portRoi.y1}`);
    assert.ok(portRoi.y2 >= 1580 && portRoi.y2 <= 1690, `expected bottom black bar stripped, got y2=${portRoi.y2}`);

    // 2b. Tall vertical pre-cropped deck (e.g. Neuron 5x11 or partial vertical crop, 80x180 -> 460x1035, aspect=0.44 < 0.72)
    // with an Extra Deck header divider around y=118..126: must NOT clip top or bottom cards (snaps to [0, 0, 460, 1035])
    const tallCropRgba = new Uint8Array(80 * 180 * 4);
    for (let y = 0; y < 180; y++) {
        for (let x = 0; x < 80; x++) {
            const p = (y * 80 + x) * 4;
            const inHeaderGap = y >= 118 && y <= 126;
            if (!inHeaderGap && x >= 3 && x <= 76 && y >= 3 && y <= 176) {
                const edge = x % 14 === 0 || y % 16 === 0;
                tallCropRgba[p] = edge ? 230 : 180;
                tallCropRgba[p + 1] = edge ? 195 : 70;
                tallCropRgba[p + 2] = edge ? 55 : 165;
            } else {
                tallCropRgba[p] = 18;
                tallCropRgba[p + 1] = 26;
                tallCropRgba[p + 2] = 44;
            }
            tallCropRgba[p + 3] = 255;
        }
    }
    assert.deepEqual(
        locateFastPreRoiFromRgba(tallCropRgba, 80, 180, 460, 1035),
        { x1: 0, y1: 0, x2: 460, y2: 1035 },
        'tall vertical pre-cropped deck must remain 100% unclipped'
    );

    // 2c. Wide pre-cropped Extra-Deck-only 2-row crop (180x58 -> 850x270, aspect=3.15 > 1.18): must remain [0, 0, 850, 270]
    const wideCropRgba = new Uint8Array(180 * 58 * 4);
    for (let y = 0; y < 58; y++) {
        for (let x = 0; x < 180; x++) {
            const p = (y * 180 + x) * 4;
            const inRow2EmptyRight = y >= 30 && x >= 92;
            if (!inRow2EmptyRight && x >= 3 && x <= 176 && y >= 2 && y <= 55) {
                const edge = x % 17 === 0 || y % 26 === 0;
                wideCropRgba[p] = edge ? 225 : 155;
                wideCropRgba[p + 1] = edge ? 190 : 65;
                wideCropRgba[p + 2] = edge ? 60 : 185;
            } else {
                wideCropRgba[p] = 16;
                wideCropRgba[p + 1] = 24;
                wideCropRgba[p + 2] = 40;
            }
            wideCropRgba[p + 3] = 255;
        }
    }
    assert.deepEqual(
        locateFastPreRoiFromRgba(wideCropRgba, 180, 58, 850, 270),
        { x1: 0, y1: 0, x2: 850, y2: 270 },
        'wide pre-cropped Extra-Deck / Main-only image must remain 100% unclipped'
    );

    // 2d. 3-panel 16:9 MD Deck Editor (Left Card Detail [3..23%] + Center Deck [26.5..66%] + Right Card Trunk [69.5..96%]):
    // must isolate Center Deck and stop strictly inside both dark vertical gutters without bleeding into Right Card Trunk
    const threePanelRgba = new Uint8Array(220 * 124 * 4);
    for (let y = 0; y < 124; y++) {
        for (let x = 0; x < 220; x++) {
            const p = (y * 220 + x) * 4;
            const inLeftPreviewArt = x >= 8 && x <= 48 && y >= 18 && y <= 55;
            const inCenterDeck = x >= 58 && x <= 145 && y >= 18 && y <= 114;
            const inRightTrunk = x >= 153 && x <= 211 && y >= 22 && y <= 114;
            if (inLeftPreviewArt || inCenterDeck || inRightTrunk) {
                const edge = x % 9 === 0 || y % 14 === 0;
                threePanelRgba[p] = edge ? 235 : 170;
                threePanelRgba[p + 1] = edge ? 195 : 75;
                threePanelRgba[p + 2] = edge ? 65 : 195;
            } else {
                threePanelRgba[p] = 12;
                threePanelRgba[p + 1] = 18;
                threePanelRgba[p + 2] = 30;
            }
            threePanelRgba[p + 3] = 255;
        }
    }
    const threePanelRoi = locateFastPreRoiFromRgba(threePanelRgba, 220, 124, 1920, 1080);
    assert.ok(
        threePanelRoi.x1 >= Math.round((48 / 220) * 1920) && threePanelRoi.x1 <= Math.round(0.27 * 1920),
        `3-panel x1 (${threePanelRoi.x1}) must exclude Left Detail Panel (<= ${Math.round((48 / 220) * 1920)})`
    );
    assert.ok(
        threePanelRoi.x2 >= Math.round(0.655 * 1920) && threePanelRoi.x2 <= Math.round(0.695 * 1920),
        `3-panel x2 (${threePanelRoi.x2}) must stop inside right gutter before Right Card Trunk`
    );

    // 3. stripGiantPreviewBoxes removes 3x-area left preview card AND half-sliced border slivers while keeping all 60 grid cards
    const gridBoxes = [];
    for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 10; c++) {
            gridBoxes.push({
                x1: 394 + c * 50,
                y1: 118 + r * 82,
                x2: 394 + c * 50 + 49,
                y2: 118 + r * 82 + 73,
                conf: 0.96,
            });
        }
    }
    const giantPreview = { x1: 43, y1: 104, x2: 139, y2: 231, conf: 0.72 };
    const halfSlicedRightTrunkSliver = { x1: 910, y1: 174, x2: 928, y2: 247, conf: 0.91 };
    const stripped = stripGiantPreviewBoxes([giantPreview, halfSlicedRightTrunkSliver, ...gridBoxes]);
    assert.equal(stripped.length, 60);

    // 4. computeAutoViewCrop trims dead left space on 1024x742, but returns null on already-cropped 560x600 image
    const viewCrop = computeAutoViewCrop(gridBoxes, 1024, 742);
    assert.ok(viewCrop && viewCrop.x1 >= 350 && viewCrop.x2 <= 930);
    const tightBoxes = gridBoxes.map((b) => ({ ...b, x1: b.x1 - 370, x2: b.x2 - 370, y1: b.y1 - 80, y2: b.y2 - 80 }));
    assert.equal(computeAutoViewCrop(tightBoxes, 560, 560), null, 'already-cropped deck must not re-crop');

    // 5. computeStage2ZoomRoi returns null when strict === coarse on cropped region, and triggers when coarse finds 4+ extra low-conf cards in large frame
    assert.equal(
        computeStage2ZoomRoi(tightBoxes, tightBoxes, { x1: 0, y1: 0, x2: 560, y2: 560 }, 560, 560),
        null
    );
    const zoomRoi = computeStage2ZoomRoi(
        gridBoxes.slice(0, 40),
        gridBoxes,
        { x1: 0, y1: 0, x2: 1920, y2: 1080 },
        1920,
        1080
    );
    assert.ok(zoomRoi && zoomRoi.x1 >= 300, 'must trigger Stage-2 zoom ROI when coarse finds missed grid cards inside large frame');
});

test('evaluateDeckDiagnostics marks ONLY single-section over_three_copies (including alt-art via konami_id) as blocking', async () => {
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
    const { evaluateDeckDiagnostics } = await import(
        `data:text/javascript;base64,${Buffer.from(diagJs).toString('base64')}`
    );

    const makeCard = (idx, id, name) => ({
        index: idx,
        box: { x1: 10, y1: 10, x2: 60, y2: 80, conf: 0.95 },
        matches: [{ id, name, distance: 12, cardType: 'standard', dbHash: '' }],
        selectedMatchIndex: 0,
        hashStandard: '',
        hashPendulum: '',
    });

    // 2x canonical 12950 ("灰流丽") + 2x alt-art 3891 (even if given distinct placeholder names, unified by konami_id=12950)
    // + 1x forbidden card + under-40 main deck -> ONLY over_three_copies is blocking!
    const cards = [
        makeCard(0, 12950, '灰流丽'),
        makeCard(1, 12950, '灰流丽'),
        makeCard(2, 3891, '灰流丽(异画)'),
        makeCard(3, 3891, '灰流丽(异画)'),
        makeCard(4, 4844, '强欲之壶'),
    ];
    const infoMap = {
        '灰流丽': { konami_id: 12950, password: 14558127, card_type: 'Monster', name: { zh: '灰流丽' }, text: {} },
        '灰流丽(异画)': { konami_id: 12950, password: 0, card_type: 'Monster', name: { zh: '灰流丽' }, text: {} },
        '强欲之壶': { konami_id: 4844, password: 55144522, card_type: 'Spell', name: { zh: '强欲之壶' }, text: {} },
    };

    const res = evaluateDeckDiagnostics(cards, infoMap, {
        sourceType: 'ydk',
        locale: 'zh',
        regulationOverride: { '4844': 0 },
    });

    const overThree = res.risks.find((r) => r.category === 'over_three_copies');
    assert.ok(overThree, 'must detect 4 copies across original + alt-art via canonical konami_id');
    assert.equal(overThree.blocking, true, 'over_three_copies must be blocking');

    const nonOverThree = res.risks.filter((r) => r.category !== 'over_three_copies');
    assert.ok(nonOverThree.length >= 2, 'should still include main_under_40 and md_forbidden');
    for (const r of nonOverThree) {
        assert.ok(!r.blocking, `risk ${r.category} must remain non-blocking`);
    }
});

test('reconcileMdmYdkPasswords auto-corrects Master Duel Meta YDK exports while leaving YGOPro/MDPro3/GetDeck YDKs untouched', async () => {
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
    const {
        reconcileMdmYdkPasswords,
        rewriteMdmSwappedYdkText,
    } = await import(`data:text/javascript;base64,${Buffer.from(diagJs).toString('base64')}`);

    const mkMonster = (password, level) => ({
        cardInfo: {
            password: Number(password),
            card_type: 'Monster',
            monster_type_line: 'Spellcaster / Effect',
            level,
            name: { zh: password },
            text: {},
        },
    });
    const mkSpell = (password, property) => ({
        cardInfo: {
            password: Number(password),
            card_type: 'Spell',
            property,
            name: { zh: password },
            text: {},
        },
    });
    const mkTrap = (password, property) => ({
        cardInfo: {
            password: Number(password),
            card_type: 'Trap',
            property,
            name: { zh: password },
            text: {},
        },
    });

    // Camp A database truth: 74733322 = 神艺学都 (Field), 48739627 = 无垢预幻视 (Normal)
    const infoByPw = new Map([
        ['94145021', mkMonster('94145021', 1)],
        ['23434538', mkMonster('23434538', 2)],
        ['14558127', mkMonster('14558127', 3)],
        ['97556336', mkMonster('97556336', 4)],
        ['34541940', mkMonster('34541940', 7)],
        ['17473466', mkMonster('17473466', 12)],
        ['74011784', mkSpell('74011784', 'Normal')],
        ['25311006', mkSpell('25311006', 'Normal')],
        ['25661743', mkSpell('25661743', 'Normal')],
        ['51669847', mkSpell('51669847', 'Field')],
        ['74733322', mkSpell('74733322', 'Field')],   // 神艺学都
        ['48739627', mkSpell('48739627', 'Normal')],  // 无垢预幻视
        ['1122030', mkSpell('1122030', 'Continuous')],
        ['48130397', mkSpell('48130397', 'Quick-Play')],
        ['23599634', mkTrap('23599634', 'Normal')],
        ['44654994', mkTrap('44654994', 'Counter')],
    ]);

    // 1. Live MDM export playing BOTH Theorealize (74733322 in MDM) and Acropolis (48739627 in MDM)
    const mdmDualMain = [
        '94145021', '23434538', '14558127', '14558127', '97556336', '97556336', '34541940', '17473466',
        '74011784', '25311006',
        '74733322', // MDM Theorealize sitting inside Normal Spells!
        '25661743', '25661743',
        '51669847',
        '48739627', // MDM Acropolis sitting after Field Spell 51669847!
        '1122030', '48130397', '23599634', '44654994',
    ];
    const mdmDualRaw = `#created by \n#main\n${mdmDualMain.join('\n')}\n#extra\n27519978\n!side\n\n`;

    const dualRes = reconcileMdmYdkPasswords(mdmDualMain, infoByPw, { rawYdkText: mdmDualRaw });
    assert.equal(dualRes.swapped, true, 'must detect MDM clipboard paste with empty "#created by "');
    assert.equal(dualRes.main[10], '48739627', 'Normal Spell slot must become 48739627 (无垢预幻视)');
    assert.equal(dualRes.main[14], '74733322', 'Field Spell slot must become 74733322 (神艺学都)');

    const rewrittenText = rewriteMdmSwappedYdkText(mdmDualRaw);
    assert.ok(rewrittenText.includes('\n25311006\n48739627\n25661743\n'));
    assert.ok(rewrittenText.includes('\n51669847\n74733322\n1122030\n'));

    // 2. Stripped-header MDM paste (#main only) still reconciles when sort inversion proves Camp B swap
    const strippedRaw = `#main\n${mdmDualMain.join('\n')}\n#extra\n`;
    const strippedRes = reconcileMdmYdkPasswords(mdmDualMain, infoByPw, { rawYdkText: strippedRaw });
    assert.equal(strippedRes.swapped, true, 'must reconcile header-less MDM paste via strict MD sort improvement');
    assert.equal(strippedRes.main[10], '48739627');
    assert.equal(strippedRes.main[14], '74733322');

    // 3. Pure Artmage MDM export where Acropolis (48739627 in MDM) is the ONLY Field Spell (no sort inversion)
    const mdmPureMain = mdmDualMain
        .filter((pw) => pw !== '74733322' && pw !== '51669847');
    const mdmPureRaw = `#created by \n#main\n${mdmPureMain.join('\n')}\n#extra\n!side\n\n`;
    const purePasteRes = reconcileMdmYdkPasswords(mdmPureMain, infoByPw, { rawYdkText: mdmPureRaw });
    assert.equal(purePasteRes.swapped, true, 'must reconcile pure Artmage MDM paste via "#created by " + MD order');
    assert.ok(purePasteRes.main.includes('74733322') && !purePasteRes.main.includes('48739627'));

    const pureFileRes = reconcileMdmYdkPasswords(mdmPureMain, infoByPw, {
        rawYdkText: `#main\n${mdmPureMain.join('\n')}\n`,
        fileName: 'ydk-decklist (1).ydk',
    });
    assert.equal(pureFileRes.swapped, true, 'must reconcile pure Artmage MDM file via ydk-decklist filename');

    // 4. Camp A exports (GetDeck, MDPro3, YGOPro "...", and YGOPro descending-level lists) must NEVER be swapped
    const campAGetDeckRaw = `#created by GetDeck\n#main\n${mdmPureMain.join('\n')}\n#extra\n!side\n`;
    assert.equal(
        reconcileMdmYdkPasswords(mdmPureMain, infoByPw, { rawYdkText: campAGetDeckRaw }).swapped,
        false,
        'GetDeck-exported YDK must never be swapped'
    );

    const campAMdPro3Raw = `#created by MDPro3\n#main\n${mdmPureMain.join('\n')}\n`;
    assert.equal(
        reconcileMdmYdkPasswords(mdmPureMain, infoByPw, { rawYdkText: campAMdPro3Raw }).swapped,
        false,
        'MDPro3-exported YDK must never be swapped'
    );

    const campAYgoProRaw = `#created by ...\n#main\n${mdmPureMain.join('\n')}\n`;
    assert.equal(
        reconcileMdmYdkPasswords(mdmPureMain, infoByPw, { rawYdkText: campAYgoProRaw }).swapped,
        false,
        'YGOPro "#created by ..." YDK must never be swapped'
    );

    const ygoProDescMain = [
        '17473466', '34541940', '97556336', '97556336', '14558127', '14558127', '23434538', '94145021',
        '74011784', '25311006', '48739627', '25661743', '48130397', '1122030', '74733322', '23599634',
    ];
    assert.equal(
        reconcileMdmYdkPasswords(ygoProDescMain, infoByPw, {
            rawYdkText: `#main\n${ygoProDescMain.join('\n')}\n`,
        }).swapped,
        false,
        'Descending-level YGOPro deck without header must never be swapped'
    );
});

test('fetchCardInfoBatch opens 90s circuit breaker on /cards/query 500, falls back once to ygocdb cards.zip, and never spams queries on hover', async () => {
    const { deflateRawSync } = await import('node:zlib');

    const sampleCardsJson = JSON.stringify({
        '22499': {
            cid: 22499,
            id: 22623509,
            cn_name: '恩底弥翁的侍女 薇儿',
            md_name: '恩底弥翁的侍女 薇儿',
            jp_name: 'エンディミオンの侍女ヴェール',
            en_name: 'Verre, Maid of Endymion',
            data: { type: 33, race: 2, attribute: 16, atk: 1000, def: 2800, level: 7 },
            text: { desc: '侍女薇儿效果文本' },
        },
        '20512': {
            cid: 20512,
            id: 77889900,
            cn_name: '同步结融体',
            md_name: '同步结融体',
            data: { type: 33, race: 2, attribute: 16, atk: 0, def: 0, level: 1 },
            text: { desc: '同步结融体效果文本' },
        },
    });
    const deflated = deflateRawSync(Buffer.from(sampleCardsJson, 'utf8'));
    const fileNameBytes = Buffer.from('cards.json', 'utf8');
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // method 8 = deflate-raw
    localHeader.writeUInt32LE(deflated.length, 18);
    localHeader.writeUInt32LE(Buffer.byteLength(sampleCardsJson), 22);
    localHeader.writeUInt16LE(fileNameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    const zipBuffer = Buffer.concat([localHeader, fileNameBytes, deflated]);

    const persisted = [];
    setCardInfoPersistenceAdapterForTests({
        async loadAll() { return []; },
        async saveMany(_, records) { persisted.push(...records); },
    });
    resetCardInfoMemoryCacheForTests('test_500_circuit');

    let primaryQueryCount = 0;
    let zipDownloadCount = 0;
    let searchFallbackCount = 0;

    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/cards/query')) {
            primaryQueryCount++;
            return new Response(JSON.stringify({ error: 'D1 quota exceeded' }), {
                status: 500,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (u === 'https://ygocdb.com/api/v0/cards.zip') {
            zipDownloadCount++;
            return new Response(zipBuffer, { status: 200 });
        }
        if (u.startsWith('https://ygocdb.com/api/v0/?search=')) {
            searchFallbackCount++;
            return Response.json({ result: [] });
        }
        throw new Error('Unexpected URL: ' + u);
    };

    // Initial batch recognition prefetch hits 500 once -> opens circuit -> loads cards.zip once
    await fetchCardInfoBatch([
        { id: 22499, name: '恩底弥翁的侍女 薇儿' },
        { id: 20512, name: '同步结融体' },
        { id: 999999, name: '未收录测试衍生物' },
    ]);

    assert.equal(primaryQueryCount, 1, 'must try /cards/query once and trip circuit breaker on 500');
    assert.equal(zipDownloadCount, 1, 'must fetch ygocdb cards.zip once');
    assert.equal(globalCardInfoCache['恩底弥翁的侍女 薇儿']?.password, 22623509);
    assert.equal(globalCardInfoCache['恩底弥翁的侍女 薇儿']?.text.zh, '侍女薇儿效果文本');
    assert.equal(globalCardInfoCache['同步结融体']?.password, 77889900);
    assert.equal(persisted.length, 2, 'resolved cards must persist to IndexedDB');

    // Rapid mouse hover across both resolved cards, new cards in cards.zip, and even unknown cards: 0 /cards/query spam!
    const beforeSearch = searchFallbackCount;
    for (let i = 0; i < 6; i++) {
        await fetchCardInfo('恩底弥翁的侍女 薇儿', 22499);
        await fetchCardInfo('同步结融体', 20512);
        await fetchCardInfo('未收录测试衍生物', 999999);
    }
    assert.equal(primaryQueryCount, 1, 'hovering must send 0 /cards/query requests while circuit is open');
    assert.equal(zipDownloadCount, 1, 'hovering must reuse in-memory bulk index without re-downloading cards.zip');
    assert.equal(searchFallbackCount, beforeSearch, 'negative-cached placeholder must prevent repeated search calls on hover');
});
