import bundledCardDataManifest from '../data/cardDataManifest.json';
import { fetchApi } from '../config';
import { CardInfo, RecognizedCard } from '../types';
import { Locale } from '../i18n/index';
import { createTimeoutSignal } from './browserSafe';
import { getCardInfoPersistenceAdapter, PersistedCardRecord } from './cardInfoCacheDb';

export const globalCardInfoCache: Record<string, CardInfo> = {};
export const cidCardInfoCache: Record<string, CardInfo> = {};
const passwordCardInfoCache = new Map<string, { name: string; konamiId: number; password: number; cardInfo: CardInfo }>();
const pendingCards = new Map<string, Promise<Record<string, any>>>();
const extraPasswordsByCid = new Map<string, Set<string>>();

const QUERY_CIRCUIT_COOLDOWN_MS = 90_000;
let queryApiCircuitOpenUntil = 0;

interface YgocdbBulkIndex {
  byCid: Map<number, any>;
  byPassword: Map<number, any>;
}
let ygocdbBulkCache: YgocdbBulkIndex | null = null;
let ygocdbBulkInflight: Promise<YgocdbBulkIndex | null> | null = null;

export function hasCardLocale(info: CardInfo | undefined, locale: Locale): boolean {
  return !!info && (!info.loadedLangs || info.loadedLangs.includes(locale));
}

let activeVersionHash: string = bundledCardDataManifest.targetHash;
let hydrationPromise: Promise<void> | null = null;

function indexPersistedRecord(rec: PersistedCardRecord): void {
  if (!rec?.cardInfo || !(rec.cardInfo.password > 0)) return;
  const cidStr = rec.cid ? String(Number(rec.cid)) : '';
  if (cidStr && Number(cidStr) > 0) {
    cidCardInfoCache[cidStr] = rec.cardInfo;
  }
  if (rec.name) {
    globalCardInfoCache[rec.name] = rec.cardInfo;
  }
  const numCid = Number(cidStr);
  if (numCid > 0) {
    const entry = {
      name: rec.name || rec.cardInfo.name?.zh || String(rec.cardInfo.password),
      konamiId: numCid,
      password: rec.cardInfo.password,
      cardInfo: rec.cardInfo,
    };
    const canonPw = normalizeYdkPassword(String(rec.password || rec.cardInfo.password));
    if (canonPw) passwordCardInfoCache.set(canonPw, entry);
    if (rec.extraPasswords?.length || extraPasswordsByCid.has(cidStr)) {
      const extras = extraPasswordsByCid.get(cidStr) ?? new Set<string>();
      for (const pw of rec.extraPasswords ?? []) extras.add(pw);
      extraPasswordsByCid.set(cidStr, extras);
      rec.extraPasswords = [...extras];
      for (const epw of rec.extraPasswords) {
        const normExtra = normalizeYdkPassword(String(epw));
        if (normExtra) passwordCardInfoCache.set(normExtra, entry);
      }
    }
  }
}

export async function ensureCardInfoCacheHydrated(versionHashOverride?: string): Promise<void> {
  const targetVersion = versionHashOverride ?? activeVersionHash;
  if (versionHashOverride !== undefined && versionHashOverride !== activeVersionHash) {
    activeVersionHash = versionHashOverride;
    hydrationPromise = null;
    for (const k of Object.keys(globalCardInfoCache)) delete globalCardInfoCache[k];
    for (const k of Object.keys(cidCardInfoCache)) delete cidCardInfoCache[k];
    passwordCardInfoCache.clear();
    pendingCards.clear();
    extraPasswordsByCid.clear();
  }
  if (!hydrationPromise) {
    hydrationPromise = (async () => {
      const records = await getCardInfoPersistenceAdapter().loadAll(targetVersion);
      for (const rec of records) {
        indexPersistedRecord(rec);
      }
    })();
  }
  await hydrationPromise;
}

export function resetCardInfoMemoryCacheForTests(versionHash?: string): void {
  if (versionHash !== undefined) activeVersionHash = versionHash;
  hydrationPromise = null;
  queryApiCircuitOpenUntil = 0;
  ygocdbBulkCache = null;
  ygocdbBulkInflight = null;
  for (const k of Object.keys(globalCardInfoCache)) delete globalCardInfoCache[k];
  for (const k of Object.keys(cidCardInfoCache)) delete cidCardInfoCache[k];
  passwordCardInfoCache.clear();
  pendingCards.clear();
  extraPasswordsByCid.clear();
}

function persistRecordsInBackground(records: PersistedCardRecord[]): void {
  if (records.length === 0) return;
  for (const rec of records) {
    indexPersistedRecord(rec);
  }
  void getCardInfoPersistenceAdapter().saveMany(activeVersionHash, records);
}

const API_QUERY_PATH = '/cards/query';
const YGOCDB_SEARCH_BASE = 'https://ygocdb.com/api/v0/?search=';
const YGOCDB_CARDS_ZIP_URL = 'https://ygocdb.com/api/v0/cards.zip';

// Coalesce overlapping lookups per locale. A late response can only fill its own language.
// Opens a 90s circuit breaker on 5xx / network failures so hover events never spam failing requests.
async function queryCards(ids: number[], locale: Locale, idType: 'cid' | 'password' = 'cid') {
  if (Date.now() < queryApiCircuitOpenUntil) {
    throw new Error('Card query circuit open');
  }
  const key = (id: number) => `${idType}:${locale}:${id}`;
  const missing = [...new Set(ids)].filter(id => !pendingCards.has(key(id)));
  for (let i = 0; i < missing.length; i += 200) {
    const batch = missing.slice(i, i + 200);
    const request = fetchApi(API_QUERY_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: batch, langs: [locale === 'zh' ? 'zh-CN' : locale],
        id_type: idType === 'password' ? idType : undefined,
      }),
    }).then(async res => {
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) {
          queryApiCircuitOpenUntil = Date.now() + QUERY_CIRCUIT_COOLDOWN_MS;
        }
        throw new Error(`Card query HTTP ${res.status}`);
      }
      return (await res.json()).cards ?? {};
    }, err => {
      queryApiCircuitOpenUntil = Date.now() + QUERY_CIRCUIT_COOLDOWN_MS;
      throw err;
    }).finally(() => {
      for (const id of batch) if (pendingCards.get(key(id)) === request) pendingCards.delete(key(id));
    });
    for (const id of batch) pendingCards.set(key(id), request);
  }
  const cards: Record<string, any> = {};
  await Promise.all(ids.map(async id => {
    const response = await pendingCards.get(key(id));
    if (response?.[id]) cards[id] = response[id];
  }));
  return cards;
}

async function extractFirstZipJsonEntry(buffer: ArrayBuffer): Promise<string | null> {
  if (buffer.byteLength < 30) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x04034b50) return null;

  const method = view.getUint16(8, true);
  let compSize = view.getUint32(18, true);
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataStart = 30 + nameLen + extraLen;

  if (compSize === 0) {
    const minEocd = Math.max(0, buffer.byteLength - 65558);
    for (let pos = buffer.byteLength - 22; pos >= minEocd; pos--) {
      if (view.getUint32(pos, true) === 0x06054b50) {
        const cdOffset = view.getUint32(pos + 16, true);
        if (cdOffset + 24 <= buffer.byteLength && view.getUint32(cdOffset, true) === 0x02014b50) {
          compSize = view.getUint32(cdOffset + 20, true);
        }
        break;
      }
    }
  }
  if (compSize <= 0 || dataStart + compSize > buffer.byteLength) return null;

  const slice = new Uint8Array(buffer, dataStart, compSize);
  if (method === 0) {
    return new TextDecoder().decode(slice);
  }
  if (method === 8 && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).text();
  }
  return null;
}

async function loadYgocdbBulkIndex(): Promise<YgocdbBulkIndex | null> {
  if (ygocdbBulkCache) return ygocdbBulkCache;
  if (ygocdbBulkInflight) return ygocdbBulkInflight;

  ygocdbBulkInflight = (async () => {
    const { signal, cleanup } = createTimeoutSignal(12000);
    try {
      const res = await fetch(YGOCDB_CARDS_ZIP_URL, { signal });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const jsonText = await extractFirstZipJsonEntry(buf);
      if (!jsonText) return null;
      const rawObj = JSON.parse(jsonText) as Record<string, any>;
      if (!rawObj || typeof rawObj !== 'object') return null;

      const byCid = new Map<number, any>();
      const byPassword = new Map<number, any>();
      for (const [k, hit] of Object.entries(rawObj)) {
        const cid = Number(hit?.cid || k);
        if (Number.isInteger(cid) && cid > 0) {
          byCid.set(cid, hit);
        }
        const pw = Number(hit?.id);
        if (Number.isInteger(pw) && pw > 0) {
          byPassword.set(pw, hit);
        }
        const artPw = Number(hit?.artid);
        if (Number.isInteger(artPw) && artPw > 0 && !byPassword.has(artPw)) {
          byPassword.set(artPw, hit);
        }
      }
      if (byCid.size === 0) return null;
      ygocdbBulkCache = { byCid, byPassword };
      return ygocdbBulkCache;
    } catch {
      return null;
    } finally {
      cleanup();
      ygocdbBulkInflight = null;
    }
  })();

  return ygocdbBulkInflight;
}

export function normalizeYdkPassword(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return String(num);
}

export function stripRuby(text: string): string {
  return text.replace(/<ruby>(.*?)<rt>.*?<\/rt><\/ruby>/g, '$1')
    .replace(/<\/?ruby>/g, '').replace(/<rt>.*?<\/rt>/g, '');
}

// i18n term mapping for badges
const termMap: Record<string, Record<string, string>> = {
  // card_type
  Monster: { zh: '怪兽', ja: 'モンスター' },
  Spell: { zh: '魔法', ja: '魔法' },
  Trap: { zh: '陷阱', ja: '罠' },
  // monster subtypes (from monster_type_line)
  Normal: { zh: '通常', ja: '通常' },
  Effect: { zh: '效果', ja: '効果' },
  Fusion: { zh: '融合', ja: '融合' },
  Synchro: { zh: '同调', ja: 'シンクロ' },
  Xyz: { zh: '超量', ja: 'エクシーズ' },
  Link: { zh: '链接', ja: 'リンク' },
  Ritual: { zh: '仪式', ja: '儀式' },
  Pendulum: { zh: '灵摆', ja: 'ペンデュラム' },
  Tuner: { zh: '调整', ja: 'チューナー' },
  Flip: { zh: '反转', ja: 'リバース' },
  Toon: { zh: '卡通', ja: 'トゥーン' },
  Spirit: { zh: '灵魂', ja: 'スピリット' },
  Union: { zh: '同盟', ja: 'ユニオン' },
  Gemini: { zh: '二重', ja: 'デュアル' },
  // races
  Dragon: { zh: '龙', ja: 'ドラゴン' },
  Spellcaster: { zh: '魔法使', ja: '魔法使い' },
  Zombie: { zh: '不死', ja: 'アンデット' },
  Warrior: { zh: '战士', ja: '戦士' },
  'Beast-Warrior': { zh: '兽战士', ja: '獣戦士' },
  Beast: { zh: '兽', ja: '獣' },
  'Winged Beast': { zh: '鸟兽', ja: '鳥獣' },
  Fiend: { zh: '恶魔', ja: '悪魔' },
  Fairy: { zh: '天使', ja: '天使' },
  Insect: { zh: '昆虫', ja: '昆虫' },
  Dinosaur: { zh: '恐龙', ja: '恐竜' },
  Reptile: { zh: '爬虫', ja: '爬虫類' },
  Fish: { zh: '鱼', ja: '魚' },
  'Sea Serpent': { zh: '海龙', ja: '海竜' },
  Machine: { zh: '机械', ja: '機械' },
  Thunder: { zh: '雷', ja: '雷' },
  Aqua: { zh: '水', ja: '水' },
  Pyro: { zh: '炎', ja: '炎' },
  Rock: { zh: '岩石', ja: '岩石' },
  Plant: { zh: '植物', ja: '植物' },
  Psychic: { zh: '念动力', ja: 'サイキック' },
  Wyrm: { zh: '幻龙', ja: '幻竜' },
  Cyberse: { zh: '电子界', ja: 'サイバース' },
  'Divine-Beast': { zh: '幻神兽', ja: '幻神獣' },
  Illusion: { zh: '幻想魔', ja: 'イリュージョン' },
  // attributes
  DARK: { zh: '暗', ja: '闇' },
  LIGHT: { zh: '光', ja: '光' },
  WATER: { zh: '水', ja: '水' },
  FIRE: { zh: '炎', ja: '炎' },
  EARTH: { zh: '地', ja: '地' },
  WIND: { zh: '风', ja: '風' },
  DIVINE: { zh: '神', ja: '神' },
  // spell/trap properties
  'Quick-Play': { zh: '速攻', ja: '速攻' },
  Continuous: { zh: '永续', ja: '永続' },
  Equip: { zh: '装备', ja: '装備' },
  Field: { zh: '场地', ja: 'フィールド' },
  Counter: { zh: '反击', ja: 'カウンター' },
};

function localizeTerm(term: string, locale: Locale): string {
  if (locale === 'en') return term;
  return termMap[term]?.[locale] || term;
}

export function getCardBadges(info: CardInfo, locale: Locale): string[] {
  const badges: string[] = [];
  if (!info) return badges;

  if (info.card_type === 'Monster' && info.monster_type_line) {
    // Parse "Dragon / Fusion / Effect" into parts
    const parts = info.monster_type_line.split('/').map(s => s.trim());
    // First badge: monster subtypes (non-race parts)
    const raceSet = new Set(Object.keys(termMap).filter(k =>
      !['Monster', 'Spell', 'Trap', 'Normal', 'Effect', 'Fusion', 'Synchro', 'Xyz', 'Link',
        'Ritual', 'Pendulum', 'Tuner', 'Flip', 'Toon', 'Spirit', 'Union', 'Gemini',
        'DARK', 'LIGHT', 'WATER', 'FIRE', 'EARTH', 'WIND', 'DIVINE',
        'Quick-Play', 'Continuous', 'Equip', 'Field', 'Counter'].includes(k)
    ));
    const subtypes: string[] = [];
    let race = '';
    for (const p of parts) {
      if (raceSet.has(p)) {
        race = p;
      } else {
        subtypes.push(p);
      }
    }
    // Badge 1: card_type + subtypes
    const mainParts = [localizeTerm('Monster', locale), ...subtypes.map(s => localizeTerm(s, locale))];
    badges.push(mainParts.join('/'));

    // Badge 2: race/attribute + level/rank/link
    let badge2Parts: string[] = [];
    if (race) badge2Parts.push(localizeTerm(race, locale));
    if (info.attribute) badge2Parts.push(localizeTerm(info.attribute, locale));
    let levelStr = '';
    if (info.rank != null) levelStr = `☆${info.rank}`;
    else if (info.level != null) levelStr = `★${info.level}`;
    else if (info.link_arrows) levelStr = `LINK-${info.link_arrows.length}`;
    if (badge2Parts.length > 0 || levelStr) {
      let b2 = badge2Parts.join('/');
      if (levelStr) b2 = b2 ? `${b2} ${levelStr}` : levelStr;
      badges.push(b2);
    }

    // Badge 3: ATK/DEF
    if (info.atk != null || info.def != null) {
      const atk = info.atk != null ? String(info.atk) : '?';
      const def = info.link_arrows ? '' : (info.def != null ? String(info.def) : '?');
      badges.push(info.link_arrows ? atk : `${atk}/${def}`);
    }
  } else {
    // Spell or Trap
    const typeName = localizeTerm(info.card_type, locale);
    const rawProp = (info.property || info.monster_type_line || '').trim();
    if (rawProp && rawProp !== 'Normal') {
      badges.push(`${typeName}/${localizeTerm(rawProp, locale)}`);
    } else {
      badges.push(typeName);
    }
  }

  return badges;
}

function buildCardInfo(apiCard: any, fallbackName: string, locale: Locale, cid: string): CardInfo {
  const key = locale === 'zh' ? 'zh-CN' : locale;
  // Keep references shared by name, CID, password and open detail panels.
  const previous = cidCardInfoCache[cid] ?? cidCardInfoCache[String(apiCard.konami_id)];
  const info: CardInfo = previous ?? {
    konami_id: typeof apiCard.konami_id === 'number' ? apiCard.konami_id : undefined,
    password: apiCard.password,
    card_type: apiCard.card_type,
    property: apiCard.property,
    monster_type_line: apiCard.monster_type_line,
    attribute: apiCard.attribute,
    level: apiCard.level,
    rank: apiCard.rank,
    atk: apiCard.atk,
    def: apiCard.def,
    link_arrows: apiCard.link_arrows,
    pendulum_scale: apiCard.pendulum_scale,
    name: { zh: fallbackName }, text: {}, loadedLangs: [],
  };
  if (apiCard.name?.[key]) info.name[locale] = apiCard.name[key];
  if (apiCard.text?.[key]) info.text[locale] = apiCard.text[key];
  if (apiCard.pendulum_effect?.[key]) {
    info.pendulum_effect ??= {};
    info.pendulum_effect[locale] = apiCard.pendulum_effect[key];
  }
  // Also remember a successful response without a translation.
  if (info.loadedLangs && !info.loadedLangs.includes(locale)) info.loadedLangs.push(locale);
  cidCardInfoCache[cid] = info;
  return info;
}

export async function fetchCardInfoBatch(entries: { id: number; name: string }[], locale: Locale = 'zh'): Promise<void> {
  await ensureCardInfoCacheHydrated();

  const toFetch: { id: number; name: string }[] = [];
  for (const e of entries) {
    if (hasCardLocale(globalCardInfoCache[e.name], locale)) continue;
    const cidKey = String(Number(e.id));
    if (hasCardLocale(cidCardInfoCache[cidKey], locale)) {
      globalCardInfoCache[e.name] = cidCardInfoCache[cidKey];
      continue;
    }
    toFetch.push({ id: Number(e.id), name: e.name });
  }
  if (toFetch.length === 0) return;

  const ids = [...new Set(toFetch.map(e => e.id).filter(id => Number.isFinite(id) && id > 0))];
  const toPersist: PersistedCardRecord[] = [];
  let apiFailed = false;
  try {
    const cards = await queryCards(ids, locale);
    for (const entry of toFetch) {
      const cidKey = String(entry.id);
      const apiCard = cards[cidKey];
      if (apiCard) {
        const info = buildCardInfo(apiCard, entry.name, locale, cidKey);
        globalCardInfoCache[entry.name] = info;
        if (!info.name.zh) info.name.zh = entry.name;
        if (info.password > 0) {
          toPersist.push({ cid: cidKey, name: entry.name, password: info.password, cardInfo: info });
        }
      } else if (!globalCardInfoCache[entry.name]) {
        // Card not in API — store a minimal in-memory fallback only (never persisted to IndexedDB)
        globalCardInfoCache[entry.name] = {
          password: 0, card_type: 'Monster',
          name: { zh: entry.name }, text: {},
        } as CardInfo;
      }
    }
  } catch (e) {
    apiFailed = true;
    console.warn('fetchCardInfoBatch primary API unavailable, falling back to ygocdb:', e);
  }

  if (apiFailed) {
    const unresolvedIds = [...new Set(
      toFetch
        .filter((e) => !hasCardLocale(globalCardInfoCache[e.name], locale))
        .map((e) => e.id)
        .filter((id) => Number.isFinite(id) && id > 0)
    )];
    const ygocdbHits = await resolveCidsViaYgocdbFallback(unresolvedIds, true);

    for (const entry of toFetch) {
      if (hasCardLocale(globalCardInfoCache[entry.name], locale)) continue;
      const cidKey = String(entry.id);
      const hit = ygocdbHits.get(entry.id);
      if (hit) {
        const built = buildCardInfoFromYgocdb(hit, Number(hit.id) || 0);
        if (!built.cardInfo.name.zh) built.cardInfo.name.zh = entry.name;
        cidCardInfoCache[cidKey] = built.cardInfo;
        globalCardInfoCache[entry.name] = built.cardInfo;
        if (built.name && !globalCardInfoCache[built.name]) {
          globalCardInfoCache[built.name] = built.cardInfo;
        }
        if (built.cardInfo.password > 0) {
          toPersist.push({
            cid: cidKey,
            name: entry.name,
            password: built.cardInfo.password,
            cardInfo: built.cardInfo,
          });
        }
      } else if (!globalCardInfoCache[entry.name]) {
        // Negative-cache placeholder in memory prevents repeated requests on mouse hover
        globalCardInfoCache[entry.name] = {
          password: 0, card_type: 'Monster',
          name: { zh: entry.name }, text: {},
        } as CardInfo;
      }
    }
  }

  persistRecordsInBackground(toPersist);
}

export async function fetchCardInfo(name: string, id: number, locale: Locale = 'zh'): Promise<CardInfo | null> {
  await fetchCardInfoBatch([{ name, id }], locale);
  return globalCardInfoCache[name] || null;
}

const YGO_RACE_MAP: [number, string][] = [
  [0x1, 'Warrior'],
  [0x2, 'Spellcaster'],
  [0x4, 'Fairy'],
  [0x8, 'Fiend'],
  [0x10, 'Zombie'],
  [0x20, 'Machine'],
  [0x40, 'Aqua'],
  [0x80, 'Pyro'],
  [0x100, 'Rock'],
  [0x200, 'Winged Beast'],
  [0x400, 'Plant'],
  [0x800, 'Insect'],
  [0x1000, 'Thunder'],
  [0x2000, 'Dragon'],
  [0x4000, 'Beast'],
  [0x8000, 'Beast-Warrior'],
  [0x10000, 'Dinosaur'],
  [0x20000, 'Fish'],
  [0x40000, 'Sea Serpent'],
  [0x80000, 'Reptile'],
  [0x100000, 'Psychic'],
  [0x200000, 'Divine-Beast'],
  [0x800000, 'Wyrm'],
  [0x1000000, 'Cyberse'],
  [0x2000000, 'Illusion'],
];

const YGO_ATTR_MAP: [number, string][] = [
  [0x1, 'EARTH'],
  [0x2, 'WATER'],
  [0x4, 'FIRE'],
  [0x8, 'WIND'],
  [0x10, 'LIGHT'],
  [0x20, 'DARK'],
  [0x40, 'DIVINE'],
];

const YGO_LINK_MARKER_MAP: [number, string][] = [
  [0x001, 'Bottom-Left'],
  [0x002, 'Bottom'],
  [0x004, 'Bottom-Right'],
  [0x008, 'Left'],
  [0x020, 'Right'],
  [0x040, 'Top-Left'],
  [0x080, 'Top'],
  [0x100, 'Top-Right'],
];

function buildTypeLineFromYgoBitmask(type: number, raceMask = 0): string | undefined {
  if (type & 0x1) {
    const parts: string[] = [];
    const raceEntry = YGO_RACE_MAP.find(([bit]) => (raceMask & bit) !== 0);
    if (raceEntry) parts.push(raceEntry[1]);
    if (type & 0x40) parts.push('Fusion');
    if (type & 0x2000) parts.push('Synchro');
    if (type & 0x800000) parts.push('Xyz');
    if (type & 0x4000000) parts.push('Link');
    if (type & 0x80) parts.push('Ritual');
    if (type & 0x1000000) parts.push('Pendulum');
    if (type & 0x1000) parts.push('Tuner');
    if (type & 0x200000) parts.push('Flip');
    if (type & 0x400000) parts.push('Toon');
    if (type & 0x200) parts.push('Spirit');
    if (type & 0x400) parts.push('Union');
    if (type & 0x800) parts.push('Gemini');
    if (type & 0x20) parts.push('Effect');
    if (type & 0x10) parts.push('Normal');
    return parts.join(' / ') || 'Effect';
  }
  if ((type & 0x2) || (type & 0x4)) {
    if (type & 0x10000) return 'Quick-Play';
    if (type & 0x20000) return 'Continuous';
    if (type & 0x40000) return 'Equip';
    if (type & 0x80000) return 'Field';
    if (type & 0x100000) return 'Counter';
    if (type & 0x80) return 'Ritual';
    return 'Normal';
  }
  return undefined;
}

export function buildCardInfoFromYgocdb(
  hit: any,
  fallbackPw = 0
): { name: string; konamiId: number; password: number; cardInfo: CardInfo } {
  const password = Number(hit?.id) || fallbackPw;
  const konamiId = Number(hit?.cid) || password;
  const zhName =
    hit?.md_name ||
    hit?.sc_name ||
    hit?.cn_name ||
    hit?.jp_name ||
    hit?.en_name ||
    String(password || konamiId || 'Unknown');

  const type = Number(hit?.data?.type ?? 0);
  const raceMask = Number(hit?.data?.race ?? 0);
  const attrMask = Number(hit?.data?.attribute ?? 0);
  const isMonster = (type & 0x1) !== 0;
  const cardType = isMonster ? 'Monster' : (type & 0x2) ? 'Spell' : 'Trap';

  const rawLevel = Number(hit?.data?.level ?? 0);
  const lowLevel = rawLevel & 0xff;
  const isXyz = isMonster && (type & 0x800000) !== 0;
  const isLink = isMonster && (type & 0x4000000) !== 0;
  const isPendulum = isMonster && (type & 0x1000000) !== 0;

  let level: number | undefined;
  let rank: number | undefined;
  let def: number | undefined;
  let linkArrows: string[] | undefined;
  let pendulumScale: number | undefined;

  if (isMonster) {
    if (isLink) {
      const markerMask = Number(hit?.data?.def ?? 0);
      const arrows = YGO_LINK_MARKER_MAP.filter(([bit]) => (markerMask & bit) !== 0).map(([, name]) => name);
      linkArrows = arrows.length > 0 ? arrows : lowLevel > 0 ? Array(lowLevel).fill('Bottom') : undefined;
    } else if (isXyz) {
      rank = lowLevel > 0 ? lowLevel : undefined;
      def = hit?.data?.def;
    } else {
      level = lowLevel > 0 ? lowLevel : undefined;
      def = hit?.data?.def;
    }
    if (isPendulum) {
      const scaleLeft = (rawLevel >>> 24) & 0xff;
      const scaleRight = (rawLevel >>> 16) & 0xff;
      pendulumScale = scaleLeft || scaleRight || 0;
    }
  }

  const attrEntry = isMonster ? YGO_ATTR_MAP.find(([bit]) => (attrMask & bit) !== 0) : undefined;
  const cardInfo: CardInfo = {
    password,
    card_type: cardType,
    monster_type_line: buildTypeLineFromYgoTypeAndRace(type, raceMask),
    attribute: attrEntry?.[1],
    atk: isMonster ? hit?.data?.atk : undefined,
    def,
    level,
    rank,
    link_arrows: linkArrows,
    pendulum_scale: pendulumScale,
    name: { zh: zhName, ja: hit?.jp_name, en: hit?.en_name },
    text: { zh: hit?.text?.desc },
    pendulum_effect: hit?.text?.pdesc ? { zh: hit.text.pdesc } : undefined,
  };
  return { name: zhName, konamiId, password, cardInfo };
}

function buildTypeLineFromYgoTypeAndRace(type: number, raceMask: number): string | undefined {
  return buildTypeLineFromYgoBitmask(type, raceMask);
}

async function resolveMissingPasswordViaYgocdb(pw: string): Promise<any | null> {
  const numPw = Number(pw);
  if (ygocdbBulkCache?.byPassword.has(numPw)) {
    return ygocdbBulkCache.byPassword.get(numPw) ?? null;
  }
  const { signal, cleanup } = createTimeoutSignal(6000);
  try {
    const res = await fetch(`${YGOCDB_SEARCH_BASE}${encodeURIComponent(pw)}`, { signal });
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.result) ? data.result : [];
    return list.find((r: any) => Number(r.id) === numPw || Number(r.artid) === numPw) || null;
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export async function fetchCardInfoByPasswords(
  passwords: string[], locale: Locale = 'zh'
): Promise<Map<string, { name: string; konamiId: number; password: number; cardInfo: CardInfo }>> {
  const result = new Map<string, { name: string; konamiId: number; password: number; cardInfo: CardInfo }>();
  if (passwords.length === 0) return result;

  const uniqueNormPws = [...new Set(
    passwords.map(normalizeYdkPassword).filter((pw): pw is string => pw !== null),
  )];
  if (uniqueNormPws.length === 0) return result;

  await ensureCardInfoCacheHydrated();
  // Already-resolved passwords (including alt art) only need a translation by CID.
  const translations: { id: number; name: string }[] = [];
  for (const pw of uniqueNormPws) {
    const cached = passwordCardInfoCache.get(pw);
    if (!cached) continue;
    result.set(pw, cached);
    if (!hasCardLocale(cached.cardInfo, locale)) {
      translations.push({ id: cached.konamiId, name: cached.name });
    }
  }
  if (translations.length) await fetchCardInfoBatch(translations, locale);

  const uncachedPws = uniqueNormPws.filter(pw => !result.has(pw));
  const toPersist: PersistedCardRecord[] = [];

  if (uncachedPws.length > 0) {
    try {
      const cards = await queryCards(uncachedPws.map(Number), locale, 'password');
      for (const [pw, apiCard] of Object.entries(cards) as [string, any][]) {
        const normKey = normalizeYdkPassword(pw) || pw;
        const konamiId = Number(apiCard.konami_id) || Number(normKey);
        const zhName = apiCard.name?.['zh-CN'] || apiCard.name?.zh || apiCard.name?.ja || apiCard.name?.en || normKey;
        const info = buildCardInfo(apiCard, zhName, locale, String(konamiId));
        result.set(normKey, { name: zhName, konamiId, password: info.password, cardInfo: info });
        if (konamiId > 0 && info.password > 0) {
          toPersist.push({
            cid: String(konamiId),
            name: zhName,
            password: info.password,
            extraPasswords: normKey !== String(info.password) ? [normKey] : undefined,
            cardInfo: info,
          });
        }
      }
    } catch (e) {
      console.error('fetchCardInfoByPasswords failed:', e);
    }
  }

  // Fallback for passcodes missing from api.get-deck.com (e.g., YGOPro/MDPro3 alt-art passcodes or primary API outage)
  const missingPws = uniqueNormPws.filter(pw => !result.has(pw));
  if (missingPws.length > 0) {
    if (missingPws.length >= 6 || Date.now() < queryApiCircuitOpenUntil) {
      await loadYgocdbBulkIndex();
    }
    const resolvedHits: { pw: string; hit: any }[] = [];
    const CONCURRENCY = 5;
    for (let i = 0; i < missingPws.length; i += CONCURRENCY) {
      const batch = missingPws.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (pw) => ({ pw, hit: await resolveMissingPasswordViaYgocdb(pw) })),
      );
      for (const item of batchResults) {
        if (item.hit) resolvedHits.push(item);
      }
    }

    // Upgrade resolved ygocdb hits with localized CardInfo via Konami CID where available
    const cids = [...new Set(resolvedHits.map(x => Number(x.hit.cid)).filter(cid => cid > 0 && !hasCardLocale(cidCardInfoCache[String(cid)], locale)))];
    let apiByCid: Record<string, any> = {};
    if (cids.length > 0) {
      try {
        apiByCid = await queryCards(cids, locale);
      } catch {
        // Fall back to ygocdb fields below
      }
    }

    for (const { pw, hit } of resolvedHits) {
      const cid = Number(hit.cid);
      const cachedByCid = cid > 0 ? cidCardInfoCache[String(cid)] : null;
      const apiCard = cid > 0 ? apiByCid[String(cid)] : null;
      if (cachedByCid && (!apiCard || hasCardLocale(cachedByCid, locale))) {
        const zhName = hit.md_name || hit.cn_name || cachedByCid.name?.zh || pw;
        result.set(pw, { name: zhName, konamiId: cid, password: cachedByCid.password, cardInfo: cachedByCid });
        toPersist.push({
          cid: String(cid),
          name: zhName,
          password: cachedByCid.password,
          extraPasswords: pw !== String(cachedByCid.password) ? [pw] : undefined,
          cardInfo: cachedByCid,
        });
      } else if (apiCard) {
        const zhName = hit.md_name || hit.cn_name || apiCard.name?.['zh-CN'] || apiCard.name?.en || pw;
        const info = buildCardInfo(apiCard, zhName, locale, String(cid));
        result.set(pw, { name: zhName, konamiId: cid, password: info.password, cardInfo: info });
        if (cid > 0 && info.password > 0) {
          toPersist.push({
            cid: String(cid),
            name: zhName,
            password: info.password,
            extraPasswords: pw !== String(info.password) ? [pw] : undefined,
            cardInfo: info,
          });
        }
      } else {
        const built = buildCardInfoFromYgocdb(hit, Number(pw));
        result.set(pw, built);
        if (built.konamiId > 0 && built.password > 0) {
          toPersist.push({
            cid: String(built.konamiId),
            name: built.name,
            password: built.password,
            extraPasswords: pw !== String(built.password) ? [pw] : undefined,
            cardInfo: built.cardInfo,
          });
        }
      }
    }
  }

  persistRecordsInBackground(toPersist);

  // Preserve any still-unresolved custom/unreleased passcodes as visible fallback entries rather than silently dropping them
  for (const pw of uniqueNormPws) {
    if (!result.has(pw)) {
      const numPw = Number(pw);
      result.set(pw, {
        name: pw,
        konamiId: numPw,
        password: numPw,
        cardInfo: { password: numPw, card_type: 'Monster', name: { zh: pw }, text: {} },
      });
    }
  }

  return result;
}

async function resolveMissingCidViaYgocdb(cid: number): Promise<any | null> {
  if (ygocdbBulkCache?.byCid.has(cid)) {
    return ygocdbBulkCache.byCid.get(cid) ?? null;
  }
  const { signal, cleanup } = createTimeoutSignal(6000);
  try {
    const res = await fetch(`${YGOCDB_SEARCH_BASE}${encodeURIComponent(String(cid))}`, { signal });
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.result) ? data.result : [];
    return list.find((r: any) => Number(r.cid) === cid) || null;
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function resolveCidsViaYgocdbFallback(
  cids: number[],
  preferBulkArchive = false
): Promise<Map<number, any>> {
  const hits = new Map<number, any>();
  if (cids.length === 0) return hits;

  if (preferBulkArchive || cids.length >= 4 || Date.now() < queryApiCircuitOpenUntil) {
    const bulk = await loadYgocdbBulkIndex();
    if (bulk) {
      for (const cid of cids) {
        const hit = bulk.byCid.get(cid);
        if (hit) hits.set(cid, hit);
      }
    }
  }

  const remaining = cids.filter((cid) => !hits.has(cid));
  if (remaining.length > 0) {
    const CONCURRENCY = 6;
    for (let i = 0; i < remaining.length; i += CONCURRENCY) {
      const batch = remaining.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (cid) => ({ cid, hit: await resolveMissingCidViaYgocdb(cid) }))
      );
      for (const { cid, hit } of batchResults) {
        if (hit) hits.set(cid, hit);
      }
    }
  }
  return hits;
}

export async function fetchCardInfoByCids(
  cids: (string | number)[], locale: Locale = 'zh'
): Promise<Record<string, CardInfo>> {
  await ensureCardInfoCacheHydrated();

  const uniqueNumericCids = [...new Set(
    cids
      .map((raw) => Number(String(raw).trim()))
      .filter((cid) => Number.isSafeInteger(cid) && cid > 0)
  )];
  const missingCids = uniqueNumericCids.filter((cid) => !hasCardLocale(cidCardInfoCache[String(cid)], locale));
  if (missingCids.length === 0) return cidCardInfoCache;

  const toPersist: PersistedCardRecord[] = [];
  let apiFailed = false;
  try {
    const cards = await queryCards(missingCids, locale);
    for (const cid of missingCids) {
      const key = String(cid);
      const apiCard = cards[key];
      if (apiCard) {
        const zhName = apiCard.name?.['zh-CN'] || apiCard.name?.zh || apiCard.name?.ja || apiCard.name?.en || key;
        const info = buildCardInfo(apiCard, locale === 'zh' ? zhName : '', locale, key);
        if (zhName && !globalCardInfoCache[zhName]) {
          globalCardInfoCache[zhName] = info;
        }
        if (info.password > 0) {
          toPersist.push({ cid: key, name: zhName, password: info.password, cardInfo: info });
        }
      }
    }
  } catch (e) {
    apiFailed = true;
    console.warn('fetchCardInfoByCids primary API unavailable, falling back to ygocdb:', e);
  }

  const stillMissing = missingCids.filter((cid) => !cidCardInfoCache[String(cid)]);
  if (stillMissing.length > 0) {
    const ygocdbHits = await resolveCidsViaYgocdbFallback(stillMissing, apiFailed);
    for (const cid of stillMissing) {
      const key = String(cid);
      const hit = ygocdbHits.get(cid);
      if (hit) {
        const built = buildCardInfoFromYgocdb(hit, Number(hit.id) || 0);
        cidCardInfoCache[key] = built.cardInfo;
        if (built.name && !globalCardInfoCache[built.name]) {
          globalCardInfoCache[built.name] = built.cardInfo;
        }
        if (built.cardInfo.password > 0) {
          toPersist.push({ cid: key, name: built.name, password: built.cardInfo.password, cardInfo: built.cardInfo });
        }
      }
    }
  }

  persistRecordsInBackground(toPersist);
  return cidCardInfoCache;
}

export function isExtraDeck(info: CardInfo | null | undefined): boolean {
  if (!info?.monster_type_line) return false;
  return /Fusion|Synchro|Xyz|Link/.test(info.monster_type_line);
}

export function getDeckCounts(cards: RecognizedCard[]): { main: number; extra: number } | null {
  let main = 0;
  let extra = 0;
  let matched = 0;
  for (const card of cards) {
    const match = card.matches?.[card.selectedMatchIndex];
    if (!match) continue;
    matched++;
    const info = globalCardInfoCache[match.name] || cidCardInfoCache[String(match.id)];
    if (!info) return null;
    if (isExtraDeck(info)) {
      extra++;
    } else {
      main++;
    }
  }
  if (matched === 0) return null;
  return { main, extra };
}
