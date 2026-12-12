"use client";

import React, { useEffect, useState, useCallback, useMemo, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import BottomDrawer from '../components/ui/BottomDrawer';
import HoloCard, { warmHoloCardImages } from '../components/ui/HoloCard';
import LanguageSwitcher from '../components/ui/LanguageSwitcher';
import DeckLookupModal, {
    extractDeckCodeFromInput,
    getRecentDeckLookups,
    saveRecentDeckLookup,
} from '../components/ui/DeckLookupModal';
import {
    fetchApi,
    getCardImageUrl,
    getCardThumbnailUrl,
    getDeckDetailApiPath,
    resolveFallbackCardImageUrl,
    siteUrl,
} from '../config';
import { useTranslation } from '@/app/i18n';
import { CardInfo } from '../types';
import { cidCardInfoCache, fetchCardInfoByCids, getCardBadges } from '../utils/cardApi';
import { getLocalizedCardName, getLocalizedCardText } from '../i18n/cardName';
import { safeGetStorage, safeSetStorage } from '../utils/browserSafe';

interface DeckData {
    monsters: string[];
    spells: string[];
    traps: string[];
    extra: string[];
    side?: string[];
}

interface DeckResponse {
    deck_code: string;
    deck: DeckData;
    card_count: number;
    created_at: number;
}

type ViewMode = 'tiled' | 'stacked' | 'list';
const VIEW_MODE_STORAGE_KEY = 'getdeck-deck-view-mode';

function formatCardDesc(desc: string): string {
    if (!desc) return '';
    return desc.replace(/([^\n])(①|②|③|④|⑤|⑥|⑦|⑧|⑨|⑩)(?=：|:)/g, '$1\n$2');
}

interface GroupedCardEntry {
    cid: string;
    count: number;
    firstIndex: number;
    indices: number[];
}

function groupCardsWithOffset(cids: string[], baseOffset: number): GroupedCardEntry[] {
    const map = new Map<string, GroupedCardEntry>();
    cids.forEach((cid, i) => {
        const flatIndex = baseOffset + i;
        const existing = map.get(cid);
        if (existing) {
            existing.count += 1;
            existing.indices.push(flatIndex);
        } else {
            map.set(cid, {
                cid,
                count: 1,
                firstIndex: flatIndex,
                indices: [flatIndex],
            });
        }
    });
    return [...map.values()];
}

function CardThumbnail({
    cid,
    baigeId,
    name,
    countBadge,
    isActive,
    isPinned,
    locale,
    onHover,
    onClick,
}: {
    cid: string;
    baigeId: number | null;
    name: string;
    countBadge?: number;
    isActive: boolean;
    isPinned: boolean;
    locale: string;
    onHover?: () => void;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            aria-label={name || cid}
            onMouseEnter={onHover}
            onClick={onClick}
            title={name}
            className={`group relative block w-full aspect-[59/86] rounded-[4px] overflow-hidden bg-(--background-tertiary) cursor-pointer transition-[box-shadow,filter,transform] duration-150 focus:outline-none ${
                isPinned
                    ? 'ring-2 ring-(--primary) shadow-md -translate-y-0.5 z-10'
                    : isActive
                      ? 'ring-2 ring-(--primary)/70 z-10'
                      : 'hover:brightness-105 hover:-translate-y-0.5 hover:shadow-sm'
            }`}
        >
            {baigeId ? (
                <img
                    src={getCardThumbnailUrl(baigeId, locale, 'half')}
                    alt={name || cid}
                    decoding="async"
                    onError={(e) => {
                        const fb = resolveFallbackCardImageUrl(e.currentTarget.src);
                        if (fb) e.currentTarget.src = fb;
                    }}
                    className="w-full h-full object-cover select-none card-image"
                    loading="lazy"
                    draggable={false}
                />
            ) : (
                <div className="w-full h-full flex items-center justify-center p-1">
                    <span className="text-[10px] text-(--foreground-muted) line-clamp-3 leading-tight text-center">
                        {name || '?'}
                    </span>
                </div>
            )}

            {countBadge && countBadge > 1 && (
                <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 backdrop-blur-xs text-[11px] font-mono font-bold text-white leading-none shadow">
                    ×{countBadge}
                </span>
            )}
        </button>
    );
}

function CardInspector({
    cid,
    cardInfo,
    copiesInDeck,
    currentIndex,
    totalCount,
    onStep,
    isMobileDrawer = false,
}: {
    cid: string | null;
    cardInfo: CardInfo | null;
    copiesInDeck: number;
    currentIndex: number;
    totalCount: number;
    onStep: (delta: number) => void;
    isMobileDrawer?: boolean;
}) {
    const { t, locale } = useTranslation();

    if (!cid) {
        return null;
    }

    if (!cardInfo) {
        return (
            <div className="flex-1 flex items-center justify-center p-8">
                <div className="w-7 h-7 rounded-full border-2 border-(--card-border) border-t-(--primary) animate-spin" />
            </div>
        );
    }

    const localizedName = getLocalizedCardName(cardInfo, cardInfo.name?.zh || cid, locale);
    const localizedText = getLocalizedCardText(cardInfo, locale);
    const badges = getCardBadges(cardInfo, locale);

    return (
        <div className="flex flex-col h-full overflow-hidden">
            {/* 顶部信息区 */}
            <div className="px-5 pt-4 pb-3.5 border-b border-(--card-border) bg-(--card-bg) shrink-0">
                <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-1">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-(--primary)/10 text-(--primary) text-[11px] font-semibold tabular-nums">
                                {t('deck.inDeckCount', { count: copiesInDeck })}
                            </span>
                        </div>
                        <h2 className="text-base sm:text-lg font-bold text-(--foreground) leading-snug break-words">
                            {localizedName}
                        </h2>
                    </div>

                    {cardInfo.password > 0 && (
                        <a
                            href={`https://ygocdb.com/card/${cardInfo.password}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs text-(--foreground-muted) hover:text-(--foreground) transition-colors"
                            title={t('deck.openYgocdb')}
                        >
                            <span>{t('deck.openYgocdb')}</span>
                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                            </svg>
                        </a>
                    )}
                </div>

                {badges.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                        {badges.map((badge, i) => (
                            <span key={i} className="badge text-[11px]">
                                {badge}
                            </span>
                        ))}
                    </div>
                )}
            </div>

            {/* 卡图与效果文本（独立顺滑滚动） */}
            <div className="flex-1 overflow-y-auto custom-scrollbar px-5 py-4 space-y-4">
                {cardInfo.password > 0 && (
                    <div className="max-w-[210px] mx-auto">
                        <HoloCard
                            src={getCardImageUrl(cardInfo.password, locale)}
                            alt={localizedName}
                        />
                    </div>
                )}

                {localizedText && (
                    <div className="rounded-xl border border-(--card-border) bg-(--background-secondary) p-3.5">
                        <p className="text-[13px] text-(--foreground) leading-relaxed whitespace-pre-line">
                            {formatCardDesc(localizedText)}
                        </p>
                    </div>
                )}
            </div>

            {/* 底部切卡条 & 识别入口 */}
            <div className="px-4 py-2.5 border-t border-(--card-border) bg-(--card-bg) flex items-center justify-between gap-2 shrink-0">
                <div className="inline-flex items-center gap-1">
                    <button
                        type="button"
                        onClick={() => onStep(-1)}
                        disabled={totalCount <= 1}
                        className="px-2.5 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs text-(--foreground-muted) hover:text-(--foreground) disabled:opacity-40 transition-colors cursor-pointer"
                        title={t('deck.prevCard')}
                    >
                        ← {isMobileDrawer ? t('deck.prevCard') : ''}
                    </button>
                    <span className="px-2 text-xs font-mono text-(--foreground-subtle) tabular-nums">
                        {currentIndex + 1} / {totalCount}
                    </span>
                    <button
                        type="button"
                        onClick={() => onStep(1)}
                        disabled={totalCount <= 1}
                        className="px-2.5 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs text-(--foreground-muted) hover:text-(--foreground) disabled:opacity-40 transition-colors cursor-pointer"
                        title={t('deck.nextCard')}
                    >
                        {isMobileDrawer ? t('deck.nextCard') + ' ' : ''}→
                    </button>
                </div>

                <Link
                    href="/"
                    className="text-xs text-(--foreground-muted) hover:text-(--primary) transition-colors truncate"
                >
                    {t('deck.recognizeMyDeck')} →
                </Link>
            </div>
        </div>
    );
}

function DeckContent() {
    const { t, locale, localeReady } = useTranslation();
    const router = useRouter();
    const searchParams = useSearchParams();
    const deckCodeParam = searchParams.get('code');

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [deckData, setDeckData] = useState<DeckResponse | null>(null);
    const [emptyLookupInput, setEmptyLookupInput] = useState('');
    const [recents, setRecents] = useState(() => getRecentDeckLookups());

    const [viewMode, setViewMode] = useState<ViewMode>('tiled');
    const [hoverIndex, setHoverIndex] = useState(0);
    const [pinnedIndex, setPinnedIndex] = useState<number | null>(null);
    const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
    const [showLookupModal, setShowLookupModal] = useState(false);

    const [copiedCode, setCopiedCode] = useState(false);
    const [copiedLink, setCopiedLink] = useState(false);
    const [isExportingYdk, setIsExportingYdk] = useState(false);
    const [ydkExported, setYdkExported] = useState(false);
    const [ydkModalContent, setYdkModalContent] = useState<string | null>(null);

    const [cardInfoMap, setCardInfoMap] = useState<Record<string, CardInfo>>({});

    const [isMobile, setIsMobile] = useState(
        () => typeof window !== 'undefined' && window.innerWidth < 1024
    );

    useEffect(() => {
        const savedMode = safeGetStorage(VIEW_MODE_STORAGE_KEY);
        if (savedMode === 'tiled' || savedMode === 'stacked' || savedMode === 'list') {
            setViewMode(savedMode);
        }
        const checkMobile = () => setIsMobile(window.innerWidth < 1024);
        checkMobile();
        window.addEventListener('resize', checkMobile);
        return () => window.removeEventListener('resize', checkMobile);
    }, []);

    const changeViewMode = (mode: ViewMode) => {
        setViewMode(mode);
        safeSetStorage(VIEW_MODE_STORAGE_KEY, mode);
    };

    // 拉取卡组详情
    useEffect(() => {
        const normalizedCode = deckCodeParam ? extractDeckCodeFromInput(deckCodeParam) : null;
        setDeckData(null);
        setHoverIndex(0);
        setPinnedIndex(null);
        setMobileDetailOpen(false);
        setRecents(getRecentDeckLookups());

        if (!deckCodeParam || !deckCodeParam.trim()) {
            setLoading(false);
            setError(null);
            return;
        }

        if (!normalizedCode) {
            setLoading(false);
            setError(t('deck.deckNotFound'));
            return;
        }

        let cancelled = false;
        setLoading(true);
        setError(null);

        fetchApi(getDeckDetailApiPath(normalizedCode), { cache: 'no-store' })
            .then((res) => {
                if (!res.ok) throw new Error(t('deck.deckNotFound'));
                return res.json();
            })
            .then((data: DeckResponse) => {
                if (cancelled) return;
                setDeckData(data);
                saveRecentDeckLookup(data.deck_code, data.card_count);
                setRecents(getRecentDeckLookups());
            })
            .catch((err) => {
                if (!cancelled) setError(err.message || t('deck.loadFailed'));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [deckCodeParam]); // eslint-disable-line react-hooks/exhaustive-deps

    const monsters = useMemo(() => deckData?.deck.monsters || [], [deckData]);
    const spells = useMemo(() => deckData?.deck.spells || [], [deckData]);
    const traps = useMemo(() => deckData?.deck.traps || [], [deckData]);
    const mainDeck = useMemo(
        () => [...monsters, ...spells, ...traps],
        [monsters, spells, traps]
    );
    const extraDeck = useMemo(() => deckData?.deck.extra || [], [deckData]);
    const sideDeck = useMemo(() => deckData?.deck.side || [], [deckData]);

    const allCards = useMemo(
        () => [...mainDeck, ...extraDeck, ...sideDeck],
        [mainDeck, extraDeck, sideDeck]
    );

    const extraStart = mainDeck.length;
    const sideStart = mainDeck.length + extraDeck.length;

    // 一次性批量拉取整套卡组的卡片元数据
    useEffect(() => {
        if (allCards.length === 0) {
            setCardInfoMap({});
            return;
        }
        let cancelled = false;
        if (!localeReady) return;
        const uniqueCids = [...new Set(allCards)];
        fetchCardInfoByCids(uniqueCids, locale).then((map) => {
            if (!cancelled) setCardInfoMap({ ...cidCardInfoCache, ...map });
        });
        return () => {
            cancelled = true;
        };
    }, [allCards, locale, localeReady]);

    // PC 端后台空闲预热整套卡组唯一大图，消除首次悬浮切换卡图时的网络等待
    useEffect(() => {
        if (allCards.length === 0) return;
        const urls: string[] = [];
        for (const cid of new Set(allCards)) {
            const info = cardInfoMap[cid] || cidCardInfoCache[cid];
            if (info?.password && info.password > 0) {
                urls.push(getCardImageUrl(info.password, locale));
            }
        }
        return warmHoloCardImages(urls);
    }, [allCards, cardInfoMap, locale]);

    const copyCountByCid = useMemo(() => {
        const counts = new Map<string, number>();
        for (const cid of allCards) {
            counts.set(cid, (counts.get(cid) || 0) + 1);
        }
        return counts;
    }, [allCards]);

    const activeIndex = useMemo(() => {
        if (allCards.length === 0) return -1;
        const raw = pinnedIndex !== null ? pinnedIndex : hoverIndex;
        return Math.max(0, Math.min(allCards.length - 1, raw));
    }, [allCards.length, pinnedIndex, hoverIndex]);

    const activeCid = activeIndex >= 0 ? allCards[activeIndex] : null;
    const activeCardInfo = activeCid ? cardInfoMap[activeCid] || cidCardInfoCache[activeCid] || null : null;

    const stepCard = useCallback(
        (delta: number) => {
            if (allCards.length === 0) return;
            const cur = pinnedIndex !== null ? pinnedIndex : hoverIndex;
            const next = (cur + delta + allCards.length) % allCards.length;
            setHoverIndex(next);
            if (pinnedIndex !== null || isMobile) {
                setPinnedIndex(next);
            }
        },
        [allCards.length, pinnedIndex, hoverIndex, isMobile]
    );

    // 键盘快捷键：← → 切卡，Esc 解除锁定，/ 快捷查码
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (showLookupModal || ydkModalContent) return;
            const tag = (e.target as HTMLElement)?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;

            if (e.key === '/') {
                e.preventDefault();
                setShowLookupModal(true);
            } else if (e.key === 'Escape' && pinnedIndex !== null) {
                setPinnedIndex(null);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                stepCard(-1);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                stepCard(1);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [showLookupModal, ydkModalContent, pinnedIndex, stepCard]);

    const handleCardSelect = useCallback(
        (index: number) => {
            setHoverIndex(index);
            if (isMobile) {
                setPinnedIndex(index);
                setMobileDetailOpen(true);
            } else {
                setPinnedIndex((prev) => (prev === index ? null : index));
            }
        },
        [isMobile]
    );

    const handleCardHover = useCallback(
        (index: number) => {
            if (!isMobile && pinnedIndex === null) {
                setHoverIndex(index);
            }
        },
        [isMobile, pinnedIndex]
    );

    const handleCopyCode = useCallback(() => {
        if (!deckData) return;
        navigator.clipboard.writeText(deckData.deck_code).catch(() => {});
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 1800);
    }, [deckData]);

    const handleCopyShareLink = useCallback(() => {
        if (!deckData) return;
        const origin = typeof window !== 'undefined' ? window.location.origin : siteUrl;
        const link = `${origin}/deck/?code=${encodeURIComponent(deckData.deck_code)}`;
        navigator.clipboard.writeText(link).catch(() => {});
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 1800);
    }, [deckData]);

    const handleExportYdk = useCallback(async () => {
        if (isExportingYdk || !deckData) return;
        setIsExportingYdk(true);
        try {
            const infoMap =
                Object.keys(cardInfoMap).length > 0
                    ? cardInfoMap
                    : await fetchCardInfoByCids(allCards, locale);

            const toPasswords = (ids: string[]) =>
                ids
                    .map((cid) => infoMap[cid]?.password)
                    .filter((pw): pw is number => typeof pw === 'number' && pw > 0);

            const ydk = [
                '#created by GetDeck',
                '#main',
                ...toPasswords(mainDeck).map(String),
                '#extra',
                ...toPasswords(extraDeck).map(String),
                '!side',
                ...toPasswords(sideDeck).map(String),
                '',
            ].join('\n');

            navigator.clipboard.writeText(ydk).catch(() => {});

            if (window.innerWidth < 1024) {
                setYdkModalContent(ydk);
            } else {
                const blob = new Blob([ydk], { type: 'text/plain' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${deckData.deck_code || 'deck'}.ydk`;
                a.click();
                URL.revokeObjectURL(url);
            }

            setYdkExported(true);
            setTimeout(() => setYdkExported(false), 1800);
        } finally {
            setIsExportingYdk(false);
        }
    }, [isExportingYdk, deckData, cardInfoMap, allCards, mainDeck, extraDeck, sideDeck, locale]);

    const getName = useCallback(
        (cid: string) => {
            const info = cardInfoMap[cid] || cidCardInfoCache[cid];
            return info ? getLocalizedCardName(info, info.name?.zh || cid, locale) : '';
        },
        [cardInfoMap, locale]
    );

    const getBaigeId = useCallback(
        (cid: string) => {
            const pw = (cardInfoMap[cid] || cidCardInfoCache[cid])?.password;
            return pw && pw > 0 ? pw : null;
        },
        [cardInfoMap]
    );

    // 叠放与分类卡表分组
    const mainStacked = useMemo(() => groupCardsWithOffset(mainDeck, 0), [mainDeck]);
    const extraStacked = useMemo(
        () => groupCardsWithOffset(extraDeck, extraStart),
        [extraDeck, extraStart]
    );
    const sideStacked = useMemo(
        () => groupCardsWithOffset(sideDeck, sideStart),
        [sideDeck, sideStart]
    );

    const monsterGroups = useMemo(() => groupCardsWithOffset(monsters, 0), [monsters]);
    const spellGroups = useMemo(
        () => groupCardsWithOffset(spells, monsters.length),
        [spells, monsters.length]
    );
    const trapGroups = useMemo(
        () => groupCardsWithOffset(traps, monsters.length + spells.length),
        [traps, monsters.length, spells.length]
    );

    const parsedEmptyCode = extractDeckCodeFromInput(emptyLookupInput);

    const renderListCategory = (
        label: string,
        dotColor: string,
        totalCardsInCat: number,
        groups: GroupedCardEntry[]
    ) => {
        if (groups.length === 0) return null;
        return (
            <div className="rounded-xl border border-(--card-border) bg-(--card-bg) overflow-hidden">
                <div className="px-3.5 py-2.5 border-b border-(--card-border) bg-(--background-secondary)/60 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                        <span className="text-xs font-semibold text-(--foreground)">{label}</span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-(--foreground-muted)">
                        {totalCardsInCat}
                    </span>
                </div>
                <div className="divide-y divide-(--card-border)/60">
                    {groups.map((g) => {
                        const isPinnedGroup =
                            pinnedIndex !== null && g.indices.includes(pinnedIndex);
                        const isActiveGroup = g.indices.includes(activeIndex);
                        const baigeId = getBaigeId(g.cid);
                        const name = getName(g.cid) || g.cid;
                        return (
                            <button
                                key={`${label}-${g.cid}`}
                                type="button"
                                onMouseEnter={() => handleCardHover(g.firstIndex)}
                                onClick={() => handleCardSelect(g.firstIndex)}
                                className={`w-full px-3 py-2 flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                                    isPinnedGroup
                                        ? 'bg-(--primary)/12'
                                        : isActiveGroup
                                          ? 'bg-(--background-secondary)'
                                          : 'hover:bg-(--background-secondary)/70'
                                }`}
                            >
                                <div className="w-7 h-10 rounded-[3px] overflow-hidden bg-(--background-tertiary) shrink-0">
                                    {baigeId ? (
                                        <img
                                            src={getCardThumbnailUrl(baigeId, locale, 'mini')}
                                            alt={name}
                                            decoding="async"
                                            onError={(e) => {
                                                const fb = resolveFallbackCardImageUrl(e.currentTarget.src);
                                                if (fb) e.currentTarget.src = fb;
                                            }}
                                            className="w-full h-full object-cover card-image"
                                            loading="lazy"
                                        />
                                    ) : null}
                                </div>
                                <span className="flex-1 min-w-0 text-sm text-(--foreground) truncate">
                                    {name}
                                </span>
                                <span
                                    className={`px-1.5 py-0.5 rounded font-mono tabular-nums text-xs font-semibold shrink-0 ${
                                        g.count > 1
                                            ? 'bg-(--primary)/12 text-(--primary)'
                                            : 'text-(--foreground-muted)'
                                    }`}
                                >
                                    ×{g.count}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    };

    const renderGridSection = (
        title: string,
        accentClass: string,
        subtitleBadge: string | null,
        rawCids: string[],
        baseOffset: number,
        stackedGroups: GroupedCardEntry[]
    ) => {
        if (rawCids.length === 0) return null;

        const isStacked = viewMode === 'stacked';

        return (
            <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className={`w-1 h-4 rounded-full ${accentClass}`} />
                        <h3 className="text-xs sm:text-sm font-semibold text-(--foreground)">
                            {title}
                        </h3>
                        <span className="px-1.5 py-0.5 rounded-md bg-(--card-bg) border border-(--card-border) text-xs font-mono tabular-nums font-medium text-(--foreground-muted)">
                            {rawCids.length}
                        </span>
                        {subtitleBadge && (
                            <span className="text-xs tabular-nums text-(--foreground-subtle) ml-1">
                                {subtitleBadge}
                            </span>
                        )}
                    </div>
                </div>

                {isStacked ? (
                    <div className="grid grid-cols-4 sm:grid-cols-6 xl:grid-cols-7 gap-2 sm:gap-2.5">
                        {stackedGroups.map((group) => (
                            <CardThumbnail
                                key={`stk-${baseOffset}-${group.cid}`}
                                cid={group.cid}
                                baigeId={getBaigeId(group.cid)}
                                name={getName(group.cid)}
                                countBadge={group.count}
                                isActive={group.indices.includes(activeIndex)}
                                isPinned={
                                    pinnedIndex !== null && group.indices.includes(pinnedIndex)
                                }
                                locale={locale}
                                onHover={() => handleCardHover(group.firstIndex)}
                                onClick={() => handleCardSelect(group.firstIndex)}
                            />
                        ))}
                    </div>
                ) : (
                    <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-1 sm:gap-1.5">
                        {rawCids.map((cid, i) => {
                            const flatIdx = baseOffset + i;
                            return (
                                <CardThumbnail
                                    key={`tile-${flatIdx}-${cid}`}
                                    cid={cid}
                                    baigeId={getBaigeId(cid)}
                                    name={getName(cid)}
                                    isActive={activeIndex === flatIdx}
                                    isPinned={pinnedIndex === flatIdx}
                                    locale={locale}
                                    onHover={() => handleCardHover(flatIdx)}
                                    onClick={() => handleCardSelect(flatIdx)}
                                />
                            );
                        })}
                    </div>
                )}
            </section>
        );
    };

    const mainBreakdownText = t('deck.typeBreakdown', {
        m: monsters.length,
        s: spells.length,
        t: traps.length,
    });

    return (
        <div className="h-dvh flex flex-col bg-(--background) overflow-hidden">
            {/* 顶栏：清晰操作收口，永不被详情面板遮挡 */}
            <header className="h-14 border-b border-(--card-border) bg-(--card-bg)/85 backdrop-blur-md flex items-center justify-between px-3 sm:px-5 shrink-0 gap-2 z-30">
                <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
                    <Link
                        href="/"
                        className="flex items-center gap-2 hover:opacity-80 transition-opacity shrink-0"
                    >
                        <div className="w-8 h-8 rounded-lg bg-(--primary) flex items-center justify-center">
                            <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                            </svg>
                        </div>
                        <span className="font-semibold text-(--foreground) hidden sm:inline">
                            GetDeck
                        </span>
                    </Link>

                    {deckData && (
                        <>
                            <span className="h-5 w-px bg-(--card-border) shrink-0" />
                            <button
                                type="button"
                                onClick={handleCopyCode}
                                title={t('deck.copyDeckCode')}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs sm:text-sm font-mono tabular-nums font-semibold transition-colors cursor-pointer ${
                                    copiedCode
                                        ? 'border-(--success)/40 bg-(--success)/10 text-(--success)'
                                        : 'border-(--card-border) bg-(--background-secondary) hover:border-(--primary)/50 text-(--foreground)'
                                }`}
                            >
                                <span>{deckData.deck_code}</span>
                                {copiedCode ? (
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                    </svg>
                                ) : (
                                    <svg className="w-3.5 h-3.5 text-(--foreground-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                    </svg>
                                )}
                            </button>
                        </>
                    )}
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                    {deckData && (
                        <>
                            <button
                                type="button"
                                onClick={() => setShowLookupModal(true)}
                                title={t('deck.switchCode') + ' (/)'}
                                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs font-medium text-(--foreground-muted) hover:text-(--foreground) transition-colors cursor-pointer"
                            >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
                                </svg>
                                <span className="hidden md:inline">{t('deck.switchCode')}</span>
                                <kbd className="hidden xl:inline text-[10px] font-mono px-1 rounded bg-(--card-bg) border border-(--card-border) text-(--foreground-subtle)">
                                    /
                                </kbd>
                            </button>

                            <button
                                type="button"
                                onClick={handleCopyShareLink}
                                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs font-medium text-(--foreground) transition-colors cursor-pointer"
                            >
                                {copiedLink ? (
                                    <>
                                        <svg className="w-3.5 h-3.5 text-(--success)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                        </svg>
                                        <span className="text-(--success)">{t('deck.linkCopied')}</span>
                                    </>
                                ) : (
                                    <>
                                        <svg className="w-3.5 h-3.5 text-(--foreground-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                                        </svg>
                                        <span>{t('deck.copyLink')}</span>
                                    </>
                                )}
                            </button>

                            <button
                                type="button"
                                onClick={() => void handleExportYdk()}
                                disabled={isExportingYdk}
                                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs font-medium text-(--foreground) transition-colors cursor-pointer disabled:opacity-50"
                            >
                                {ydkExported ? (
                                    <>
                                        <svg className="w-3.5 h-3.5 text-(--success)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                        </svg>
                                        <span className="text-(--success)">{t('common.copied')}</span>
                                    </>
                                ) : (
                                    <>
                                        <svg className="w-3.5 h-3.5 text-(--foreground-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                        </svg>
                                        <span>{t('sidebar.exportYdk')}</span>
                                    </>
                                )}
                            </button>
                        </>
                    )}

                    <LanguageSwitcher />
                </div>
            </header>

            {/* 主体内容区 */}
            <div className="flex-1 flex overflow-hidden">
                {loading ? (
                    <div className="flex-1 flex flex-col items-center justify-center gap-3">
                        <div className="w-9 h-9 rounded-full border-2 border-(--card-border) border-t-(--primary) animate-spin" />
                        <p className="text-sm text-(--foreground-muted)">{t('deck.loadingDeck')}</p>
                    </div>
                ) : !deckData ? (
                    <div className="flex-1 flex flex-col items-center justify-center px-4">
                        <div className="w-full max-w-md rounded-2xl border border-(--card-border) bg-(--card-bg) p-6 shadow-xs space-y-4">
                            <div>
                                <h1 className="text-lg font-bold text-(--foreground)">
                                    {t('deck.lookupTitle')}
                                </h1>
                                <p className="text-xs text-(--foreground-muted) mt-1 leading-relaxed">
                                    {error ? (
                                        <span className="text-(--error)">{error}</span>
                                    ) : (
                                        t('deck.lookupDesc')
                                    )}
                                </p>
                            </div>

                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    if (!parsedEmptyCode) return;
                                    router.push(`/deck/?code=${encodeURIComponent(parsedEmptyCode)}`);
                                }}
                                className="space-y-3"
                            >
                                <div className="flex items-center rounded-xl border border-(--card-border) bg-(--background-secondary) focus-within:border-(--primary) transition-colors">
                                    <input
                                        type="text"
                                        value={emptyLookupInput}
                                        onChange={(e) => setEmptyLookupInput(e.target.value)}
                                        placeholder={t('deck.lookupPlaceholder')}
                                        maxLength={200}
                                        autoFocus
                                        autoComplete="off"
                                        spellCheck={false}
                                        className="flex-1 min-w-0 px-3.5 py-2.5 bg-transparent text-sm font-mono text-(--foreground) placeholder:font-sans placeholder:text-(--foreground-subtle) focus:outline-none"
                                    />
                                    <button
                                        type="submit"
                                        disabled={!parsedEmptyCode}
                                        className="m-1.5 px-4 py-1.5 rounded-lg bg-(--primary) hover:bg-(--primary-hover) text-white text-xs sm:text-sm font-semibold disabled:opacity-40 transition-colors cursor-pointer disabled:cursor-default"
                                    >
                                        {t('deck.lookupSubmit')} →
                                    </button>
                                </div>
                            </form>

                            {recents.length > 0 && (
                                <div className="pt-1">
                                    <p className="text-[11px] font-medium text-(--foreground-subtle) mb-2">
                                        {t('deck.recentLookups')}
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                        {recents.map((item) => (
                                            <button
                                                key={item.code}
                                                type="button"
                                                onClick={() =>
                                                    router.push(
                                                        `/deck/?code=${encodeURIComponent(item.code)}`
                                                    )
                                                }
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-(--background-secondary) hover:bg-(--background-tertiary) border border-(--card-border) text-xs transition-colors cursor-pointer"
                                            >
                                                <span className="font-mono font-medium text-(--foreground)">
                                                    {item.code}
                                                </span>
                                                {typeof item.cardCount === 'number' && (
                                                    <span className="text-[10px] text-(--foreground-subtle)">
                                                        {t('deck.cardCountBadge', { count: item.cardCount })}
                                                    </span>
                                                )}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            <div className="pt-2 border-t border-(--card-border) flex justify-between items-center text-xs">
                                <Link
                                    href="/"
                                    className="text-(--foreground-muted) hover:text-(--foreground) transition-colors"
                                >
                                    ← {t('deck.backToHome')}
                                </Link>
                            </div>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* 左侧主舞台：自然纵向滚动 + 三视图无缝切换 */}
                        <main className="flex-1 flex flex-col overflow-hidden bg-canvas-dots">
                            {/* 次级控制栏：卡组构成拆解 + 视图模式切换器 */}
                            <div className="px-3 sm:px-6 py-2.5 border-b border-(--card-border) bg-(--card-bg)/75 backdrop-blur-xs flex flex-wrap items-center justify-between gap-2 shrink-0">
                                <div className="flex items-center gap-2 text-xs tabular-nums text-(--foreground-muted)">
                                    <span className="font-medium text-(--foreground)">
                                        {sideDeck.length > 0
                                            ? t('deck.mainExtraSideSummary', {
                                                  main: mainDeck.length,
                                                  extra: extraDeck.length,
                                                  side: sideDeck.length,
                                              })
                                            : t('deck.mainExtraSummary', {
                                                  main: mainDeck.length,
                                                  extra: extraDeck.length,
                                              })}
                                    </span>
                                    {mainDeck.length > 0 && (
                                        <span className="hidden sm:inline text-(--foreground-subtle)">
                                            ({mainBreakdownText})
                                        </span>
                                    )}
                                </div>

                                {/* 视图切换：平铺 / 叠放 / 卡表 */}
                                <div className="inline-flex p-0.5 rounded-lg border border-(--card-border) bg-(--background-secondary)">
                                    {(
                                        [
                                            { id: 'tiled', label: t('deck.viewTiled') },
                                            { id: 'stacked', label: t('deck.viewStacked') },
                                            { id: 'list', label: t('deck.viewList') },
                                        ] as { id: ViewMode; label: string }[]
                                    ).map((tab) => (
                                        <button
                                            key={tab.id}
                                            type="button"
                                            onClick={() => changeViewMode(tab.id)}
                                            className={`px-2.5 sm:px-3 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                                                viewMode === tab.id
                                                    ? 'bg-(--card-bg) text-(--foreground) shadow-2xs'
                                                    : 'text-(--foreground-muted) hover:text-(--foreground)'
                                            }`}
                                        >
                                            {tab.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* 内容滚动区（完全原生垂直滚动，不劫持滚轮） */}
                            <div className="flex-1 overflow-y-auto custom-scrollbar px-3 sm:px-6 py-4 sm:py-5 pb-24 lg:pb-8">
                                <div className="max-w-[920px] mx-auto space-y-5">
                                    {viewMode === 'list' ? (
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                                            <div className="space-y-4">
                                                {renderListCategory(
                                                    t('deck.monsters'),
                                                    'bg-amber-500',
                                                    monsters.length,
                                                    monsterGroups
                                                )}
                                            </div>
                                            <div className="space-y-4">
                                                {renderListCategory(
                                                    t('deck.spells'),
                                                    'bg-emerald-500',
                                                    spells.length,
                                                    spellGroups
                                                )}
                                                {renderListCategory(
                                                    t('deck.traps'),
                                                    'bg-pink-500',
                                                    traps.length,
                                                    trapGroups
                                                )}
                                                {renderListCategory(
                                                    t('deck.extraDeck'),
                                                    'bg-(--primary)',
                                                    extraDeck.length,
                                                    extraStacked
                                                )}
                                                {renderListCategory(
                                                    t('deck.sideDeck'),
                                                    'bg-neutral-400',
                                                    sideDeck.length,
                                                    sideStacked
                                                )}
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            {renderGridSection(
                                                t('deck.mainDeck'),
                                                'bg-amber-500',
                                                mainBreakdownText,
                                                mainDeck,
                                                0,
                                                mainStacked
                                            )}
                                            {renderGridSection(
                                                t('deck.extraDeck'),
                                                'bg-(--primary)',
                                                null,
                                                extraDeck,
                                                extraStart,
                                                extraStacked
                                            )}
                                            {renderGridSection(
                                                t('deck.sideDeck'),
                                                'bg-neutral-400',
                                                null,
                                                sideDeck,
                                                sideStart,
                                                sideStacked
                                            )}
                                        </>
                                    )}
                                </div>
                            </div>
                        </main>

                        {/* 右侧常驻单卡检视栏（PC 端悬停即预览，点击可锁定阅读） */}
                        <aside className="hidden lg:flex w-[360px] xl:w-[390px] border-l border-(--card-border) bg-(--card-bg) flex-col shrink-0 overflow-hidden">
                            <CardInspector
                                cid={activeCid}
                                cardInfo={activeCardInfo}
                                copiesInDeck={activeCid ? copyCountByCid.get(activeCid) || 1 : 0}
                                currentIndex={activeIndex}
                                totalCount={allCards.length}
                                onStep={stepCard}
                            />
                        </aside>
                    </>
                )}
            </div>

            {/* 移动端底部悬浮操作栏（仅小屏手机显示，>=640px 由顶栏承载避免重复） */}
            {deckData && (
                <div className="sm:hidden fixed bottom-5 inset-x-4 z-20 flex justify-center pointer-events-none">
                    <div className="pointer-events-auto flex items-center gap-1.5 p-1.5 rounded-2xl bg-(--card-bg)/95 backdrop-blur-md border border-(--card-border) shadow-xl max-w-md w-full">
                        <button
                            type="button"
                            onClick={handleCopyCode}
                            className={`flex-1 py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold text-white transition-colors flex items-center justify-center gap-1.5 ${
                                copiedCode ? 'bg-(--success)' : 'bg-(--primary) active:bg-(--primary-hover)'
                            }`}
                        >
                            {copiedCode ? (
                                <>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                    </svg>
                                    <span>{t('common.copied')}</span>
                                </>
                            ) : (
                                <>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                    </svg>
                                    <span>{t('deck.copyDeckCode')}</span>
                                </>
                            )}
                        </button>

                        <button
                            type="button"
                            onClick={() => void handleExportYdk()}
                            disabled={isExportingYdk}
                            className="py-2.5 px-3.5 rounded-xl bg-(--background-secondary) active:bg-(--card-border) text-xs sm:text-sm font-medium text-(--foreground) transition-colors"
                        >
                            YDK
                        </button>

                        <button
                            type="button"
                            onClick={handleCopyShareLink}
                            className="py-2.5 px-3 rounded-xl bg-(--background-secondary) active:bg-(--card-border) text-xs sm:text-sm font-medium text-(--foreground) transition-colors"
                            title={t('deck.copyLink')}
                        >
                            {copiedLink ? '✓' : t('common.share')}
                        </button>
                    </div>
                </div>
            )}

            {/* 移动端单卡详情抽屉（支持上下张连续翻阅） */}
            <BottomDrawer
                isOpen={mobileDetailOpen && activeCid !== null}
                onClose={() => {
                    setMobileDetailOpen(false);
                    setPinnedIndex(null);
                }}
                maxHeight="86vh"
            >
                <div className="h-[78vh] flex flex-col">
                    <CardInspector
                        cid={activeCid}
                        cardInfo={activeCardInfo}
                        copiesInDeck={activeCid ? copyCountByCid.get(activeCid) || 1 : 0}
                        currentIndex={activeIndex}
                        totalCount={allCards.length}
                        onStep={stepCard}
                        isMobileDrawer
                    />
                </div>
            </BottomDrawer>

            {/* 快捷卡组码查询弹窗 */}
            <DeckLookupModal
                isOpen={showLookupModal}
                onClose={() => setShowLookupModal(false)}
                currentCode={deckData?.deck_code}
                onSelectCode={(code) => router.push(`/deck/?code=${encodeURIComponent(code)}`)}
            />

            {/* 移动端 YDK 预览弹窗 */}
            {ydkModalContent && (
                <div
                    className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-xs px-4"
                    onClick={() => setYdkModalContent(null)}
                >
                    <div
                        className="w-full max-w-md rounded-2xl bg-(--card-bg) border border-(--card-border) shadow-2xl overflow-hidden"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="p-4 border-b border-(--card-border) flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <svg className="w-4 h-4 text-(--success)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                </svg>
                                <span className="text-sm font-medium text-(--foreground)">
                                    {t('deck.ydkCopied')}
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setYdkModalContent(null)}
                                className="p-1 rounded-lg hover:bg-(--background-secondary) text-(--foreground-muted)"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                        <div className="p-4">
                            <pre className="text-xs text-(--foreground-muted) bg-(--background-secondary) rounded-lg p-3 max-h-60 overflow-y-auto whitespace-pre font-mono">
                                {ydkModalContent}
                            </pre>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function DeckDetailPage() {
    return (
        <Suspense
            fallback={
                <div className="h-dvh bg-(--background) flex items-center justify-center">
                    <div className="w-9 h-9 rounded-full border-2 border-(--card-border) border-t-(--primary) animate-spin" />
                </div>
            }
        >
            <DeckContent />
        </Suspense>
    );
}
