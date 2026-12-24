'use client';

import { apiUrl, fetchApi, getDeckDetailApiPath } from '../config';
import type { Locale } from '../i18n';
import type { CardInfo } from '../types';
import { safeGetStorage } from './browserSafe';
import { cidCardInfoCache, fetchCardInfoByCids } from './cardApi';

export const DISCOVER_GENERATED_CODES_KEY = 'getdeck-discover-generated-codes-v1';

export interface LocalizedLabel {
    zh: string;
    ja: string;
    en: string;
}

export interface MdmCommentItem {
    id: string;
    author: string;
    isOp?: boolean;
    createdAt: number;
    votes: number;
    parentId: string | null;
    text: { en: string; zh: string };
}

export interface MdmDeckItem {
    id: string;
    category: 'tournament' | 'rated' | 'master1' | 'other';
    archetypeId: string;
    archetype: LocalizedLabel;
    engine: LocalizedLabel | null;
    badge: LocalizedLabel;
    author: string;
    createdAt: number;
    urPrice: number;
    srPrice: number;
    mdmUrl: string;
    deckCode: string | null;
    coverPassword: number;
    mainCids: string[];
    extraCids: string[];
    sideCids?: string[];
    notes: { en: string; zh: string } | null;
    comments: MdmCommentItem[];
}

export interface CommunityTopItem {
    deckCode: string;
    archetype: LocalizedLabel;
    createdAt: number;
    urPrice: number;
    srPrice: number;
    mainCount: number;
    extraCount: number;
    coverPassword: number;
}

export interface MdmArchetypeFilter {
    id: string;
    name: LocalizedLabel;
    tier: number;
    tournamentPower: number;
    popRank: number;
}

export interface DiscoverPayload {
    updatedAt: number;
    community: {
        top7d: CommunityTopItem[];
        randomPool: string[];
    };
    mdm: {
        archetypes: MdmArchetypeFilter[];
        decks: MdmDeckItem[];
    };
}

export interface CachedDeckData {
    monsters: string[];
    spells: string[];
    traps: string[];
    extra: string[];
    side?: string[];
}

export interface CachedDeckResponse {
    deck_code: string;
    deck: CachedDeckData;
    card_count: number;
    created_at: number;
}

// ─── Module-Level Memory Caches (0ms Synchronous Round-Trip) ───────────────

let cachedDiscoverPayload: DiscoverPayload | null = null;
let inflightDiscoverPromise: Promise<DiscoverPayload> | null = null;

const deckDetailMemoryCache = new Map<string, CachedDeckResponse>();
const inflightDeckDetailMap = new Map<string, Promise<CachedDeckResponse>>();

const discoverScrollByQuery = new Map<string, number>();
let lastDiscoverHref = '/discover/';
let enteredDeckFromDiscover = false;
let pendingScrollRestore = false;

if (typeof window !== 'undefined') {
    window.addEventListener('popstate', () => {
        pendingScrollRestore = true;
    });
}

export function getCachedDiscoverPayload(): DiscoverPayload | null {
    return cachedDiscoverPayload;
}

async function fetchDiscoverRemoteOrStatic(): Promise<DiscoverPayload> {
    try {
        const res = await fetchApi('/discover');
        if (res.ok) {
            const json = (await res.json()) as DiscoverPayload;
            if (json?.mdm?.decks?.length) return json;
        }
    } catch {
        // Fall through to direct primary API or static snapshot
    }

    try {
        const directRes = await fetch(`${apiUrl}/discover`);
        if (directRes.ok) {
            const json = (await directRes.json()) as DiscoverPayload;
            if (json?.mdm?.decks?.length) return json;
        }
    } catch {
        // Fall through to bundled static snapshot
    }

    const fallbackRes = await fetch('/discover_data.json');
    if (!fallbackRes.ok) throw new Error(`HTTP ${fallbackRes.status}`);
    return fallbackRes.json() as Promise<DiscoverPayload>;
}

export function loadDiscoverPayload(): Promise<DiscoverPayload> {
    if (cachedDiscoverPayload) return Promise.resolve(cachedDiscoverPayload);
    if (inflightDiscoverPromise) return inflightDiscoverPromise;

    inflightDiscoverPromise = fetchDiscoverRemoteOrStatic()
        .then((json) => {
            cachedDiscoverPayload = json;
            return json;
        })
        .finally(() => {
            inflightDiscoverPromise = null;
        });

    return inflightDiscoverPromise;
}

export function preloadDiscoverPayload(): void {
    if (cachedDiscoverPayload || inflightDiscoverPromise) return;
    void loadDiscoverPayload().catch(() => {});
}

export function readStoredGeneratedCodes(): Record<string, string> {
    try {
        const raw = safeGetStorage(DISCOVER_GENERATED_CODES_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

export function getCachedDeckDetail(code: string): CachedDeckResponse | null {
    return deckDetailMemoryCache.get(code.toLowerCase()) || null;
}

export function setCachedDeckDetail(code: string, data: CachedDeckResponse): void {
    deckDetailMemoryCache.set(code.toLowerCase(), data);
}

export function fetchAndCacheDeckDetail(
    code: string,
    locale?: Locale
): Promise<CachedDeckResponse> {
    const key = code.toLowerCase();
    const hit = deckDetailMemoryCache.get(key);
    if (hit) {
        if (locale) {
            const cids = [
                ...hit.deck.monsters,
                ...hit.deck.spells,
                ...hit.deck.traps,
                ...hit.deck.extra,
                ...(hit.deck.side || []),
            ];
            void fetchCardInfoByCids(cids, locale).catch(() => {});
        }
        return Promise.resolve(hit);
    }

    const existing = inflightDeckDetailMap.get(key);
    if (existing) return existing;

    const p = fetchApi(getDeckDetailApiPath(key), { cache: 'no-store' })
        .then((res) => {
            if (!res.ok) throw new Error('Deck not found');
            return res.json() as Promise<CachedDeckResponse>;
        })
        .then((data) => {
            deckDetailMemoryCache.set(key, data);
            if (locale) {
                const cids = [
                    ...data.deck.monsters,
                    ...data.deck.spells,
                    ...data.deck.traps,
                    ...data.deck.extra,
                    ...(data.deck.side || []),
                ];
                void fetchCardInfoByCids(cids, locale).catch(() => {});
            }
            return data;
        })
        .finally(() => {
            inflightDeckDetailMap.delete(key);
        });

    inflightDeckDetailMap.set(key, p);
    return p;
}

export function preloadDeckDetail(code: string, locale: Locale): void {
    void fetchAndCacheDeckDetail(code, locale).catch(() => {});
}

export function preloadMdmDeckCards(deck: MdmDeckItem, locale: Locale): void {
    const allCids = [...deck.mainCids, ...deck.extraCids, ...(deck.sideCids || [])];
    void fetchCardInfoByCids(allCids, locale).catch(() => {});
}

export function buildMdmDeckResponseFromItem(
    hit: MdmDeckItem,
    extraInfoMap?: Record<string, CardInfo>
): { deckData: CachedDeckResponse; hasAllMainTypes: boolean } {
    const mList: string[] = [];
    const sList: string[] = [];
    const tList: string[] = [];
    let hasAllMainTypes = true;

    for (const cid of hit.mainCids) {
        const key = String(cid);
        const info = extraInfoMap?.[key] || cidCardInfoCache[key];
        if (!info?.card_type) hasAllMainTypes = false;
        if (info?.card_type === 'Spell') sList.push(key);
        else if (info?.card_type === 'Trap') tList.push(key);
        else mList.push(key);
    }

    let savedCode = hit.deckCode || '';
    if (!savedCode) {
        const stored = readStoredGeneratedCodes();
        savedCode = stored[hit.id] || stored[`mdm_${hit.id}`] || '';
    }

    return {
        hasAllMainTypes,
        deckData: {
            deck_code: savedCode,
            deck: {
                monsters: mList,
                spells: sList,
                traps: tList,
                extra: [...hit.extraCids],
                side: hit.sideCids?.length ? [...hit.sideCids] : undefined,
            },
            card_count: hit.mainCids.length + hit.extraCids.length,
            created_at: hit.createdAt,
        },
    };
}

export function tryBuildMdmDeckSync(mdmId: string): {
    meta: MdmDeckItem;
    deckData: CachedDeckResponse;
    hasAllMainTypes: boolean;
    cardInfoSnapshot: Record<string, CardInfo>;
} | null {
    const hit = cachedDiscoverPayload?.mdm?.decks?.find((x) => x.id === mdmId);
    if (!hit) return null;
    const { deckData, hasAllMainTypes } = buildMdmDeckResponseFromItem(hit);
    return {
        meta: hit,
        deckData,
        hasAllMainTypes,
        cardInfoSnapshot: { ...cidCardInfoCache },
    };
}

// ─── Discover Scroll & In-App History Helpers ──────────────────────────────

export function recordDiscoverScroll(queryKey: string, scrollY: number, href: string): void {
    discoverScrollByQuery.set(queryKey, scrollY);
    lastDiscoverHref = href;
}

export function markEnteringDeckFromDiscover(
    queryKey: string,
    scrollY: number,
    href: string
): void {
    discoverScrollByQuery.set(queryKey, scrollY);
    lastDiscoverHref = href;
    enteredDeckFromDiscover = true;
    pendingScrollRestore = true;
}

export function requestDiscoverScrollRestore(): void {
    pendingScrollRestore = true;
}

export function consumeDiscoverScrollRestore(queryKey: string): number | null {
    if (!pendingScrollRestore) return null;
    pendingScrollRestore = false;
    const y = discoverScrollByQuery.get(queryKey);
    return typeof y === 'number' ? y : null;
}

export function canPopBackToDiscover(): boolean {
    return enteredDeckFromDiscover;
}

export function getLastDiscoverHref(): string {
    return lastDiscoverHref || '/discover/';
}
