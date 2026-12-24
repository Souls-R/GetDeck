import mdRegulationData from '../../public/md_regulation.json';
import { CardInfo, RecognizedCard } from '../types';
import { Locale } from '../i18n';
import { getLocalizedCardName } from '../i18n/cardName';

export type AnomalySeverity = 'high' | 'medium';

export type CardAnomalyCode =
    | 'box_outlier'
    | 'zone_mismatch_extra_in_main'
    | 'zone_mismatch_main_in_extra'
    | 'sort_order_outlier'
    | 'over_three_copies'
    | 'md_forbidden'
    | 'md_limit_exceeded'
    | 'low_confidence';

export interface CardAnomaly {
    code: CardAnomalyCode;
    severity: AnomalySeverity;
    limit?: number;
    copies?: number;
    distance?: number;
    suggestedName?: string;
}

export type DeckRiskCategory =
    | 'extra_over_15'
    | 'main_over_60'
    | 'main_under_40'
    | 'non_md_screenshot'
    | 'spatial_or_box_outlier'
    | 'sort_order_outlier'
    | 'over_three_copies'
    | 'md_forbidden'
    | 'md_limit_exceeded'
    | 'low_confidence';

export interface DeckRiskItem {
    id: string;
    category: DeckRiskCategory;
    severity: AnomalySeverity;
    blocking?: boolean;
    cardIndices: number[];
    cardNames?: string[];
    count?: number;
    limit?: number;
}

export interface DeckDiagnosticsResult {
    cardAnomalies: Map<number, CardAnomaly[]>;
    cardSeverity: Map<number, AnomalySeverity>;
    risks: DeckRiskItem[];
    mainCount: number;
    extraCount: number;
}

const MD_REGULATION_CARDS: Record<string, number> =
    (mdRegulationData as { cards?: Record<string, number> })?.cards || {};

function isExtraCardInfo(info: CardInfo | undefined | null): boolean {
    if (!info || info.card_type !== 'Monster' || !info.monster_type_line) return false;
    const line = info.monster_type_line;
    return (
        line.includes('Fusion') ||
        line.includes('Synchro') ||
        line.includes('Xyz') ||
        line.includes('Link')
    );
}

function median(values: number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2
        : sorted[mid];
}

type MdSortTuple = [number, number, number];

const MD_SPELL_SUBTYPE_ORDER: Record<string, number> = {
    Normal: 1,
    Equip: 2,
    Field: 3,
    Ritual: 4,
    Continuous: 5,
    'Quick-Play': 6,
};

const MD_TRAP_SUBTYPE_ORDER: Record<string, number> = {
    Normal: 1,
    Counter: 2,
    Continuous: 3,
};

export function getMdSortKey(
    info: CardInfo | undefined | null,
    zone: 'main' | 'extra'
): MdSortTuple | null {
    if (!info) return null;
    if (zone === 'main') {
        if (isExtraCardInfo(info)) return null;
        if (info.card_type === 'Monster') {
            if (typeof info.level !== 'number' || info.level <= 0) return null;
            const line = info.monster_type_line || '';
            const sub = line.includes('Ritual')
                ? 3
                : line.includes('Normal') && !line.includes('Effect')
                  ? 1
                  : 2;
            return [1, sub, info.level];
        }
        if (info.card_type === 'Spell') {
            const prop = (info.property || info.monster_type_line || '').trim();
            const sub = MD_SPELL_SUBTYPE_ORDER[prop];
            return sub ? [2, sub, 0] : null;
        }
        if (info.card_type === 'Trap') {
            const prop = (info.property || info.monster_type_line || '').trim();
            const sub = MD_TRAP_SUBTYPE_ORDER[prop];
            return sub ? [3, sub, 0] : null;
        }
        return null;
    }

    if (!isExtraCardInfo(info)) return null;
    const line = info.monster_type_line || '';
    if (line.includes('Fusion')) {
        return typeof info.level === 'number' && info.level > 0 ? [1, 1, info.level] : null;
    }
    if (line.includes('Synchro')) {
        return typeof info.level === 'number' && info.level > 0 ? [2, 1, info.level] : null;
    }
    if (line.includes('Xyz')) {
        return typeof info.rank === 'number' && info.rank >= 0 ? [3, 1, info.rank] : null;
    }
    if (line.includes('Link')) {
        return Array.isArray(info.link_arrows) && info.link_arrows.length > 0
            ? [4, 1, info.link_arrows.length]
            : null;
    }
    return null;
}

function compareMdSortTuple(a: MdSortTuple, b: MdSortTuple): number {
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

interface GridEntryItem {
    card: RecognizedCard;
    idx: number;
    w: number;
    h: number;
    area: number;
    cx: number;
    cy: number;
}

interface MdSortOutlierHit {
    idx: number;
    zone: 'main' | 'extra';
    isTailSlot: boolean;
    leftKey: MdSortTuple | null;
    rightKey: MdSortTuple | null;
}

function clusterVisualGridRows(gridEntries: GridEntryItem[]): GridEntryItem[][] {
    if (gridEntries.length === 0) return [];
    const medH = median(gridEntries.map((e) => e.h));
    const rowTolerance = Math.max(8, medH * 0.55);
    const sortedByY = [...gridEntries].sort((a, b) => a.cy - b.cy);

    const rows: GridEntryItem[][] = [];
    for (const item of sortedByY) {
        const lastRow = rows[rows.length - 1];
        if (!lastRow) {
            rows.push([item]);
        } else {
            const rowAvgY = lastRow.reduce((sum, r) => sum + r.cy, 0) / lastRow.length;
            if (Math.abs(item.cy - rowAvgY) <= rowTolerance) {
                lastRow.push(item);
            } else {
                rows.push([item]);
            }
        }
    }
    for (const row of rows) {
        row.sort((a, b) => a.cx - b.cx);
    }
    return rows;
}

type ZoneMdSortPattern =
    | 'insufficient_data'
    | 'md_sorted'
    | 'md_compatible_narrow'
    | 'non_md_descending'
    | 'non_md_disordered';

function computeUnweightedLndsLength(keys: MdSortTuple[]): number {
    const m = keys.length;
    if (m === 0) return 0;
    const dp = new Int32Array(m);
    let best = 1;
    for (let i = 0; i < m; i++) {
        dp[i] = 1;
        for (let j = 0; j < i; j++) {
            if (compareMdSortTuple(keys[j], keys[i]) <= 0 && dp[j] + 1 > dp[i]) {
                dp[i] = dp[j] + 1;
            }
        }
        if (dp[i] > best) best = dp[i];
    }
    return best;
}

function analyzeZoneMdSortOutliers(
    rawSeq: GridEntryItem[],
    zone: 'main' | 'extra',
    cardInfoMap: Record<string, CardInfo>,
    copyCountsByName: ReadonlyMap<string, number>,
    mainConfirmedMdSorted: boolean
): { isMdSorted: boolean; sortPattern: ZoneMdSortPattern; outliers: MdSortOutlierHit[] } {
    if (rawSeq.length === 0) {
        return { isMdSorted: false, sortPattern: 'insufficient_data', outliers: [] };
    }

    const validSeq: {
        entry: GridEntryItem;
        key: MdSortTuple;
        dist: number;
        weight: number;
    }[] = [];

    for (const entry of rawSeq) {
        const match = entry.card.matches[entry.card.selectedMatchIndex];
        const info = match ? cardInfoMap[match.name] : undefined;
        const key = getMdSortKey(info, zone);
        if (!key) continue;
        const dist = typeof match?.distance === 'number' && match.distance > 0 ? match.distance : 45;
        const copies = match ? copyCountsByName.get(match.name) || 1 : 1;
        // Fractional tie-breaker << 1.0: strictly maximizes LNDS length first, breaking 1-vs-1 ties in favor of multi-copy & crisp-distance cards
        const weight =
            1 +
            (copies >= 2 ? 0.0008 : 0) +
            Math.max(0, 100 - Math.min(100, dist)) * 0.000005;
        validSeq.push({ entry, key, dist, weight });
    }

    if (validSeq.length / rawSeq.length < 0.85) {
        return { isMdSorted: false, sortPattern: 'insufficient_data', outliers: [] };
    }
    const minLen = zone === 'main' ? 20 : mainConfirmedMdSorted ? 6 : 8;
    if (validSeq.length < minLen) {
        return { isMdSorted: false, sortPattern: 'insufficient_data', outliers: [] };
    }

    // Detect YGOPro / descending-level screenshots where within-category levels/links descend (e.g. Lv10 -> Lv1, Link-4 -> Link-1)
    let levelAscPairs = 0;
    let levelDescPairs = 0;
    for (let i = 0; i < validSeq.length - 1; i++) {
        const a = validSeq[i].key;
        const b = validSeq[i + 1].key;
        if (a[0] === b[0] && a[1] === b[1] && a[2] !== b[2]) {
            if (a[2] < b[2]) levelAscPairs++;
            else levelDescPairs++;
        }
    }
    if (levelDescPairs > levelAscPairs && levelDescPairs >= 2) {
        return { isMdSorted: false, sortPattern: 'non_md_descending', outliers: [] };
    }

    // Weighted Longest Non-Decreasing Subsequence (O(n^2), n <= 60)
    const n = validSeq.length;
    const dp = new Float64Array(n);
    const prev = new Int32Array(n).fill(-1);
    let bestEnd = 0;

    for (let i = 0; i < n; i++) {
        dp[i] = validSeq[i].weight;
        for (let j = 0; j < i; j++) {
            if (compareMdSortTuple(validSeq[j].key, validSeq[i].key) <= 0) {
                const candidate = dp[j] + validSeq[i].weight;
                if (candidate > dp[i]) {
                    dp[i] = candidate;
                    prev[i] = j;
                }
            }
        }
        if (dp[i] > dp[bestEnd]) {
            bestEnd = i;
        }
    }

    const lndsPositions = new Set<number>();
    for (let cur = bestEnd; cur !== -1; cur = prev[cur]) {
        lndsPositions.add(cur);
    }

    const lndsCount = lndsPositions.size;
    const outlierPositions: number[] = [];
    for (let i = 0; i < n; i++) {
        if (!lndsPositions.has(i)) outlierPositions.push(i);
    }

    const distinctBuckets = new Set(
        [...lndsPositions].map((pos) => validSeq[pos].key.join(':'))
    ).size;

    const minRatio = zone === 'main' ? 0.88 : 0.84;
    const maxOutliers = zone === 'main' ? 4 : 2;
    const minDistinct = zone === 'main' ? 3 : 2;

    if (lndsCount / n < minRatio || outlierPositions.length > maxOutliers) {
        // Guard against noisy MD screenshots where 5+ glare/alt-art cards misrecognized (dist >= 60) while crisp cards remain strictly MD-sorted
        if (zone === 'main') {
            const crispKeys = validSeq.filter((v) => v.dist < 60).map((v) => v.key);
            if (crispKeys.length >= 18) {
                let cAsc = 0;
                let cDesc = 0;
                for (let i = 0; i < crispKeys.length - 1; i++) {
                    const a = crispKeys[i];
                    const b = crispKeys[i + 1];
                    if (a[0] === b[0] && a[1] === b[1] && a[2] !== b[2]) {
                        if (a[2] < b[2]) cAsc++;
                        else cDesc++;
                    }
                }
                const crispLnds = computeUnweightedLndsLength(crispKeys);
                if (
                    !(cDesc > cAsc && cDesc >= 2) &&
                    crispLnds / crispKeys.length >= 0.92 &&
                    crispKeys.length - crispLnds <= 2
                ) {
                    return { isMdSorted: false, sortPattern: 'insufficient_data', outliers: [] };
                }
            }
        }
        return { isMdSorted: false, sortPattern: 'non_md_disordered', outliers: [] };
    }

    if (distinctBuckets < minDistinct) {
        return { isMdSorted: false, sortPattern: 'md_compatible_narrow', outliers: [] };
    }

    const outliers: MdSortOutlierHit[] = outlierPositions.map((pos) => {
        let leftKey: MdSortTuple | null = null;
        for (let q = pos - 1; q >= 0; q--) {
            if (lndsPositions.has(q)) {
                leftKey = validSeq[q].key;
                break;
            }
        }
        let rightKey: MdSortTuple | null = null;
        for (let q = pos + 1; q < n; q++) {
            if (lndsPositions.has(q)) {
                rightKey = validSeq[q].key;
                break;
            }
        }
        return {
            idx: validSeq[pos].entry.idx,
            zone,
            isTailSlot: pos === n - 1,
            leftKey,
            rightKey,
        };
    });

    return { isMdSorted: true, sortPattern: 'md_sorted', outliers };
}

function fitsMdSortBounds(
    key: MdSortTuple,
    leftKey: MdSortTuple | null,
    rightKey: MdSortTuple | null
): boolean {
    if (leftKey && compareMdSortTuple(leftKey, key) > 0) return false;
    if (rightKey && compareMdSortTuple(key, rightKey) > 0) return false;
    return true;
}

/**
 * 在已确认符合 Master Duel 默认卡组排序的截图中：
 * 若某张模糊卡片的首选匹配违反排序位置（且距离 >= 58），而 Top-2/Top-3 备选与首选汉明距离极近（<= 6）
 * 且恰好契合左右邻卡的排序区间，则自动晋升该备选匹配。
 */
export function autoRefineRecognizedCardsByMdSort(
    recognizedCards: RecognizedCard[],
    cardInfoMap: Record<string, CardInfo>
): { cards: RecognizedCard[]; refinedIndices: number[] } {
    const validBoxEntries: GridEntryItem[] = recognizedCards
        .map((card, idx) => {
            const w = card.box.x2 - card.box.x1;
            const h = card.box.y2 - card.box.y1;
            return {
                card,
                idx,
                w,
                h,
                area: w * h,
                cx: (card.box.x1 + card.box.x2) / 2,
                cy: (card.box.y1 + card.box.y2) / 2,
            };
        })
        .filter((e) => e.w > 4 && e.h > 4);

    if (validBoxEntries.length < 25) {
        return { cards: recognizedCards, refinedIndices: [] };
    }

    const medArea = median(validBoxEntries.map((e) => e.area));
    const gridEntries =
        medArea > 0
            ? validBoxEntries.filter(
                  (e) => e.card.isEdited || (e.area <= medArea * 1.85 && e.area >= medArea * 0.48)
              )
            : validBoxEntries;

    const rows = clusterVisualGridRows(gridEntries);
    if (rows.length < 3) {
        return { cards: recognizedCards, refinedIndices: [] };
    }

    const rowStats = rows.map((row) => {
        let mCnt = 0;
        let eCnt = 0;
        for (const item of row) {
            const m = item.card.matches[item.card.selectedMatchIndex];
            if (isExtraCardInfo(m ? cardInfoMap[m.name] : undefined)) eCnt++;
            else mCnt++;
        }
        return { mCnt, eCnt };
    });

    const mainSeq: GridEntryItem[] = [];
    const extraSeq: GridEntryItem[] = [];
    rows.forEach((row, rIdx) => {
        const hasMainAbove = rowStats.slice(0, rIdx).some((s) => s.mCnt >= 4);
        const isExtraRow = hasMainAbove && rowStats[rIdx].eCnt > rowStats[rIdx].mCnt;
        if (isExtraRow) extraSeq.push(...row);
        else mainSeq.push(...row);
    });

    const copyCounts = new Map<string, number>();
    for (const c of recognizedCards) {
        const m = c.matches[c.selectedMatchIndex];
        if (m) copyCounts.set(m.name, (copyCounts.get(m.name) || 0) + 1);
    }

    const mainAnalysis = analyzeZoneMdSortOutliers(mainSeq, 'main', cardInfoMap, copyCounts, false);
    const extraAnalysis = analyzeZoneMdSortOutliers(
        extraSeq,
        'extra',
        cardInfoMap,
        copyCounts,
        mainAnalysis.isMdSorted
    );
    const allOutliers = [...mainAnalysis.outliers, ...extraAnalysis.outliers];
    if (allOutliers.length === 0) {
        return { cards: recognizedCards, refinedIndices: [] };
    }

    let nextCards: RecognizedCard[] | null = null;
    const refinedIndices: number[] = [];

    for (const hit of allOutliers) {
        if (hit.isTailSlot) continue;
        const card = recognizedCards[hit.idx];
        if (!card || card.isEdited || card.selectedMatchIndex !== 0) continue;
        const top = card.matches[0];
        if (!top || typeof top.distance !== 'number' || top.distance < 58) continue;

        for (let altIdx = 1; altIdx < card.matches.length; altIdx++) {
            const alt = card.matches[altIdx];
            if (!alt || typeof alt.distance !== 'number') continue;
            if (alt.distance - top.distance > 6 || alt.distance > 84) continue;
            const altInfo = cardInfoMap[alt.name];
            const altKey = getMdSortKey(altInfo, hit.zone);
            if (altKey && fitsMdSortBounds(altKey, hit.leftKey, hit.rightKey)) {
                if (!nextCards) nextCards = [...recognizedCards];
                nextCards[hit.idx] = {
                    ...card,
                    selectedMatchIndex: altIdx,
                };
                refinedIndices.push(hit.idx);
                break;
            }
        }
    }

    return {
        cards: nextCards || recognizedCards,
        refinedIndices,
    };
}

function maxSeverity(list: CardAnomaly[]): AnomalySeverity | undefined {
    if (list.length === 0) return undefined;
    return list.some((a) => a.severity === 'high') ? 'high' : 'medium';
}

export function formatCardAnomalyMessage(
    anomaly: CardAnomaly,
    t: (key: string, params?: Record<string, string | number>) => string
): string {
    switch (anomaly.code) {
        case 'box_outlier':
            return t('deckRisk.cardBannerBoxOutlier');
        case 'zone_mismatch_extra_in_main':
            return t('deckRisk.cardBannerExtraInMain');
        case 'zone_mismatch_main_in_extra':
            return t('deckRisk.cardBannerMainInExtra');
        case 'sort_order_outlier':
            return anomaly.suggestedName
                ? t('deckRisk.cardBannerSortOutlierSuggest', {
                      suggestion: anomaly.suggestedName,
                  })
                : t('deckRisk.cardBannerSortOutlier');
        case 'over_three_copies':
            return t('deckRisk.cardBannerOverThree', { copies: anomaly.copies ?? 4 });
        case 'md_forbidden':
            return t('deckRisk.cardBannerForbidden');
        case 'md_limit_exceeded':
            return t('deckRisk.cardBannerLimit', {
                copies: anomaly.copies ?? 2,
                limit: anomaly.limit ?? 1,
            });
        case 'low_confidence':
            return t('deckRisk.cardBannerLowConf');
    }
}

export function getMdCardLimit(
    cid: number,
    canonicalSampleCids?: number[]
): number | undefined {
    const direct = MD_REGULATION_CARDS[String(cid)];
    if (typeof direct === 'number') return direct;
    if (canonicalSampleCids) {
        for (const other of canonicalSampleCids) {
            const mapped = MD_REGULATION_CARDS[String(other)];
            if (typeof mapped === 'number') return mapped;
        }
    }
    return undefined;
}

export function evaluateDeckDiagnostics(
    recognizedCards: RecognizedCard[],
    cardInfoMap: Record<string, CardInfo>,
    options: {
        sourceType?: 'image' | 'ydk';
        locale?: Locale;
        regulationOverride?: Record<string, number>;
    } = {}
): DeckDiagnosticsResult {
    const { sourceType = 'image', locale = 'zh', regulationOverride } = options;
    const regulation = regulationOverride || MD_REGULATION_CARDS;

    const cardAnomalies = new Map<number, CardAnomaly[]>();
    const pushAnomaly = (index: number, anomaly: CardAnomaly) => {
        const arr = cardAnomalies.get(index);
        if (arr) {
            if (!arr.some((x) => x.code === anomaly.code)) arr.push(anomaly);
        } else {
            cardAnomalies.set(index, [anomaly]);
        }
    };

    let mainCount = 0;
    let extraCount = 0;
    let infoLoadedCount = 0;

    // Group copies by canonical identity (konami_id -> password -> raw match.name)
    // and track per-section (main vs extra) counts so single-section >3 copies matches Konami Neuron's exact rule
    const identityGroups = new Map<
        string,
        {
            displayName: string;
            indices: number[];
            cids: Set<number>;
        }
    >();
    const sectionIdentityGroups = new Map<
        string,
        {
            displayName: string;
            indices: number[];
        }
    >();

    recognizedCards.forEach((card, idx) => {
        const match = card.matches[card.selectedMatchIndex];
        if (!match) return;
        const info = cardInfoMap[match.name];
        const isExtra = Boolean(info && isExtraCardInfo(info));
        if (info) {
            infoLoadedCount++;
            if (isExtra) extraCount++;
            else mainCount++;
        } else {
            mainCount++;
        }

        const key =
            info?.konami_id && info.konami_id > 0
                ? `cid:${info.konami_id}`
                : info?.password && info.password > 0
                  ? `pw:${info.password}`
                  : `name:${match.name}`;
        const displayName = getLocalizedCardName(info, match.name, locale);
        const existing = identityGroups.get(key);
        if (existing) {
            existing.indices.push(idx);
            existing.cids.add(match.id);
        } else {
            identityGroups.set(key, {
                displayName,
                indices: [idx],
                cids: new Set([match.id]),
            });
        }

        const sectionKey = `${isExtra ? 'extra' : 'main'}:${key}`;
        const existingSec = sectionIdentityGroups.get(sectionKey);
        if (existingSec) {
            existingSec.indices.push(idx);
        } else {
            sectionIdentityGroups.set(sectionKey, {
                displayName,
                indices: [idx],
            });
        }
    });

    // 1. Image-specific geometric, Master Duel deterministic sort-order & pHash heuristics
    const boxOutlierIndices = new Set<number>();
    const spatialMismatchIndices: number[] = [];
    const sortOutlierIndices: number[] = [];
    const lowConfIndices: number[] = [];
    let nonMdScreenshotDetected = false;

    if (sourceType === 'image') {
        const validBoxEntries: GridEntryItem[] = recognizedCards
            .map((card, idx) => {
                const w = card.box.x2 - card.box.x1;
                const h = card.box.y2 - card.box.y1;
                return {
                    card,
                    idx,
                    w,
                    h,
                    area: w * h,
                    cx: (card.box.x1 + card.box.x2) / 2,
                    cy: (card.box.y1 + card.box.y2) / 2,
                };
            })
            .filter((e) => e.w > 4 && e.h > 4);

        // 1a. Bounding box area outliers (e.g. left-side large card preview or small UI icons)
        if (validBoxEntries.length >= 10) {
            const medArea = median(validBoxEntries.map((e) => e.area));
            if (medArea > 0) {
                for (const entry of validBoxEntries) {
                    if (entry.card.isEdited) continue;
                    if (entry.area > medArea * 1.85 || entry.area < medArea * 0.48) {
                        boxOutlierIndices.add(entry.idx);
                        pushAnomaly(entry.idx, {
                            code: 'box_outlier',
                            severity: 'high',
                        });
                    }
                }
            }
        }

        // 1b. Row-zone vs card-type conflict + 1c. Master Duel deterministic sort-order outlier check
        const gridEntries = validBoxEntries.filter((e) => !boxOutlierIndices.has(e.idx));
        if (
            gridEntries.length >= 25 &&
            recognizedCards.length > 0 &&
            infoLoadedCount / recognizedCards.length >= 0.9
        ) {
            const rows = clusterVisualGridRows(gridEntries);

            if (rows.length >= 3) {
                const rowStats = rows.map((row) => {
                    let mCnt = 0;
                    let eCnt = 0;
                    for (const item of row) {
                        const match = item.card.matches[item.card.selectedMatchIndex];
                        const info = match ? cardInfoMap[match.name] : undefined;
                        if (isExtraCardInfo(info)) eCnt++;
                        else mCnt++;
                    }
                    return { mCnt, eCnt, total: row.length };
                });

                const spatialMismatchSet = new Set<number>();

                rows.forEach((row, rIdx) => {
                    const stat = rowStats[rIdx];
                    if (stat.total < 4) return;

                    const hasMainRowAbove = rowStats
                        .slice(0, rIdx)
                        .some((s) => s.mCnt >= 4);
                    const hasMainRowBelow = rowStats
                        .slice(rIdx + 1)
                        .some((s) => s.mCnt >= 4);

                    // Main Deck row (majority Main cards) containing an isolated Extra Deck monster
                    if (
                        stat.mCnt >= 3 &&
                        stat.mCnt / stat.total >= 0.75 &&
                        stat.eCnt > 0
                    ) {
                        for (const item of row) {
                            if (item.card.isEdited) continue;
                            const match = item.card.matches[item.card.selectedMatchIndex];
                            const info = match ? cardInfoMap[match.name] : undefined;
                            if (isExtraCardInfo(info)) {
                                spatialMismatchIndices.push(item.idx);
                                spatialMismatchSet.add(item.idx);
                                pushAnomaly(item.idx, {
                                    code: 'zone_mismatch_extra_in_main',
                                    severity: 'high',
                                });
                            }
                        }
                    }

                    // Bottom Extra Deck row (majority Extra monsters, below Main Deck) containing an isolated Main Deck card
                    if (
                        hasMainRowAbove &&
                        !hasMainRowBelow &&
                        stat.eCnt >= 3 &&
                        stat.eCnt / stat.total >= 0.75 &&
                        stat.mCnt > 0
                    ) {
                        for (const item of row) {
                            if (item.card.isEdited) continue;
                            const match = item.card.matches[item.card.selectedMatchIndex];
                            const info = match ? cardInfoMap[match.name] : undefined;
                            if (info && !isExtraCardInfo(info)) {
                                spatialMismatchIndices.push(item.idx);
                                spatialMismatchSet.add(item.idx);
                                pushAnomaly(item.idx, {
                                    code: 'zone_mismatch_main_in_extra',
                                    severity: 'high',
                                });
                            }
                        }
                    }
                });

                // 1c. Master Duel deterministic sort-order check (auto-activates only when grid exhibits MD sort signature)
                const mainGridSeq: GridEntryItem[] = [];
                const extraGridSeq: GridEntryItem[] = [];
                rows.forEach((row, rIdx) => {
                    const hasMainAbove = rowStats.slice(0, rIdx).some((s) => s.mCnt >= 4);
                    const isExtraRow = hasMainAbove && rowStats[rIdx].eCnt > rowStats[rIdx].mCnt;
                    for (const item of row) {
                        if (spatialMismatchSet.has(item.idx)) continue;
                        if (isExtraRow) extraGridSeq.push(item);
                        else mainGridSeq.push(item);
                    }
                });

                const copyCountsByName = new Map<string, number>();
                for (const c of recognizedCards) {
                    const m = c.matches[c.selectedMatchIndex];
                    if (m) {
                        copyCountsByName.set(m.name, (copyCountsByName.get(m.name) || 0) + 1);
                    }
                }

                const mainSortRes = analyzeZoneMdSortOutliers(
                    mainGridSeq,
                    'main',
                    cardInfoMap,
                    copyCountsByName,
                    false
                );
                const extraSortRes = analyzeZoneMdSortOutliers(
                    extraGridSeq,
                    'extra',
                    cardInfoMap,
                    copyCountsByName,
                    mainSortRes.isMdSorted
                );

                const isNonMdPattern = (p: ZoneMdSortPattern) =>
                    p === 'non_md_descending' || p === 'non_md_disordered';
                const isMdCompatiblePattern = (p: ZoneMdSortPattern) =>
                    p === 'md_sorted' || p === 'md_compatible_narrow';

                if (
                    isNonMdPattern(mainSortRes.sortPattern) ||
                    extraSortRes.sortPattern === 'non_md_descending' ||
                    (!isMdCompatiblePattern(mainSortRes.sortPattern) &&
                        extraSortRes.sortPattern === 'non_md_disordered')
                ) {
                    nonMdScreenshotDetected = true;
                }

                for (const hit of [...mainSortRes.outliers, ...extraSortRes.outliers]) {
                    const card = recognizedCards[hit.idx];
                    if (!card || card.isEdited) continue;
                    const selected = card.matches[card.selectedMatchIndex];
                    const dist = typeof selected?.distance === 'number' ? selected.distance : 0;

                    // Exempt a single crisp (dist < 60) tail card newly dragged onto the end of Main/Extra in MD Deck Editor before saving/sorting
                    if (hit.isTailSlot && dist > 0 && dist < 60) {
                        continue;
                    }

                    let suggestedName: string | undefined;
                    if (selected) {
                        for (let altIdx = 0; altIdx < card.matches.length; altIdx++) {
                            if (altIdx === card.selectedMatchIndex) continue;
                            const alt = card.matches[altIdx];
                            if (!alt || alt.name === selected.name) continue;
                            if (
                                typeof alt.distance === 'number' &&
                                dist > 0 &&
                                alt.distance - dist > 18
                            ) {
                                continue;
                            }
                            const altInfo = cardInfoMap[alt.name];
                            const altKey = getMdSortKey(altInfo, hit.zone);
                            if (altKey && fitsMdSortBounds(altKey, hit.leftKey, hit.rightKey)) {
                                suggestedName = getLocalizedCardName(altInfo, alt.name, locale);
                                break;
                            }
                        }
                    }

                    sortOutlierIndices.push(hit.idx);
                    pushAnomaly(hit.idx, {
                        code: 'sort_order_outlier',
                        severity: dist >= 65 ? 'high' : 'medium',
                        distance: dist || undefined,
                        suggestedName,
                    });
                }
            }
        }

        // 1c. pHash Hamming distance & Top1-Top2 ambiguity check
        recognizedCards.forEach((card, idx) => {
            if (card.isEdited || card.selectedMatchIndex !== 0) return;
            const top = card.matches[0];
            if (!top || typeof top.distance !== 'number' || top.distance <= 0) return;

            const runnerUp = card.matches.find((m, i) => i > 0 && m.name !== top.name);
            const gap = runnerUp ? runnerUp.distance - top.distance : 999;

            if (top.distance >= 86) {
                lowConfIndices.push(idx);
                pushAnomaly(idx, {
                    code: 'low_confidence',
                    severity: 'high',
                    distance: top.distance,
                });
            } else if (top.distance >= 74 && gap <= 5) {
                lowConfIndices.push(idx);
                pushAnomaly(idx, {
                    code: 'low_confidence',
                    severity: 'medium',
                    distance: top.distance,
                });
            }
        });
    }

    // 2. Single-section copy count (> 3) & Master Duel Banlist checks
    const overThreeItems: { name: string; count: number; indices: number[] }[] = [];
    const forbiddenItems: { name: string; indices: number[] }[] = [];
    const limitExceededItems: { name: string; count: number; limit: number; indices: number[] }[] = [];

    for (const secGroup of sectionIdentityGroups.values()) {
        const copies = secGroup.indices.length;
        if (copies > 3) {
            overThreeItems.push({
                name: `${secGroup.displayName} ×${copies}`,
                count: copies,
                indices: secGroup.indices,
            });
            for (const idx of secGroup.indices) {
                pushAnomaly(idx, {
                    code: 'over_three_copies',
                    severity: 'high',
                    copies,
                    limit: 3,
                });
            }
        }
    }

    for (const group of identityGroups.values()) {
        const copies = group.indices.length;

        // Check unpacked Master Duel regulation
        let mdLimit: number | undefined;
        for (const cid of group.cids) {
            const val = regulation[String(cid)];
            if (typeof val === 'number') {
                mdLimit = val;
                break;
            }
        }

        if (mdLimit === 0) {
            forbiddenItems.push({
                name: group.displayName,
                indices: group.indices,
            });
            for (const idx of group.indices) {
                pushAnomaly(idx, {
                    code: 'md_forbidden',
                    severity: 'high',
                    limit: 0,
                    copies,
                });
            }
        } else if ((mdLimit === 1 || mdLimit === 2) && copies > mdLimit) {
            limitExceededItems.push({
                name: `${group.displayName} (${copies}/${mdLimit})`,
                count: copies,
                limit: mdLimit,
                indices: group.indices,
            });
            for (const idx of group.indices) {
                pushAnomaly(idx, {
                    code: 'md_limit_exceeded',
                    severity: 'medium',
                    limit: mdLimit,
                    copies,
                });
            }
        }
    }

    // Build aggregated, deduplicated DeckRiskItem list for the pre-generation modal
    const risks: DeckRiskItem[] = [];

    if (extraCount > 15) {
        const extraIndices: number[] = [];
        recognizedCards.forEach((c, i) => {
            const m = c.matches[c.selectedMatchIndex];
            if (m && isExtraCardInfo(cardInfoMap[m.name])) extraIndices.push(i);
        });
        risks.push({
            id: 'extra_over_15',
            category: 'extra_over_15',
            severity: 'high',
            count: extraCount,
            limit: 15,
            cardIndices: extraIndices.slice(15),
        });
    }

    if (mainCount > 60) {
        risks.push({
            id: 'main_over_60',
            category: 'main_over_60',
            severity: 'high',
            count: mainCount,
            limit: 60,
            cardIndices: [],
        });
    } else if (mainCount > 0 && mainCount < 40) {
        risks.push({
            id: 'main_under_40',
            category: 'main_under_40',
            severity: 'medium',
            count: mainCount,
            limit: 40,
            cardIndices: [],
        });
    }

    if (nonMdScreenshotDetected) {
        risks.push({
            id: 'non_md_screenshot',
            category: 'non_md_screenshot',
            severity: 'medium',
            cardIndices: [],
        });
    }

    const spatialSet = new Set<number>([
        ...boxOutlierIndices,
        ...spatialMismatchIndices,
    ]);
    if (spatialSet.size > 0) {
        const indices = [...spatialSet].sort((a, b) => a - b);
        const names = indices.map((idx) => {
            const m = recognizedCards[idx]?.matches[recognizedCards[idx].selectedMatchIndex];
            return m ? getLocalizedCardName(cardInfoMap[m.name], m.name, locale) : `#${idx + 1}`;
        });
        risks.push({
            id: 'spatial_or_box_outlier',
            category: 'spatial_or_box_outlier',
            severity: 'high',
            count: indices.length,
            cardIndices: indices,
            cardNames: [...new Set(names)],
        });
    }

    const sortOutlierSet = new Set<number>(sortOutlierIndices);
    if (sortOutlierIndices.length > 0) {
        const indices = [...sortOutlierSet].sort((a, b) => a - b);
        const names = indices.map((idx) => {
            const m = recognizedCards[idx]?.matches[recognizedCards[idx].selectedMatchIndex];
            return m ? getLocalizedCardName(cardInfoMap[m.name], m.name, locale) : `#${idx + 1}`;
        });
        const hasHighSort = indices.some((idx) =>
            (cardAnomalies.get(idx) || []).some(
                (a) => a.code === 'sort_order_outlier' && a.severity === 'high'
            )
        );
        risks.push({
            id: 'sort_order_outlier',
            category: 'sort_order_outlier',
            severity: hasHighSort ? 'high' : 'medium',
            count: indices.length,
            cardIndices: indices,
            cardNames: [...new Set(names)],
        });
    }

    if (overThreeItems.length > 0) {
        risks.push({
            id: 'over_three_copies',
            category: 'over_three_copies',
            severity: 'high',
            blocking: true,
            cardIndices: overThreeItems.flatMap((x) => x.indices),
            cardNames: overThreeItems.map((x) => x.name),
        });
    }

    if (forbiddenItems.length > 0) {
        risks.push({
            id: 'md_forbidden',
            category: 'md_forbidden',
            severity: 'high',
            cardIndices: forbiddenItems.flatMap((x) => x.indices),
            cardNames: forbiddenItems.map((x) => x.name),
        });
    }

    if (limitExceededItems.length > 0) {
        risks.push({
            id: 'md_limit_exceeded',
            category: 'md_limit_exceeded',
            severity: 'medium',
            cardIndices: limitExceededItems.flatMap((x) => x.indices),
            cardNames: limitExceededItems.map((x) => x.name),
        });
    }

    // Exclude indices already reported in spatialSet or sortOutlierSet so we don't double-report the same card
    const pureLowConfIndices = lowConfIndices.filter(
        (idx) => !spatialSet.has(idx) && !sortOutlierSet.has(idx)
    );
    if (pureLowConfIndices.length > 0) {
        const names = pureLowConfIndices.map((idx) => {
            const m = recognizedCards[idx]?.matches[recognizedCards[idx].selectedMatchIndex];
            return m ? getLocalizedCardName(cardInfoMap[m.name], m.name, locale) : `#${idx + 1}`;
        });
        const hasHigh = pureLowConfIndices.some((idx) =>
            (cardAnomalies.get(idx) || []).some(
                (a) => a.code === 'low_confidence' && a.severity === 'high'
            )
        );
        risks.push({
            id: 'low_confidence',
            category: 'low_confidence',
            severity: hasHigh ? 'high' : 'medium',
            count: pureLowConfIndices.length,
            cardIndices: pureLowConfIndices,
            cardNames: [...new Set(names)],
        });
    }

    const cardSeverity = new Map<number, AnomalySeverity>();
    for (const [idx, list] of cardAnomalies.entries()) {
        const sev = maxSeverity(list);
        if (sev) cardSeverity.set(idx, sev);
    }

    return {
        cardAnomalies,
        cardSeverity,
        risks,
        mainCount,
        extraCount,
    };
}

// Master Duel Meta / TCG-camp vs YGOPro / Baige-camp password divergence caused by DUAD-JP first-print errata:
//   - YGOPro / MyCard / MDPro3 / EdoPro / GetDeck: 74733322 = 神艺学都 (CID 21465, Field), 48739627 = 无垢预幻视 (CID 21466, Normal)
//   - Master Duel Meta / YGOPRODeck / Yugipedia:   48739627 = 神艺学都 (CID 21465, Field), 74733322 = 无垢预幻视 (CID 21466, Normal)
export const MDM_YDK_PASSWORD_SWAP: Readonly<Record<string, string>> = {
    '48739627': '74733322',
    '74733322': '48739627',
};

export const MDM_YDK_SWAP_PASSWORDS: readonly string[] = Object.keys(MDM_YDK_PASSWORD_SWAP);

export function hasMdmSwapCandidatePassword(passwords: readonly string[]): boolean {
    return passwords.some((pw) => Object.prototype.hasOwnProperty.call(MDM_YDK_PASSWORD_SWAP, pw));
}

export function rewriteMdmSwappedYdkText(rawYdkText: string): string {
    const lines = rawYdkText.split(/(\r?\n)/);
    let section: 'main' | 'extra' | 'side' | null = null;
    return lines
        .map((token) => {
            if (token === '\n' || token === '\r\n') return token;
            const trimmed = token.trim();
            if (trimmed === '#main') {
                section = 'main';
                return token;
            }
            if (trimmed === '#extra') {
                section = 'extra';
                return token;
            }
            if (trimmed === '!side') {
                section = 'side';
                return token;
            }
            if (section === 'main' && /^\d+$/.test(trimmed)) {
                const norm = String(Number(trimmed));
                const mapped = MDM_YDK_PASSWORD_SWAP[norm];
                if (mapped) return token.replace(trimmed, mapped);
            }
            return token;
        })
        .join('');
}

export function reconcileMdmYdkPasswords(
    main: readonly string[],
    cardInfoByPassword: ReadonlyMap<string, { cardInfo: CardInfo }>,
    options?: { rawYdkText?: string; fileName?: string }
): { main: string[]; swapped: boolean } {
    if (!hasMdmSwapCandidatePassword(main)) {
        return { main: [...main], swapped: false };
    }

    const rawText = options?.rawYdkText ?? '';
    const createdByMatch = rawText.match(/^[ \t]*#created[ \t]+by\b([^\r\n]*)$/im);
    const hasCreatedByLine = Boolean(createdByMatch);
    const creator = createdByMatch ? createdByMatch[1].trim() : '';

    const isExplicitCampBHeader =
        creator.length > 0 && /master\s*duel\s*meta|\bmdm\b|ygoprodeck/i.test(creator);
    const isExplicitCampAHeader = hasCreatedByLine && creator.length > 0 && !isExplicitCampBHeader;

    // Never alter YDKs explicitly tagged by YGOPro ("..."), MDPro3, GetDeck, EDOPro, YGOMobile, etc.
    if (isExplicitCampAHeader) {
        return { main: [...main], swapped: false };
    }

    // Master Duel Meta's "Share... -> as YDK File" always downloads "ydk-decklist.ydk" with "#created by \n"
    const isMdmEmptyCreatorHeader = hasCreatedByLine && creator === '';
    const isMdmFileName = Boolean(
        options?.fileName && /^ydk-decklist(?:[\s_()0-9-]+)?\.ydk$/i.test(options.fileName.trim())
    );

    const keysA: MdSortTuple[] = [];
    const keysB: MdSortTuple[] = [];
    const fixedKeys: MdSortTuple[] = [];

    for (const pw of main) {
        const swappedPw = MDM_YDK_PASSWORD_SWAP[pw] ?? pw;
        const infoA = cardInfoByPassword.get(pw)?.cardInfo;
        const infoB = cardInfoByPassword.get(swappedPw)?.cardInfo;
        const keyA = getMdSortKey(infoA, 'main');
        const keyB = getMdSortKey(infoB, 'main');
        if (keyA && keyB) {
            keysA.push(keyA);
            keysB.push(keyB);
            if (swappedPw === pw) {
                fixedKeys.push(keyA);
            }
        }
    }

    const n = keysB.length;
    const lndsA = computeUnweightedLndsLength(keysA);
    const lndsB = computeUnweightedLndsLength(keysB);

    let ascMonsterSteps = 0;
    let descMonsterSteps = 0;
    let ascFixedSteps = 0;
    let descFixedSteps = 0;
    let prevMonster: MdSortTuple | null = null;
    let prevFixed: MdSortTuple | null = null;

    for (const k of fixedKeys) {
        if (prevFixed) {
            const cmp = compareMdSortTuple(prevFixed, k);
            if (cmp < 0) ascFixedSteps++;
            else if (cmp > 0) descFixedSteps++;
        }
        prevFixed = k;

        if (k[0] === 1) {
            if (prevMonster) {
                const mCmp = compareMdSortTuple(prevMonster, k);
                if (mCmp < 0) ascMonsterSteps++;
                else if (mCmp > 0) descMonsterSteps++;
            }
            prevMonster = k;
        }
    }

    const hasMdAscendingDirection =
        (ascMonsterSteps >= 1 && descMonsterSteps === 0) ||
        (ascMonsterSteps >= 2 && ascMonsterSteps >= descMonsterSteps * 3) ||
        (ascMonsterSteps === 0 &&
            descMonsterSteps === 0 &&
            ascFixedSteps >= 2 &&
            descFixedSteps === 0);

    const isMdAscendingOrder =
        n >= 12 &&
        n / main.length >= 0.85 &&
        lndsB / n >= 0.92 &&
        hasMdAscendingDirection &&
        lndsB >= lndsA;

    const shouldSwap =
        isExplicitCampBHeader ||
        (isMdmFileName && isMdmEmptyCreatorHeader && lndsB >= lndsA) ||
        ((isMdmFileName || isMdmEmptyCreatorHeader) && isMdAscendingOrder) ||
        (!hasCreatedByLine && isMdAscendingOrder && lndsB > lndsA);

    if (!shouldSwap) {
        return { main: [...main], swapped: false };
    }

    return {
        main: main.map((pw) => MDM_YDK_PASSWORD_SWAP[pw] ?? pw),
        swapped: true,
    };
}
