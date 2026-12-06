import mdRegulationData from '../../public/md_regulation.json';
import { CardInfo, RecognizedCard } from '../types';
import { Locale } from '../i18n';
import { getLocalizedCardName } from '../i18n/cardName';

export type AnomalySeverity = 'high' | 'medium';

export type CardAnomalyCode =
    | 'box_outlier'
    | 'zone_mismatch_extra_in_main'
    | 'zone_mismatch_main_in_extra'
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
}

export type DeckRiskCategory =
    | 'extra_over_15'
    | 'main_over_60'
    | 'main_under_40'
    | 'over_three_copies'
    | 'spatial_or_box_outlier'
    | 'md_forbidden'
    | 'md_limit_exceeded'
    | 'low_confidence';

export interface DeckRiskItem {
    id: string;
    category: DeckRiskCategory;
    severity: AnomalySeverity;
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

    // Group copies by canonical identity (password if available, else raw match.name)
    const identityGroups = new Map<
        string,
        {
            displayName: string;
            indices: number[];
            cids: Set<number>;
        }
    >();

    recognizedCards.forEach((card, idx) => {
        const match = card.matches[card.selectedMatchIndex];
        if (!match) return;
        const info = cardInfoMap[match.name];
        if (info) {
            infoLoadedCount++;
            if (isExtraCardInfo(info)) extraCount++;
            else mainCount++;
        } else {
            mainCount++;
        }

        const key =
            info?.password && info.password > 0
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
    });

    // 1. Image-specific geometric & pHash heuristics
    const boxOutlierIndices = new Set<number>();
    const spatialMismatchIndices: number[] = [];
    const lowConfIndices: number[] = [];

    if (sourceType === 'image') {
        const validBoxEntries = recognizedCards
            .map((card, idx) => {
                const w = card.box.x2 - card.box.x1;
                const h = card.box.y2 - card.box.y1;
                return { card, idx, w, h, area: w * h, cy: (card.box.y1 + card.box.y2) / 2 };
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

        // 1b. Row-zone vs card-type conflict (Main Deck row containing Extra monster or vice versa)
        const gridEntries = validBoxEntries.filter((e) => !boxOutlierIndices.has(e.idx));
        if (
            gridEntries.length >= 25 &&
            recognizedCards.length > 0 &&
            infoLoadedCount / recognizedCards.length >= 0.9
        ) {
            const medH = median(gridEntries.map((e) => e.h));
            const rowTolerance = Math.max(8, medH * 0.55);
            const sortedByY = [...gridEntries].sort((a, b) => a.cy - b.cy);

            const rows: (typeof gridEntries)[] = [];
            for (const item of sortedByY) {
                const lastRow = rows[rows.length - 1];
                if (!lastRow) {
                    rows.push([item]);
                } else {
                    const rowAvgY =
                        lastRow.reduce((sum, r) => sum + r.cy, 0) / lastRow.length;
                    if (Math.abs(item.cy - rowAvgY) <= rowTolerance) {
                        lastRow.push(item);
                    } else {
                        rows.push([item]);
                    }
                }
            }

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
                                pushAnomaly(item.idx, {
                                    code: 'zone_mismatch_main_in_extra',
                                    severity: 'high',
                                });
                            }
                        }
                    }
                });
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

    // 2. Copy count (> 3) & Master Duel Banlist checks
    const overThreeItems: { name: string; count: number; indices: number[] }[] = [];
    const forbiddenItems: { name: string; indices: number[] }[] = [];
    const limitExceededItems: { name: string; count: number; limit: number; indices: number[] }[] = [];

    for (const group of identityGroups.values()) {
        const copies = group.indices.length;
        if (copies > 3) {
            overThreeItems.push({
                name: `${group.displayName} ×${copies}`,
                count: copies,
                indices: group.indices,
            });
            for (const idx of group.indices) {
                pushAnomaly(idx, {
                    code: 'over_three_copies',
                    severity: 'high',
                    copies,
                    limit: 3,
                });
            }
        }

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

    if (overThreeItems.length > 0) {
        risks.push({
            id: 'over_three_copies',
            category: 'over_three_copies',
            severity: 'high',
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

    // Exclude indices already reported in spatialSet so we don't double-report the same card
    const pureLowConfIndices = lowConfIndices.filter((idx) => !spatialSet.has(idx));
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
