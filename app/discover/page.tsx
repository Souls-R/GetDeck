'use client';

import React, {
    useEffect,
    useLayoutEffect,
    useState,
    useMemo,
    useCallback,
    useRef,
    Suspense,
} from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslation, Locale } from '@/app/i18n';
import LanguageSwitcher from '@/app/components/ui/LanguageSwitcher';
import SiteFooter from '@/app/components/ui/SiteFooter';
import { HOLO_SQUIRCLE_PATH } from '@/app/components/ui/HoloCard';
import { getCardThumbnailUrl, resolveFallbackCardImageUrl } from '@/app/config';
import {
    DISCOVER_GENERATED_CODES_KEY,
    LocalizedLabel,
    MdmCommentItem,
    MdmDeckItem,
    DiscoverPayload,
    getCachedDiscoverPayload,
    loadDiscoverPayload,
    preloadDeckDetail,
    preloadMdmDeckCards,
    recordDiscoverScroll,
    markEnteringDeckFromDiscover,
    consumeDiscoverScrollRestore,
} from '@/app/utils/discoverStore';

export {
    DISCOVER_GENERATED_CODES_KEY,
    type LocalizedLabel,
    type MdmCommentItem,
    type MdmDeckItem,
    type DiscoverPayload,
};

type MdmCategoryFilter = 'all' | 'tournament' | 'rated' | 'master1';

const PAGE_SIZE = 15;

function parseCategoryParam(val: string | null): MdmCategoryFilter {
    if (val === 'tournament' || val === 'rated' || val === 'master1') return val;
    return 'all';
}

function parseVisibleCountParam(val: string | null): number {
    if (!val) return PAGE_SIZE;
    const parsed = Number(val);
    return Number.isFinite(parsed) && parsed >= PAGE_SIZE ? Math.min(200, Math.floor(parsed)) : PAGE_SIZE;
}

function buildDiscoverHref(
    cat: MdmCategoryFilter,
    arch: string | null,
    q: string,
    count: number
): string {
    const params = new URLSearchParams();
    if (cat !== 'all') params.set('cat', cat);
    if (arch) params.set('arch', arch);
    if (q.trim()) params.set('q', q.trim());
    if (count > PAGE_SIZE) params.set('n', String(count));
    const qs = params.toString();
    return qs ? `/discover/?${qs}` : '/discover/';
}

function pickLabel(label: LocalizedLabel | null | undefined, locale: Locale): string {
    if (!label) return '';
    return label[locale] || label.zh || label.en;
}

function DiscoverContent() {
    const { t, locale } = useTranslation();
    const router = useRouter();
    const searchParams = useSearchParams();

    // Initialize synchronously from memory cache so returning from /deck/ renders full height on Frame 0 (0ms, zero skeleton flash)
    const [data, setData] = useState<DiscoverPayload | null>(() => getCachedDiscoverPayload());
    const [loading, setLoading] = useState<boolean>(() => getCachedDiscoverPayload() === null);

    const [mdmCategory, setMdmCategory] = useState<MdmCategoryFilter>(() =>
        parseCategoryParam(searchParams.get('cat'))
    );
    const [selectedArchetypeId, setSelectedArchetypeId] = useState<string | null>(() =>
        searchParams.get('arch')
    );
    const [searchQuery, setSearchQuery] = useState<string>(() => searchParams.get('q') || '');
    const [visibleCount, setVisibleCount] = useState<number>(() =>
        parseVisibleCountParam(searchParams.get('n'))
    );
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const searchSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const currentHref = useMemo(
        () => buildDiscoverHref(mdmCategory, selectedArchetypeId, searchQuery, visibleCount),
        [mdmCategory, selectedArchetypeId, searchQuery, visibleCount]
    );
    const currentQueryKey = useMemo(() => {
        const idx = currentHref.indexOf('?');
        return idx >= 0 ? currentHref.slice(idx + 1) : '';
    }, [currentHref]);

    // Keep state synced when user presses browser Back/Forward across URL filter states
    useEffect(() => {
        const urlCat = parseCategoryParam(searchParams.get('cat'));
        const urlArch = searchParams.get('arch');
        const urlQ = searchParams.get('q') || '';
        const urlN = parseVisibleCountParam(searchParams.get('n'));

        setMdmCategory((prev) => (prev === urlCat ? prev : urlCat));
        setSelectedArchetypeId((prev) => (prev === urlArch ? prev : urlArch));
        setSearchQuery((prev) => (prev === urlQ ? prev : urlQ));
        setVisibleCount((prev) => (prev === urlN ? prev : urlN));
    }, [searchParams]);

    // Fetch payload if not already cached in memory
    useEffect(() => {
        if (getCachedDiscoverPayload()) {
            setData(getCachedDiscoverPayload());
            setLoading(false);
            return;
        }

        let cancelled = false;
        loadDiscoverPayload()
            .then((json) => {
                if (!cancelled) {
                    setData(json);
                    setLoading(false);
                }
            })
            .catch(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, []);

    // Passively track scrollY so browser Forward/Back always knows the exact pixel offset
    useEffect(() => {
        const onScroll = () => {
            recordDiscoverScroll(currentQueryKey, window.scrollY, currentHref);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => window.removeEventListener('scroll', onScroll);
    }, [currentQueryKey, currentHref]);

    // Synchronously restore scroll position before first browser paint when returning from /deck/
    useLayoutEffect(() => {
        if (!data) return;
        const savedY = consumeDiscoverScrollRestore(currentQueryKey);
        if (savedY !== null && savedY > 0) {
            window.scrollTo(0, savedY);
            const raf = requestAnimationFrame(() => {
                if (Math.abs(window.scrollY - savedY) > 2) {
                    window.scrollTo(0, savedY);
                }
            });
            return () => cancelAnimationFrame(raf);
        }
    }, [data, currentQueryKey]);

    const syncUrlParams = useCallback(
        (
            nextCat: MdmCategoryFilter,
            nextArch: string | null,
            nextQ: string,
            nextCount: number
        ) => {
            const href = buildDiscoverHref(nextCat, nextArch, nextQ, nextCount);
            router.replace(href, { scroll: false });
        },
        [router]
    );

    const handleCategoryChange = useCallback(
        (nextCat: MdmCategoryFilter) => {
            setMdmCategory(nextCat);
            setVisibleCount(PAGE_SIZE);
            syncUrlParams(nextCat, selectedArchetypeId, searchQuery, PAGE_SIZE);
        },
        [selectedArchetypeId, searchQuery, syncUrlParams]
    );

    const handleArchetypeChange = useCallback(
        (nextArch: string | null) => {
            setSelectedArchetypeId(nextArch);
            setVisibleCount(PAGE_SIZE);
            syncUrlParams(mdmCategory, nextArch, searchQuery, PAGE_SIZE);
        },
        [mdmCategory, searchQuery, syncUrlParams]
    );

    const handleSearchInputChange = useCallback(
        (val: string) => {
            setSearchQuery(val);
            setVisibleCount(PAGE_SIZE);
            if (searchSyncTimerRef.current) clearTimeout(searchSyncTimerRef.current);
            searchSyncTimerRef.current = setTimeout(() => {
                syncUrlParams(mdmCategory, selectedArchetypeId, val, PAGE_SIZE);
            }, 220);
        },
        [mdmCategory, selectedArchetypeId, syncUrlParams]
    );

    const handleLoadMore = useCallback(() => {
        const nextCount = visibleCount + PAGE_SIZE;
        setVisibleCount(nextCount);
        syncUrlParams(mdmCategory, selectedArchetypeId, searchQuery, nextCount);
    }, [visibleCount, mdmCategory, selectedArchetypeId, searchQuery, syncUrlParams]);

    const handleResetFilters = useCallback(() => {
        setSelectedArchetypeId(null);
        setMdmCategory('all');
        setSearchQuery('');
        setVisibleCount(PAGE_SIZE);
        syncUrlParams('all', null, '', PAGE_SIZE);
    }, [syncUrlParams]);

    const handleCopyCode = useCallback((code: string, key: string) => {
        navigator.clipboard?.writeText(code).catch(() => {});
        setCopiedKey(key);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1600);
    }, []);

    const handleBeforeEnterDeck = useCallback(() => {
        markEnteringDeckFromDiscover(currentQueryKey, window.scrollY, currentHref);
    }, [currentQueryKey, currentHref]);

    const handleRandomDraw = useCallback(() => {
        const pool = data?.community.randomPool || [];
        if (pool.length === 0) return;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        handleBeforeEnterDeck();
        router.push(`/deck/?code=${encodeURIComponent(pick)}&random=1`);
    }, [data, router, handleBeforeEnterDeck]);

    const formatRelativeTime = useCallback(
        (ts: number): string => {
            const diffMs = Math.max(0, Date.now() - ts);
            const hours = Math.floor(diffMs / 3600_000);
            if (hours < 1) return t('discover.justNow');
            if (hours < 24) return t('discover.hoursAgo', { n: hours });
            const days = Math.floor(hours / 24);
            if (days <= 14) return t('discover.daysAgo', { n: days });
            const d = new Date(ts);
            return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
        },
        [t]
    );

    // Decks in the active category (used to compute real non-zero archetype pill counts)
    const categoryFilteredDecks = useMemo(() => {
        if (!data) return [];
        return mdmCategory === 'all'
            ? data.mdm.decks
            : data.mdm.decks.filter((d) => d.category === mdmCategory);
    }, [data, mdmCategory]);

    // Archetype pills ordered by MDM meta tier power, ONLY showing archetypes with >0 decks in current category
    const availableArchetypePills = useMemo(() => {
        if (!data) return [];
        const countMap = new Map<string, { count: number; label: LocalizedLabel }>();
        for (const d of categoryFilteredDecks) {
            const prev = countMap.get(d.archetypeId);
            if (prev) prev.count += 1;
            else countMap.set(d.archetypeId, { count: 1, label: d.archetype });
        }

        const ordered: { id: string; name: LocalizedLabel; count: number; tier: number }[] = [];
        const seen = new Set<string>();
        for (const arch of data.mdm.archetypes) {
            const hit = countMap.get(arch.id);
            if (hit && hit.count > 0) {
                ordered.push({ id: arch.id, name: arch.name, count: hit.count, tier: arch.tier });
                seen.add(arch.id);
            }
        }
        for (const [id, info] of countMap.entries()) {
            if (!seen.has(id) && info.count >= 2) {
                ordered.push({ id, name: info.label, count: info.count, tier: 5 });
            }
        }
        return ordered.slice(0, 14);
    }, [data, categoryFilteredDecks]);

    // Auto-clear selectedArchetypeId if switching category leaves 0 decks for that archetype
    const activeArchetypeId = useMemo(() => {
        if (!selectedArchetypeId) return null;
        return categoryFilteredDecks.some((d) => d.archetypeId === selectedArchetypeId)
            ? selectedArchetypeId
            : null;
    }, [selectedArchetypeId, categoryFilteredDecks]);

    const filteredMdmDecks = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return categoryFilteredDecks.filter((d) => {
            if (activeArchetypeId && d.archetypeId !== activeArchetypeId) return false;
            if (!q) return true;
            const hay = [
                d.archetype.zh,
                d.archetype.ja,
                d.archetype.en,
                d.engine?.zh || '',
                d.engine?.en || '',
                d.badge.zh,
                d.author,
            ]
                .join(' ')
                .toLowerCase();
            return hay.includes(q);
        });
    }, [categoryFilteredDecks, activeArchetypeId, searchQuery]);

    const visibleMdmDecks = useMemo(
        () => filteredMdmDecks.slice(0, visibleCount),
        [filteredMdmDecks, visibleCount]
    );

    return (
        <div className="min-h-screen bg-(--background) flex flex-col">
            <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
                <defs>
                    <clipPath id="discover-card-squircle" clipPathUnits="objectBoundingBox">
                        <path d={HOLO_SQUIRCLE_PATH} />
                    </clipPath>
                </defs>
            </svg>
            {/* Top Navbar */}
            <nav className="sticky top-0 z-40 bg-(--background)/80 backdrop-blur-md border-b border-(--card-border)">
                <div className="px-4 sm:px-6 h-14 flex items-center justify-between">
                    <Link href="/" className="flex items-center gap-2 hover:opacity-80 transition-opacity">
                        <div className="w-8 h-8 rounded-lg bg-(--primary) flex items-center justify-center">
                            <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                            </svg>
                        </div>
                        <span className="font-semibold text-(--foreground)">GetDeck</span>
                    </Link>

                    <div className="flex items-center gap-3 sm:gap-4">
                        <LanguageSwitcher />
                    </div>
                </div>
            </nav>

            {/* Editorial Single-Column Container */}
            <main className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
                <header className="mb-10">
                    <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-(--foreground)">
                        {t('discover.pageTitle')}
                    </h1>
                    <p className="text-sm text-(--foreground-muted) mt-1.5">
                        {t('discover.pageSubtitle')}
                    </p>
                </header>

                {/* Section 1: Top 5 Trending (7d) + Random Deck Button */}
                <section className="mb-14">
                    <div className="flex items-center justify-between gap-4 mb-3">
                        <h2 className="text-sm font-semibold text-(--foreground)">
                            {t('discover.hot7dTitle')}
                        </h2>

                        <button
                            type="button"
                            disabled={!data?.community.randomPool?.length}
                            onClick={handleRandomDraw}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-(--card-border) bg-(--background-secondary) hover:border-(--foreground-muted) text-xs font-medium text-(--foreground) transition-colors cursor-pointer disabled:opacity-40"
                        >
                            <svg className="w-3.5 h-3.5 text-(--foreground-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M19.5 12c0-1.232-.046-2.453-.138-3.662a4.006 4.006 0 00-3.7-3.7 48.678 48.678 0 00-7.324 0 4.006 4.006 0 00-3.7 3.7c-.017.22-.032.441-.046.662M19.5 12l3-3m-3 3l-3-3m-12 3c0 1.232.046 2.453.138 3.662a4.006 4.006 0 003.7 3.7 48.656 48.656 0 007.324 0 4.006 4.006 0 003.7-3.7c.017-.22.032-.441.046-.662M4.5 12l3 3m-3-3l-3 3" />
                            </svg>
                            <span>{t('discover.randomDraw')}</span>
                        </button>
                    </div>

                    {loading ? (
                        <div className="divide-y divide-(--card-border) border-t border-b border-(--card-border)">
                            {Array.from({ length: 5 }).map((_, i) => (
                                <div key={i} className="h-12 animate-pulse" />
                            ))}
                        </div>
                    ) : (
                        <div className="divide-y divide-(--card-border) border-t border-b border-(--card-border)">
                            {(data?.community.top7d || []).slice(0, 5).map((item, idx) => {
                                const cKey = `hot_${item.deckCode}`;
                                const copied = copiedKey === cKey;
                                return (
                                    <Link
                                        key={item.deckCode}
                                        href={`/deck/?code=${encodeURIComponent(item.deckCode)}&from=discover`}
                                        onClick={handleBeforeEnterDeck}
                                        onMouseEnter={() => preloadDeckDetail(item.deckCode, locale)}
                                        className="py-3 flex items-center justify-between gap-4 group hover:bg-(--background-secondary)/60 px-2 -mx-2 rounded-lg transition-colors"
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span className="w-5 text-xs font-mono tabular-nums text-(--foreground-subtle) shrink-0">
                                                {String(idx + 1).padStart(2, '0')}
                                            </span>
                                            {item.coverPassword > 0 && (
                                                <img
                                                    src={getCardThumbnailUrl(item.coverPassword, locale, 'mini')}
                                                    alt=""
                                                    loading="lazy"
                                                    onError={(e) => {
                                                        const fb = resolveFallbackCardImageUrl(e.currentTarget.src);
                                                        if (fb) e.currentTarget.src = fb;
                                                    }}
                                                    style={{ clipPath: 'url(#discover-card-squircle)' }}
                                                    className="w-6 aspect-[680/986] object-fill bg-(--background-tertiary) shrink-0"
                                                />
                                            )}
                                            <span className="text-sm font-medium text-(--foreground) group-hover:text-(--primary) transition-colors truncate">
                                                {pickLabel(item.archetype, locale)}
                                            </span>
                                            <span className="text-xs text-(--foreground-subtle) tabular-nums hidden sm:inline shrink-0">
                                                {t('discover.mainCardCount', { count: item.mainCount })}
                                            </span>
                                        </div>

                                        <div className="flex items-center gap-3 shrink-0 text-xs tabular-nums">
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    handleCopyCode(item.deckCode, cKey);
                                                }}
                                                className={`font-mono px-2 py-0.5 rounded transition-colors cursor-pointer ${
                                                    copied
                                                        ? 'text-(--success)'
                                                        : 'text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-tertiary)'
                                                }`}
                                            >
                                                {copied ? '✓' : item.deckCode}
                                            </button>
                                        </div>
                                    </Link>
                                );
                            })}
                        </div>
                    )}
                </section>

                {/* Section 2: Master Duel Meta Top Decks */}
                <section>
                    {/* Top Control Bar: Title + Segmented Category Control + Search */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3.5">
                        <div className="flex flex-wrap items-center gap-3">
                            <h2 className="text-sm font-semibold text-(--foreground)">
                                {t('discover.mdmTitle')}
                            </h2>

                            <div className="inline-flex p-0.5 rounded-lg bg-(--background-secondary)">
                                {(
                                    [
                                        ['all', t('discover.catAll')],
                                        ['tournament', t('discover.catTournament')],
                                        ['rated', t('discover.catRated')],
                                        ['master1', t('discover.catMaster1')],
                                    ] as const
                                ).map(([key, label]) => {
                                    const active = mdmCategory === key;
                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            onClick={() => handleCategoryChange(key)}
                                            className={`px-2.5 py-1 rounded-md text-xs transition-all cursor-pointer ${
                                                active
                                                    ? 'bg-(--card-bg) text-(--foreground) font-medium shadow-2xs'
                                                    : 'text-(--foreground-muted) hover:text-(--foreground)'
                                            }`}
                                        >
                                            {label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="relative w-full sm:w-48">
                            <svg
                                className="w-3.5 h-3.5 text-(--foreground-subtle) absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                            >
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
                            </svg>
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => handleSearchInputChange(e.target.value)}
                                placeholder={t('discover.searchPlaceholder')}
                                className="w-full h-8 pl-8 pr-6 rounded-lg bg-(--background-secondary) text-xs text-(--foreground) placeholder:text-(--foreground-subtle) focus:outline-none focus:ring-1 focus:ring-(--card-border) transition-all"
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => handleSearchInputChange('')}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-(--foreground-subtle) hover:text-(--foreground) cursor-pointer text-xs"
                                >
                                    ×
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Soft Borderless Archetype Pills */}
                    {availableArchetypePills.length > 0 && (
                        <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap pb-1.5 sm:pb-0 mb-3.5 scrollbar-hide">
                            <button
                                type="button"
                                onClick={() => handleArchetypeChange(null)}
                                className={`shrink-0 h-7 px-3 rounded-full text-xs transition-colors cursor-pointer flex items-center gap-1 ${
                                    activeArchetypeId === null
                                        ? 'bg-(--foreground) text-(--background) font-medium'
                                        : 'bg-(--background-secondary) text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-tertiary)'
                                }`}
                            >
                                <span>{t('discover.allArchetypes')}</span>
                                <span className="tabular-nums opacity-65 text-[11px]">
                                    {categoryFilteredDecks.length}
                                </span>
                            </button>

                            {availableArchetypePills.map((arch) => {
                                const active = activeArchetypeId === arch.id;
                                return (
                                    <button
                                        key={arch.id}
                                        type="button"
                                        onClick={() => handleArchetypeChange(active ? null : arch.id)}
                                        className={`shrink-0 h-7 px-3 rounded-full text-xs transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                                            active
                                                ? 'bg-(--foreground) text-(--background) font-medium'
                                                : 'bg-(--background-secondary) text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-tertiary)'
                                        }`}
                                    >
                                        <span>{pickLabel(arch.name, locale)}</span>
                                        <span className="tabular-nums opacity-60 text-[11px]">
                                            {arch.count}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {/* Hairline Deck List */}
                    {loading ? (
                        <div className="divide-y divide-(--card-border) border-t border-b border-(--card-border)">
                            {Array.from({ length: 8 }).map((_, i) => (
                                <div key={i} className="h-14 animate-pulse" />
                            ))}
                        </div>
                    ) : filteredMdmDecks.length === 0 ? (
                        <div className="py-12 text-center border-t border-b border-(--card-border) text-xs text-(--foreground-muted)">
                            <span>{t('discover.emptyResult')}</span>
                            <button
                                type="button"
                                onClick={handleResetFilters}
                                className="ml-3 text-(--primary) hover:underline cursor-pointer"
                            >
                                {t('discover.clearFilter')}
                            </button>
                        </div>
                    ) : (
                        <>
                            <div className="divide-y divide-(--card-border) border-t border-b border-(--card-border)">
                                {visibleMdmDecks.map((deck) => {
                                    const engineText = pickLabel(deck.engine, locale);
                                    const hasNotes = Boolean(deck.notes);
                                    const commentCnt = deck.comments?.length || 0;

                                    const badgeStyle =
                                        deck.category === 'tournament'
                                            ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                                            : deck.category === 'rated'
                                              ? 'bg-(--primary)/10 text-(--primary)'
                                              : 'bg-(--background-secondary) text-(--foreground-muted)';

                                    return (
                                        <Link
                                            key={deck.id}
                                            href={`/deck/?mdm=${encodeURIComponent(deck.id)}`}
                                            onClick={handleBeforeEnterDeck}
                                            onMouseEnter={() => preloadMdmDeckCards(deck, locale)}
                                            className="py-3 flex items-center justify-between gap-3 sm:gap-4 group hover:bg-(--background-secondary)/60 px-2 -mx-2 rounded-lg transition-colors"
                                        >
                                            <div className="flex items-center gap-3 min-w-0">
                                                {deck.coverPassword > 0 && (
                                                    <img
                                                        src={getCardThumbnailUrl(deck.coverPassword, locale, 'mini')}
                                                        alt=""
                                                        loading="lazy"
                                                        onError={(e) => {
                                                            const fb = resolveFallbackCardImageUrl(
                                                                e.currentTarget.src
                                                            );
                                                            if (fb) e.currentTarget.src = fb;
                                                        }}
                                                        style={{ clipPath: 'url(#discover-card-squircle)' }}
                                                        className="w-6 aspect-[680/986] object-fill bg-(--background-tertiary) shrink-0"
                                                    />
                                                )}

                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-sm font-medium text-(--foreground) group-hover:text-(--primary) transition-colors truncate">
                                                            {pickLabel(deck.archetype, locale)}
                                                        </span>
                                                        {engineText && (
                                                            <span className="text-xs text-(--foreground-subtle) truncate hidden sm:inline">
                                                                {engineText}
                                                            </span>
                                                        )}
                                                        {hasNotes && (
                                                            <span className="px-1.5 py-0.5 rounded bg-(--background-secondary) text-[10px] text-(--foreground-muted) shrink-0">
                                                                {t('discover.notesLabel')}
                                                            </span>
                                                        )}
                                                        {commentCnt > 0 && (
                                                            <span className="px-1.5 py-0.5 rounded bg-(--background-secondary) text-[10px] text-(--foreground-muted) tabular-nums shrink-0">
                                                                💬 {commentCnt}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-2.5 text-xs text-(--foreground-subtle) tabular-nums truncate mt-0.5">
                                                        <span>{deck.author}</span>
                                                        <span>
                                                            {t('discover.mainCardCount', {
                                                                count: deck.mainCids.length,
                                                            })}
                                                        </span>
                                                        <span>UR {deck.urPrice}</span>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 text-xs tabular-nums">
                                                <span
                                                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap ${badgeStyle}`}
                                                >
                                                    {pickLabel(deck.badge, locale)}
                                                </span>

                                                <span className="text-(--foreground-subtle) min-w-14 whitespace-nowrap text-right hidden md:inline">
                                                    {formatRelativeTime(deck.createdAt)}
                                                </span>
                                            </div>
                                        </Link>
                                    );
                                })}
                            </div>

                            {filteredMdmDecks.length > visibleCount && (
                                <div className="mt-5 flex justify-center">
                                    <button
                                        type="button"
                                        onClick={handleLoadMore}
                                        className="text-xs text-(--foreground-muted) hover:text-(--foreground) transition-colors cursor-pointer py-1.5 px-4"
                                    >
                                        {t('discover.loadMore', {
                                            count: filteredMdmDecks.length - visibleCount,
                                        })}
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </section>
            </main>

            <SiteFooter currentPage="discover" maxWidth="max-w-3xl" />
        </div>
    );
}

export default function DiscoverPage() {
    return (
        <Suspense fallback={<div className="min-h-screen bg-(--background)" />}>
            <DiscoverContent />
        </Suspense>
    );
}
