import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import MaintenanceTimeline from './MaintenanceTimeline';
import { MAINTENANCE_ENTRIES } from '@/app/data/maintenanceChangelog';
import { useTranslation, Locale } from '@/app/i18n';
import { fetchCardInfoBatch, globalCardInfoCache } from '../../utils/cardApi';
import { getLocalizedCardName } from '@/app/i18n/cardName';
import { getCardImageUrl } from '@/app/config';

const HoloCard = dynamic(() => import('./HoloCard'), { ssr: false });

export interface ChangelogCardInfo {
    id: number;
    name: string;
}

export interface ChangelogUpdateEntry {
    version: string;
    sync_date: string;
    added_cards: ChangelogCardInfo[];
    updated_cards: ChangelogCardInfo[];
    total_cards: number;
    added_count: number;
    updated_count: number;
}

interface ChangelogData {
    updates: ChangelogUpdateEntry[];
}

// 卡片名称链接组件
function CardNameLink({ card, locale }: { card: ChangelogCardInfo; locale: Locale }) {
    const info = globalCardInfoCache[card.name];
    const baigeId = info?.password;
    const displayName = getLocalizedCardName(info, card.name, locale);

    if (!baigeId) {
        return <span>{displayName}</span>;
    }

    return (
        <a
            href={`https://ygocdb.com/card/${baigeId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-(--foreground) hover:text-(--primary) hover:underline transition-colors"
        >
            {displayName}
        </a>
    );
}

// 卡片组件（使用 HoloCard）
function ChangelogCard({ card, locale }: { card: ChangelogCardInfo; locale: Locale }) {
    const info = globalCardInfoCache[card.name];
    const baigeId = info?.password;
    const displayName = getLocalizedCardName(info, card.name, locale);

    if (!baigeId) {
        return (
            <div className="aspect-[59/86] rounded-lg bg-(--background-tertiary) flex items-center justify-center">
                <span className="text-[10px] text-(--foreground-muted) text-center px-1">{displayName}</span>
            </div>
        );
    }

    return (
        <a
            href={`https://ygocdb.com/card/${baigeId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="block overflow-visible p-1"
        >
            <HoloCard
                src={getCardImageUrl(baigeId, locale)}
                alt={displayName}
                className="!p-0"
            />
        </a>
    );
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toUtc8Parts(dateStr: string) {
    const ts = Date.parse(dateStr);
    const shifted = new Date((Number.isNaN(ts) ? 0 : ts) + 8 * 3600_000);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: String(shifted.getUTCHours()).padStart(2, '0'),
        minute: String(shifted.getUTCMinutes()).padStart(2, '0'),
    };
}

interface ChangelogProps {
    initialUpdates?: ChangelogUpdateEntry[];
}

export default function Changelog({ initialUpdates }: ChangelogProps) {
    const { t, locale, localeReady } = useTranslation();
    const [activeTab, setActiveTab] = useState<'cards' | 'site'>('cards');
    const [recentUpdates, setRecentUpdates] = useState<ChangelogUpdateEntry[]>(() => initialUpdates?.slice(0, 5) ?? []);
    const [loading, setLoading] = useState(() => !initialUpdates);
    const [expandedIndices, setExpandedIndices] = useState<Set<number>>(new Set());
    const [showAllCards, setShowAllCards] = useState<Set<number>>(new Set());
    const [, setCardsFetched] = useState(0);

    const toggleExpanded = (index: number) => {
        setExpandedIndices(prev => {
            const next = new Set(prev);
            if (next.has(index)) {
                next.delete(index);
            } else {
                next.add(index);
            }
            return next;
        });
    };

    useEffect(() => {
        if (initialUpdates) return;
        fetch('/changelog.json')
            .then(res => res.json())
            .then((data: ChangelogData) => {
                setRecentUpdates(data.updates.slice(0, 5));
                setLoading(false);
            })
            .catch(() => {
                setLoading(false);
            });
    }, [initialUpdates]);

    // 展开时批量获取卡片信息
    useEffect(() => {
        if (!localeReady || activeTab !== 'cards' || expandedIndices.size === 0 || recentUpdates.length === 0) return;
        const entries: { id: number; name: string }[] = [];
        expandedIndices.forEach(idx => {
            const update = recentUpdates[idx];
            if (!update) return;
            for (const c of update.added_cards) entries.push({ id: c.id, name: c.name });
            for (const c of update.updated_cards) entries.push({ id: c.id, name: c.name });
        });
        if (entries.length === 0) return;
        fetchCardInfoBatch(entries, locale).then(() => setCardsFetched(n => n + 1));
    }, [activeTab, expandedIndices, recentUpdates, locale, localeReady]);

    // 根据 URL hash 切换标签并滚动到锚点
    useEffect(() => {
        const applyHash = () => {
            const hash = window.location.hash;
            if (hash === '#changelog-site') {
                setActiveTab('site');
                setTimeout(() => {
                    document.getElementById('changelog')?.scrollIntoView({ behavior: 'smooth' });
                }, 100);
            } else if (hash === '#changelog' || hash === '#changelog-cards') {
                setActiveTab('cards');
                setExpandedIndices(prev => new Set(prev).add(0));
                setTimeout(() => {
                    document.getElementById('changelog')?.scrollIntoView({ behavior: 'smooth' });
                }, 100);
            }
        };

        applyHash();
        window.addEventListener('hashchange', applyHash);
        return () => window.removeEventListener('hashchange', applyHash);
    }, []);

    const latestSiteDate = MAINTENANCE_ENTRIES[0]?.date.slice(5);

    const formatDate = (dateStr: string) => {
        const { month, day } = toUtc8Parts(dateStr);
        if (locale === 'en') {
            return `${EN_MONTHS[month - 1]} ${day}`;
        }
        return `${month}月${day}日`;
    };

    const formatDateTime = (dateStr: string) => {
        const { year, month, day, hour, minute } = toUtc8Parts(dateStr);
        if (locale === 'en') {
            return `${EN_MONTHS[month - 1]} ${day}, ${year}, ${hour}:${minute}`;
        }
        return `${year}/${month}/${day} ${hour}:${minute}`;
    };

    return (
        <div>
            {/* 锚点，向上偏移以补偿导航栏高度 */}
            <div id="changelog" className="relative -top-20" />
            <div id="changelog-cards" className="relative -top-20" />
            <div id="changelog-site" className="relative -top-20" />

            {/* 统一头部 + 双标签切换 */}
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
                <div>
                    <div className="flex items-center gap-2">
                        <svg className="w-5 h-5 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                        <h3 className="text-lg font-semibold text-(--foreground)">
                            {activeTab === 'site' ? t('changelog.sectionTitle') : t('changelog.cardDataUpdate')}
                        </h3>
                    </div>
                    <p className="text-xs text-(--foreground-muted) mt-1 ml-7">
                        {activeTab === 'site' ? t('changelog.pageSubtitle') : t('changelog.cardImageNote')}
                    </p>
                </div>

                {/* 分段切换器 */}
                <div className="inline-flex p-1 rounded-xl bg-(--background-secondary) border border-(--card-border) self-start sm:self-auto shrink-0">
                    <button
                        type="button"
                        onClick={() => setActiveTab('cards')}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                            activeTab === 'cards'
                                ? 'bg-(--card-bg) text-(--foreground) shadow-xs'
                                : 'text-(--foreground-muted) hover:text-(--foreground)'
                        }`}
                    >
                        <span>{t('changelog.cardDataTab')}</span>
                        {recentUpdates[0] && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded-full bg-(--background-tertiary) text-(--foreground-muted)">
                                {recentUpdates[0].total_cards.toLocaleString('en-US')}
                            </span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('site')}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                            activeTab === 'site'
                                ? 'bg-(--card-bg) text-(--foreground) shadow-xs'
                                : 'text-(--foreground-muted) hover:text-(--foreground)'
                        }`}
                    >
                        <span>{t('changelog.siteUpdatesTab')}</span>
                        {latestSiteDate && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded-full bg-(--primary)/10 text-(--primary)">
                                {latestSiteDate}
                            </span>
                        )}
                    </button>
                </div>
            </div>

            {activeTab === 'site' ? (
                <MaintenanceTimeline mode="compact" />
            ) : loading ? (
                <div className="animate-pulse space-y-3">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-20 bg-(--background-tertiary) rounded-lg"></div>
                    ))}
                </div>
            ) : recentUpdates.length === 0 ? null : (
                <>
                    <div className="space-y-3">
                        {recentUpdates.map((update, index) => (
                            <div
                                key={update.version}
                                className="rounded-xl border border-(--card-border) overflow-hidden transition-all hover:border-(--foreground-muted)"
                            >
                                {/* 更新头部 */}
                                <button
                                    onClick={() => toggleExpanded(index)}
                                    className="w-full px-4 py-3 flex items-center justify-between bg-(--card-bg) hover:bg-(--background-secondary) transition-colors"
                                >
                                    <div className="flex items-center gap-3 flex-wrap">
                                        <span className="px-2 py-0.5 text-xs font-mono rounded bg-(--primary)/10 text-(--primary)" title="Master Duel CDN 版本号">
                                            {t('changelog.version', { version: update.version })}
                                        </span>
                                        <span className="text-xs text-(--foreground-muted) pl-2" title={formatDateTime(update.sync_date)}>
                                            {t('changelog.autoUpdate', { date: formatDate(update.sync_date) })}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        {update.added_count > 0 && (
                                            <span className="text-xs text-(--success) whitespace-nowrap">
                                                {t('changelog.newCards', { count: update.added_count })}
                                            </span>
                                        )}
                                        {update.updated_count > 0 && (
                                            <span className="text-xs text-(--warning) whitespace-nowrap">
                                                {t('changelog.updatedCards', { count: update.updated_count })}
                                            </span>
                                        )}
                                        <svg
                                            className={`w-4 h-4 text-(--foreground-muted) transition-transform ${expandedIndices.has(index) ? 'rotate-180' : ''}`}
                                            fill="none"
                                            stroke="currentColor"
                                            viewBox="0 0 24 24"
                                        >
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                        </svg>
                                    </div>
                                </button>

                                {/* 展开的卡片列表 */}
                                {expandedIndices.has(index) && (
                                    <div className="px-4 py-4 border-t border-(--card-border) bg-(--background-secondary)">
                                        {/* 新增卡片文字说明 */}
                                        {update.added_cards.length > 0 && (
                                            <p className="text-sm text-(--foreground-muted) mb-3">
                                                <span className="text-(--success)">{t('changelog.addedCards', { count: update.added_count })}</span>
                                                ：{update.added_cards.map((c, i) => (
                                                    <span key={c.id}>
                                                        <CardNameLink card={c} locale={locale} />
                                                        {i < update.added_cards.length - 1 && '、'}
                                                    </span>
                                                ))}
                                            </p>
                                        )}
                                        {/* 更新卡片文字说明 */}
                                        {update.updated_cards.length > 0 && (
                                            <p className="text-sm text-(--foreground-muted) mb-3">
                                                <span className="text-(--warning)">{t('changelog.updatedCardsDetail', { count: update.updated_count })}</span>
                                                ：{update.updated_cards.map((c, i) => (
                                                    <span key={c.id}>
                                                        <CardNameLink card={c} locale={locale} />
                                                        {i < update.updated_cards.length - 1 && '、'}
                                                    </span>
                                                ))}
                                            </p>
                                        )}
                                        {/* 卡图展示 */}
                                        {update.added_cards.length > 0 && (
                                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 overflow-visible mt-4">
                                                {(showAllCards.has(index) ? update.added_cards : update.added_cards.slice(0, 10)).map(card => (
                                                    <ChangelogCard key={card.id} card={card} locale={locale} />
                                                ))}
                                                {update.added_cards.length > 10 && !showAllCards.has(index) && (
                                                    <button
                                                        onClick={() => setShowAllCards(prev => new Set(prev).add(index))}
                                                        className="aspect-[59/86] rounded-lg bg-(--background-tertiary) border border-(--card-border) flex items-center justify-center hover:bg-(--background-secondary) hover:border-(--primary)/50 transition-colors cursor-pointer"
                                                    >
                                                        <span className="text-xs text-(--foreground-muted)">
                                                            {t('changelog.moreCards', { count: update.added_cards.length - 10 })}
                                                        </span>
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>

                    {/* 数据库统计 */}
                    {recentUpdates[0] && (
                        <div className="mt-4 text-center">
                            <span className="text-xs text-(--foreground-subtle)">
                                {t('changelog.totalCards', { count: recentUpdates[0].total_cards.toLocaleString('en-US') })}
                            </span>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
