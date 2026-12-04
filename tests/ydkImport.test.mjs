import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const browserSafeSrc = await readFile(new URL('../app/utils/browserSafe.ts', import.meta.url), 'utf8');
const browserSafeJs = ts.transpileModule(browserSafeSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const browserSafeDataUrl = `data:text/javascript;base64,${Buffer.from(browserSafeJs).toString('base64')}`;

const cardApiSrc = (await readFile(new URL('../app/utils/cardApi.ts', import.meta.url), 'utf8'))
    .replace("'./browserSafe'", `'${browserSafeDataUrl}'`);
const cardApiJs = ts.transpileModule(cardApiSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { normalizeYdkPassword, fetchCardInfoByPasswords } = await import(
    `data:text/javascript;base64,${Buffer.from(cardApiJs).toString('base64')}`
);

let fetchCalls = [];

beforeEach(() => {
    fetchCalls = [];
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
