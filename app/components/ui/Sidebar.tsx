import React, { useState, useRef, useEffect, useCallback } from 'react';
import { RecognizedCard, CardInfo } from '../../types';
import { ProcessingStage } from '../../hooks/useRecognition';
import HoloCard, { warmHoloCardImages } from './HoloCard';
import { useTranslation } from '@/app/i18n';
import {
    getCardBadges,
    getDeckCounts,
    globalCardInfoCache,
    cidCardInfoCache,
    isExtraDeck,
} from '../../utils/cardApi';
import { getLocalizedCardName, getLocalizedCardText } from '../../i18n/cardName';
import {
    getCardImageUrl,
    getCardThumbnailUrl,
    resolveFallbackCardImageUrl,
} from '../../config';
import CardSearchPanel, { SearchResult } from './CardSearchPanel';
import {
    DeckDiagnosticsResult,
    AnomalySeverity,
    formatCardAnomalyMessage,
} from '../../utils/deckDiagnostics';

interface SidebarProps {
    processingStage: ProcessingStage;
    recognizedCards: RecognizedCard[];
    selectedCardIndex: number;
    selectedCardInfo: CardInfo | null;
    isDetailLoading: boolean;
    selectedCardArtwork: string | null;
    forcePendulumMode: boolean;
    onToggleCardMode: () => void;
    onSelectAltMatch: (matchIndex: number) => void;
    onSelectCard: (index: number) => void;
    onMoveCardBox: (direction: 'up' | 'down' | 'left' | 'right') => void;
    scrollPosition: number;
    onScrollPositionChange: (position: number) => void;
    onGenerateDeckCode: () => void;
    isGeneratingDeckCode: boolean;
    onShare: () => void;
    onExportYdk: () => void;
    isExportingYdk: boolean;
    ydkExported: boolean;
    sourceType?: 'image' | 'ydk';
    onReplaceCard?: (cardIndex: number, searchResult: SearchResult) => void;
    onDeleteCard?: (cardIndex: number) => void;
    onDuplicateCard?: (cardIndex: number) => void;
    onAddCard?: (searchResult: SearchResult) => void;
    diagnostics?: DeckDiagnosticsResult;
    isCardPinned?: boolean;
    onTogglePin?: () => void;
    onPinCard?: () => void;
    isFloatingPreviewMode?: boolean;
    onSidebarMouseEnter?: () => void;
}

// 格式化卡片描述文字，在①②③等效果编号前添加换行
function formatCardDesc(desc: string): string {
    if (!desc) return '';
    // 在①②③④⑤⑥⑦⑧⑨⑩前面添加换行（如果前面不是换行符）
    return desc.replace(/([^\n])(①|②|③|④|⑤|⑥|⑦|⑧|⑨|⑩)(?=：|:)/g, '$1\n$2');
}

export default function Sidebar({
    processingStage,
    recognizedCards,
    selectedCardIndex,
    selectedCardInfo,
    isDetailLoading,
    selectedCardArtwork,
    forcePendulumMode,
    onToggleCardMode,
    onSelectAltMatch,
    onSelectCard,
    onMoveCardBox,
    scrollPosition,
    onScrollPositionChange,
    onGenerateDeckCode,
    isGeneratingDeckCode,
    onShare,
    onExportYdk,
    isExportingYdk,
    ydkExported,
    sourceType = 'image',
    onReplaceCard,
    onDeleteCard,
    onDuplicateCard,
    onAddCard,
    diagnostics,
    isCardPinned = true,
    onTogglePin,
    onPinCard,
    isFloatingPreviewMode = false,
    onSidebarMouseEnter,
}: SidebarProps) {
    const { t, locale } = useTranslation();
    const [isSourcePanelExpanded, setIsSourcePanelExpanded] = useState(false);
    const [showExportMenu, setShowExportMenu] = useState(false);
    const [searchMode, setSearchMode] = useState<'replace' | 'add' | null>(null);
    const [editMenuCardIndex, setEditMenuCardIndex] = useState<number | null>(null);
    const [deleteConfirmCardIndex, setDeleteConfirmCardIndex] = useState<number | null>(null);

    const showEditMenu = selectedCardIndex !== -1 && editMenuCardIndex === selectedCardIndex;
    const deleteConfirmPending = selectedCardIndex !== -1 && deleteConfirmCardIndex === selectedCardIndex;

    // ydkExported 变为 false 时关闭菜单
    useEffect(() => {
        if (!ydkExported && !isExportingYdk) {
            setShowExportMenu(false);
        }
    }, [ydkExported, isExportingYdk]);

    // PC 端后台空闲预热当前卡组所有唯一卡图，使鼠标首次划过任意卡片即可 0ms 同步切换
    useEffect(() => {
        if (processingStage !== 'done' || recognizedCards.length === 0) return;
        const urls: string[] = [];
        for (const card of recognizedCards) {
            const topName = card.matches?.[card.selectedMatchIndex]?.name;
            if (!topName) continue;
            const info = globalCardInfoCache[topName];
            if (info?.password && info.password > 0) {
                urls.push(getCardImageUrl(info.password, locale));
            }
        }
        return warmHoloCardImages(urls);
    }, [processingStage, recognizedCards, diagnostics, locale]);

    // 卡片列表滚动容器 ref
    const cardListScrollRef = useRef<HTMLDivElement>(null);

    // 滚动时实时保存位置
    const handleScroll = () => {
        if (cardListScrollRef.current) {
            onScrollPositionChange(cardListScrollRef.current.scrollTop);
        }
    };

    // 当从详情视图切换回列表视图时，恢复滚动位置
    const prevSelectedCardIndexRef = useRef<number>(selectedCardIndex);
    useEffect(() => {
        // 从详情视图切换回列表视图时，恢复滚动位置
        if (prevSelectedCardIndexRef.current !== -1 && selectedCardIndex === -1) {
            setTimeout(() => {
                if (cardListScrollRef.current) {
                    cardListScrollRef.current.scrollTop = scrollPosition;
                }
            }, 0);
        }
        prevSelectedCardIndexRef.current = selectedCardIndex;
    }, [selectedCardIndex, scrollPosition]);

    const selectedCard = selectedCardIndex !== -1 ? recognizedCards[selectedCardIndex] : null;
    const currentMatch = selectedCard?.matches?.[selectedCard.selectedMatchIndex];

    return (
        <div
            onMouseEnter={onSidebarMouseEnter}
            className="w-[340px] lg:w-[400px] h-full border-l border-[var(--card-border)] bg-[var(--card-bg)] flex flex-col shrink-0 overflow-hidden"
        >
            {/* Search panel */}
            {searchMode && (
                <CardSearchPanel
                    mode={searchMode}
                    onReplace={(r) => {
                        if (selectedCardIndex !== -1) onReplaceCard?.(selectedCardIndex, r);
                        setSearchMode(null);
                    }}
                    onAdd={(r) => {
                        onAddCard?.(r);
                        setSearchMode(null);
                    }}
                    onClose={() => setSearchMode(null)}
                />
            )}

            {/* 处理中状态 - 简化显示 */}
            {(processingStage === 'detecting' || processingStage === 'identifying') && (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                    <div className="w-12 h-12 rounded-full border-2 border-[var(--card-border)] border-t-[var(--primary)] animate-spin mb-4" />
                    <p className="text-[var(--foreground)] font-medium">{t('sidebar.recognizing')}</p>
                </div>
            )}

            {/* 卡片详情（仅在传统侧栏详情模式下替换列表展示；就近悬浮模式下右侧始终常驻卡片列表） */}
            {processingStage === 'done' && !isFloatingPreviewMode && selectedCardIndex !== -1 && selectedCard && !searchMode && (
                <div className="flex flex-col h-full">
                    {/* 头部 */}
                    <div className="px-6 pt-4 pb-5 border-b border-[var(--card-border)] bg-gradient-card">
                        {/* 顶部悬浮/锁定状态栏 + 返回列表入口 */}
                        <div className="flex items-center justify-between gap-2 mb-2.5">
                            <button
                                type="button"
                                onClick={() => onTogglePin?.()}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                                    isCardPinned
                                        ? 'bg-[var(--primary)]/14 text-[var(--primary)] border border-[var(--primary)]/25'
                                        : 'bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] border border-[var(--card-border)]'
                                }`}
                            >
                                {isCardPinned ? (
                                    <svg className="w-3 h-3 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                                        <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" />
                                    </svg>
                                ) : (
                                    <svg className="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5" />
                                    </svg>
                                )}
                                <span>{isCardPinned ? t('sidebar.pinnedStatus') : t('sidebar.hoverPreviewStatus')}</span>
                            </button>

                            <button
                                type="button"
                                onClick={() => onSelectCard(-1)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[var(--foreground-muted)] hover:text-[var(--foreground)] hover:bg-[var(--background-secondary)] transition-colors cursor-pointer shrink-0"
                                title={t('sidebar.backToList')}
                            >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                                </svg>
                                <span>{t('sidebar.backToList')}</span>
                            </button>
                        </div>

                        <div className="flex items-center justify-between gap-3 mb-2">
                            <h2
                                onClick={() => {
                                    if (selectedCardInfo?.password) {
                                        window.open(`https://ygocdb.com/card/${selectedCardInfo.password}`, '_blank');
                                    }
                                }}
                                className="text-xl font-bold text-[var(--foreground)] hover:text-[var(--primary)] hover:underline line-clamp-2 leading-tight flex-1 min-w-0 cursor-pointer transition-colors"
                            >
                                {currentMatch ? getLocalizedCardName(selectedCardInfo, currentMatch.name, locale) : ''}
                            </h2>
                            <div className="flex items-center gap-1.5 shrink-0">
                                {/* Edit menu button */}
                                <div className="relative">
                                    <button
                                        onClick={() => {
                                            if (showEditMenu) {
                                                setEditMenuCardIndex(null);
                                                setDeleteConfirmCardIndex(null);
                                            } else {
                                                onPinCard?.();
                                                setEditMenuCardIndex(selectedCardIndex);
                                            }
                                        }}
                                        className={`p-1.5 rounded-lg transition-colors shrink-0 ${showEditMenu ? 'bg-[var(--primary)] text-white' : 'bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)]'}`}
                                        title={t('sidebar.replaceCard')}
                                    >
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                                        </svg>
                                    </button>
                                    {showEditMenu && (
                                        <>
                                            <div className="fixed inset-0 z-10" onClick={() => { setEditMenuCardIndex(null); setDeleteConfirmCardIndex(null); }} />
                                            <div className="absolute right-0 top-full mt-1 z-20 rounded-lg shadow-lg bg-[var(--card-bg)] border border-[var(--card-border)] min-w-[100px]">
                                                <button
                                                    onClick={() => { onPinCard?.(); setSearchMode('replace'); setEditMenuCardIndex(null); }}
                                                    className="w-full px-3 py-2 text-sm text-left text-[var(--foreground)] hover:bg-[var(--background-secondary)] transition-colors flex items-center gap-2"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                                                    {t('sidebar.replaceCard')}
                                                </button>
                                                <button
                                                    onClick={() => { onPinCard?.(); onDuplicateCard?.(selectedCardIndex); setEditMenuCardIndex(null); }}
                                                    className="w-full px-3 py-2 text-sm text-left text-[var(--foreground)] hover:bg-[var(--background-secondary)] transition-colors flex items-center gap-2"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" /></svg>
                                                    {t('sidebar.duplicateCard')}
                                                </button>
                                                <button
                                                    onClick={() => {
                                                        if (deleteConfirmPending) {
                                                            onDeleteCard?.(selectedCardIndex);
                                                            setEditMenuCardIndex(null);
                                                            setDeleteConfirmCardIndex(null);
                                                        } else {
                                                            setDeleteConfirmCardIndex(selectedCardIndex);
                                                        }
                                                    }}
                                                    className="w-full px-3 py-2 text-sm text-left text-red-500 hover:bg-red-500/10 transition-colors flex items-center gap-2"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                    {deleteConfirmPending ? t('sidebar.confirmDelete') : t('sidebar.deleteCard')}
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
                                {sourceType !== 'ydk' && (
                                    <button
                                        onClick={() => {
                                            const nextExpanded = !isSourcePanelExpanded;
                                            if (nextExpanded) onPinCard?.();
                                            setIsSourcePanelExpanded(nextExpanded);
                                        }}
                                        className={`p-1.5 rounded-lg transition-colors shrink-0 ${isSourcePanelExpanded
                                            ? 'bg-[var(--primary)] text-white'
                                            : 'bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)]'
                                            }`}
                                        title={t('sidebar.sourceImage')}
                                    >
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                        </svg>
                                    </button>
                                )}
                            </div>
                        </div>
                        {selectedCardInfo && (
                            <div className="flex flex-wrap gap-2">
                                {getCardBadges(selectedCardInfo, locale).map((badge, i) => (
                                    <span key={i} className="badge text-xs">{badge}</span>
                                ))}
                            </div>
                        )}
                        {(() => {
                            const cardIssues = diagnostics?.cardAnomalies.get(selectedCardIndex);
                            if (!cardIssues || cardIssues.length === 0) return null;
                            const isHigh = cardIssues.some((x) => x.severity === 'high');
                            return (
                                <div
                                    className={`mt-3 rounded-lg border px-3 py-2 text-xs space-y-1 ${
                                        isHigh
                                            ? 'border-red-500/30 bg-red-500/8 text-red-500'
                                            : 'border-amber-500/30 bg-amber-500/8 text-amber-600 dark:text-amber-400'
                                    }`}
                                >
                                    {cardIssues.map((issue, idx) => (
                                        <div key={idx} className="flex items-start gap-1.5 leading-snug">
                                            <span className="shrink-0">⚠</span>
                                            <span>{formatCardAnomalyMessage(issue, t)}</span>
                                        </div>
                                    ))}
                                </div>
                            );
                        })()}
                    </div>

                    <div className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-6">
                        {/* 识别源面板 - 默认折叠 */}
                        {isSourcePanelExpanded && (
                            <div className="panel p-4 space-y-4 animate-slide-up">
                                <div className="flex items-center gap-3">
                                    {/* 预览图 */}
                                    <div className="w-16 h-16 rounded-lg bg-[var(--background-secondary)] border border-[var(--card-border)] flex items-center justify-center overflow-hidden shrink-0">
                                        {selectedCardArtwork ? (
                                            <img src={selectedCardArtwork} className="w-full h-full object-contain" alt="source crop" draggable={false} />
                                        ) : (
                                            <span className="text-xs text-[var(--foreground-muted)]">{t('sidebar.noSource')}</span>
                                        )}
                                    </div>
                                    {/* 模式切换按钮 */}
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            onClick={() => { if (forcePendulumMode) onToggleCardMode(); }}
                                            className={`px-3 py-1.5 text-xs rounded-lg font-medium transition-all ${!forcePendulumMode
                                                ? 'bg-[var(--primary)] text-white shadow-md'
                                                : 'bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)]'
                                                }`}
                                        >
                                            {t('sidebar.standardCard')}
                                        </button>
                                        <button
                                            onClick={() => { if (!forcePendulumMode) onToggleCardMode(); }}
                                            className={`px-3 py-1.5 text-xs rounded-lg font-medium transition-all ${forcePendulumMode
                                                ? 'bg-[var(--success)] text-white shadow-md'
                                                : 'bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)]'
                                                }`}
                                        >
                                            {t('sidebar.pendulumCard')}
                                        </button>
                                    </div>
                                    {/* 四向微调按钮 */}
                                    <div className="relative w-16 h-16 shrink-0">
                                        <button
                                            onClick={() => onMoveCardBox('up')}
                                            className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-6 rounded-md bg-[var(--background-secondary)] hover:bg-[var(--primary)] hover:text-white text-[var(--foreground-muted)] transition-colors flex items-center justify-center"
                                            title={t('sidebar.moveUp')}
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                                            </svg>
                                        </button>
                                        <button
                                            onClick={() => onMoveCardBox('down')}
                                            className="absolute bottom-0 left-1/2 -translate-x-1/2 w-6 h-6 rounded-md bg-[var(--background-secondary)] hover:bg-[var(--primary)] hover:text-white text-[var(--foreground-muted)] transition-colors flex items-center justify-center"
                                            title={t('sidebar.moveDown')}
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                            </svg>
                                        </button>
                                        <button
                                            onClick={() => onMoveCardBox('left')}
                                            className="absolute left-0 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md bg-[var(--background-secondary)] hover:bg-[var(--primary)] hover:text-white text-[var(--foreground-muted)] transition-colors flex items-center justify-center"
                                            title={t('sidebar.moveLeft')}
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                                            </svg>
                                        </button>
                                        <button
                                            onClick={() => onMoveCardBox('right')}
                                            className="absolute right-0 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md bg-[var(--background-secondary)] hover:bg-[var(--primary)] hover:text-white text-[var(--foreground-muted)] transition-colors flex items-center justify-center"
                                            title={t('sidebar.moveRight')}
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                            </svg>
                                        </button>
                                        {/* 中心点 */}
                                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-[var(--foreground-muted)]/30" />
                                    </div>
                                </div>
                                <p className="text-xs text-[var(--foreground-muted)] leading-relaxed">
                                    {t('sidebar.adjustHint')}
                                </p>
                            </div>
                        )}

                        {/* 官方卡图 */}
                        {selectedCardInfo && (
                            <div className="space-y-4">
                                <div className="w-full rounded-xl overflow-visible">
                                    <HoloCard
                                        src={getCardImageUrl(selectedCardInfo.password, locale)}
                                        alt="Official Art"
                                    />
                                </div>

                                {/* 卡片描述 */}
                                <div className="panel p-4">
                                    <p className="text-sm text-[var(--foreground)] leading-relaxed whitespace-pre-line">
                                        {formatCardDesc(getLocalizedCardText(selectedCardInfo, locale))}
                                    </p>
                                </div>
                            </div>
                        )}

                        {/* 加载状态 */}
                        {isDetailLoading && (
                            <div className="flex items-center justify-center py-8">
                                <div className="w-8 h-8 rounded-full border-2 border-[var(--card-border)] border-t-[var(--primary)] animate-spin" />
                            </div>
                        )}

                        {/* 备选匹配 */}
                        {selectedCard.matches.length > 1 && (
                            <div className="space-y-3">
                                <h3 className="text-xs font-semibold text-[var(--foreground-muted)] uppercase tracking-wider">
                                    {t('sidebar.altMatches')}
                                </h3>
                                {selectedCard.matches.map((m, idx) => (
                                    idx !== selectedCard.selectedMatchIndex && (
                                        <button
                                            key={idx}
                                            onClick={() => onSelectAltMatch(idx)}
                                            className="w-full text-left p-4 rounded-[8px] bg-[var(--background-secondary)] border border-transparent hover:border-[var(--primary)]/30 transition-all duration-200 group card-hover"
                                        >
                                            <div className="flex justify-between items-center">
                                                <span className="text-sm text-[var(--foreground)] group-hover:text-[var(--primary)] truncate flex-1 font-medium">
                                                    {getLocalizedCardName(globalCardInfoCache[m.name], m.name, locale)}
                                                </span>
                                                <span className="text-xs text-[var(--foreground-muted)] ml-3 font-mono tabular-nums bg-[var(--card-bg)] px-2 py-1 rounded">
                                                    {m.distance}
                                                </span>
                                            </div>
                                        </button>
                                    )
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* 卡片列表（就近悬浮预览模式下始终常驻，不随悬浮切卡而闪烁消失） */}
            {processingStage === 'done' && (isFloatingPreviewMode || selectedCardIndex === -1) && !searchMode && (() => {
                type CardGroupItem = {
                    key: string;
                    name: string;
                    baigeId?: number;
                    count: number;
                    indices: number[];
                    cardType: string;
                    isEdited: boolean;
                };

                const mainGroups: CardGroupItem[] = [];
                const extraGroups: CardGroupItem[] = [];
                let mainTotal = 0;
                let extraTotal = 0;

                recognizedCards.forEach((card, index) => {
                    const match = card.matches[card.selectedMatchIndex];
                    if (!match) return;
                    const info = globalCardInfoCache[match.name] || cidCardInfoCache[String(match.id)];
                    const displayName = getLocalizedCardName(info, match.name, locale);
                    const baigeId = info?.password && info.password > 0 ? info.password : undefined;
                    const inExtra = isExtraDeck(info);
                    const bucket = inExtra ? extraGroups : mainGroups;

                    if (inExtra) extraTotal++;
                    else mainTotal++;

                    const existing = bucket.find((g) => g.key === match.name);
                    if (existing) {
                        existing.count++;
                        existing.indices.push(index);
                        if (card.isEdited) existing.isEdited = true;
                        if (!existing.baigeId && baigeId) existing.baigeId = baigeId;
                    } else {
                        bucket.push({
                            key: match.name,
                            name: displayName,
                            baigeId,
                            count: 1,
                            indices: [index],
                            cardType: match.cardType,
                            isEdited: !!card.isEdited,
                        });
                    }
                });

                const deckCounts = getDeckCounts(recognizedCards);

                const renderGroupRows = (groups: CardGroupItem[], sectionKey: string) =>
                    groups.map((group) => {
                        let groupSev: AnomalySeverity | undefined;
                        let targetIdx = group.indices[0];
                        for (const idx of group.indices) {
                            const sev = diagnostics?.cardSeverity.get(idx);
                            if (sev === 'high') {
                                groupSev = 'high';
                                targetIdx = idx;
                                break;
                            }
                            if (sev === 'medium' && !groupSev) {
                                groupSev = 'medium';
                                targetIdx = idx;
                            }
                        }
                        const isActiveInFloating =
                            isFloatingPreviewMode &&
                            selectedCardIndex !== -1 &&
                            group.indices.includes(selectedCardIndex);
                        return (
                            <button
                                key={`${sectionKey}-${group.key}`}
                                type="button"
                                onClick={() => {
                                    if (isFloatingPreviewMode && isCardPinned && isActiveInFloating) {
                                        onSelectCard(-1);
                                    } else {
                                        onSelectCard(targetIdx);
                                    }
                                }}
                                className={`w-full px-2.5 py-1.5 rounded-lg border flex items-center gap-2.5 text-left transition-all duration-150 cursor-pointer group ${
                                    isActiveInFloating
                                        ? 'border-[var(--primary)]/45 bg-[var(--primary)]/[0.09]'
                                        : groupSev === 'high'
                                          ? 'border-red-500/35 bg-red-500/[0.06] hover:bg-red-500/[0.11]'
                                          : groupSev === 'medium'
                                            ? 'border-amber-500/35 bg-amber-500/[0.06] hover:bg-amber-500/[0.11]'
                                            : 'border-transparent bg-[var(--background-secondary)]/65 hover:bg-[var(--background-secondary)] hover:border-[var(--card-border)]'
                                } ${group.isEdited ? 'border-l-2 !border-l-[var(--primary)]' : ''}`}
                            >
                                <div className="w-6 h-[34px] rounded-[3px] overflow-hidden bg-[var(--background-tertiary)] shrink-0">
                                    {group.baigeId ? (
                                        <img
                                            src={getCardThumbnailUrl(group.baigeId, locale, 'mini')}
                                            alt={group.name}
                                            decoding="async"
                                            loading="lazy"
                                            onError={(e) => {
                                                const fb = resolveFallbackCardImageUrl(e.currentTarget.src);
                                                if (fb) e.currentTarget.src = fb;
                                            }}
                                            className="w-full h-full object-cover card-image"
                                        />
                                    ) : null}
                                </div>
                                <span
                                    className={`flex-1 min-w-0 text-sm truncate transition-colors ${
                                        isActiveInFloating
                                            ? 'text-[var(--primary)] font-medium'
                                            : 'text-[var(--foreground)] group-hover:text-[var(--primary)]'
                                    }`}
                                >
                                    {group.name}
                                </span>
                                {groupSev && (
                                    <span
                                        className={`w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${
                                            groupSev === 'high'
                                                ? 'bg-red-500/15 text-red-500'
                                                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                        }`}
                                    >
                                        !
                                    </span>
                                )}
                                {group.cardType === 'pendulum' && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--success)]/15 text-[var(--success)] font-medium shrink-0">
                                        P
                                    </span>
                                )}
                                <span
                                    className={`px-1.5 py-0.5 rounded font-mono tabular-nums text-xs font-semibold shrink-0 ${
                                        group.count > 1
                                            ? 'bg-[var(--primary)]/12 text-[var(--primary)]'
                                            : 'text-[var(--foreground-subtle)]'
                                    }`}
                                >
                                    ×{group.count}
                                </span>
                            </button>
                        );
                    });

                return (
                    <div className="flex flex-col h-full">
                        {/* 头部统计 */}
                        <div className="px-3.5 py-3.5 border-b border-[var(--card-border)] bg-gradient-card">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-9 h-9 rounded-xl bg-[var(--primary)]/12 border border-[var(--primary)]/20 flex items-center justify-center shrink-0">
                                        <span className="text-sm font-bold font-mono tabular-nums text-[var(--primary)]">{recognizedCards.length}</span>
                                    </div>
                                    <div className="min-w-0">
                                        <h2 className="text-sm lg:text-base font-bold text-[var(--foreground)] flex items-center gap-1">
                                            {t('sidebar.recognitionDone')}
                                            <span className="relative group">
                                                <button className="text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-colors cursor-pointer">
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                                                </button>
                                                <div className="hidden group-hover:block absolute left-1/2 -translate-x-1/2 top-full mt-2 w-56 p-2.5 rounded-xl bg-[var(--card-bg)] border border-[var(--card-border)] shadow-xl text-xs font-normal text-[var(--foreground-muted)] z-50 animate-float-in">
                                                    {t('sidebar.editTip')}
                                                    <div className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 bg-[var(--card-bg)] border-l border-t border-[var(--card-border)]" />
                                                </div>
                                            </span>
                                        </h2>
                                        <p className={`text-[11px] lg:text-xs tabular-nums whitespace-nowrap text-[var(--foreground-muted)] min-h-4 transition-opacity duration-200 ${deckCounts ? 'opacity-100' : 'opacity-0'}`}>
                                            {deckCounts ? t('sidebar.deckBreakdown', deckCounts) : '\u00A0'}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    {/* 分享按钮 */}
                                    <button
                                        onClick={onShare}
                                        className="p-1.5 rounded-lg bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] hover:bg-[var(--card-border)] transition-colors"
                                        title={t('sidebar.shareDeck')}
                                    >
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
                                        </svg>
                                    </button>
                                    {/* 生成卡组码按钮 - 分体式 */}
                                    <div className="relative flex">
                                        <button
                                            onClick={onGenerateDeckCode}
                                            disabled={isGeneratingDeckCode}
                                            className={`px-3 py-1.5 text-sm rounded-l-lg font-medium transition-colors flex items-center gap-1.5 ${isGeneratingDeckCode
                                                ? 'bg-(--primary)/70 text-white cursor-not-allowed'
                                                : 'bg-(--primary) text-white hover:bg-(--primary)/90'
                                            }`}
                                            title={t('sidebar.deckCode')}
                                        >
                                            {isGeneratingDeckCode ? (
                                                <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                </svg>
                                            ) : (
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                                </svg>
                                            )}
                                            {t('sidebar.deckCode')}
                                        </button>
                                        <button
                                            onClick={() => setShowExportMenu(!showExportMenu)}
                                            className="px-1.5 rounded-r-lg bg-(--primary) text-white hover:bg-(--primary)/90 border-l border-white/20 transition-colors flex items-center"
                                            title={t('sidebar.moreExport')}
                                        >
                                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                            </svg>
                                        </button>
                                        {(showExportMenu || ydkExported) && (
                                            <>
                                                {!ydkExported && <div className="fixed inset-0 z-10" onClick={() => setShowExportMenu(false)} />}
                                                <div className={`absolute right-0 top-full mt-1 z-20 rounded-lg shadow-lg overflow-hidden ${
                                                    ydkExported
                                                        ? 'bg-[var(--success)]'
                                                        : 'bg-[var(--card-bg)] border border-[var(--card-border)]'
                                                }`}>
                                                    <button
                                                        onClick={() => { onExportYdk(); }}
                                                        disabled={isExportingYdk || ydkExported}
                                                        className={`px-3 py-1.5 text-sm transition-colors whitespace-nowrap flex items-center gap-2 disabled:cursor-default ${
                                                            ydkExported
                                                                ? 'text-white'
                                                                : 'text-[var(--foreground)] hover:bg-[var(--background-secondary)]'
                                                        }`}
                                                    >
                                                        {isExportingYdk ? (
                                                            <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                            </svg>
                                                        ) : ydkExported ? (
                                                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                                            </svg>
                                                        ) : null}
                                                        {ydkExported ? t('common.copied') : t('sidebar.exportYdk')}
                                                    </button>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                </div>
                            </div>
                            {/* 识别数量较少时的提示 */}
                            {recognizedCards.length < 20 && (
                                <div className="mt-3 px-3 py-3 rounded-xl border border-[var(--warning)]/30 bg-[var(--warning)]/5 text-[var(--warning)] animate-fade-in">
                                    <div className="flex gap-2.5 items-center">
                                        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                        </svg>
                                        <span className="text-xs font-medium leading-normal opacity-90">
                                            {t('sidebar.lowCountWarning')}<br />{t('sidebar.lowCountCropHint').split('{icon}')[0]}<svg className="w-3.5 h-3.5 inline-block align-text-bottom" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><line x1="20" y1="4" x2="8.12" y2="15.88" /><line x1="14.47" y1="14.48" x2="20" y2="20" /><line x1="8.12" y1="8.12" x2="12" y2="12" /></svg>{t('sidebar.lowCountCropHint').split('{icon}')[1]}
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* 卡片列表：无嵌套卡片的清爽单层行结构 + 极简文字分割 */}
                        <div ref={cardListScrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto custom-scrollbar p-2.5">
                            {mainGroups.length > 0 && (
                                <div>
                                    {extraGroups.length > 0 && (
                                        <div className="px-2 pt-0.5 pb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--foreground-subtle)]">
                                            <span>{t('deck.mainDeck')}</span>
                                            <span className="font-mono tabular-nums">{mainTotal}</span>
                                        </div>
                                    )}
                                    <div className="space-y-1">
                                        {renderGroupRows(mainGroups, 'main')}
                                    </div>
                                </div>
                            )}
                            {extraGroups.length > 0 && (
                                <div className={mainGroups.length > 0 ? 'mt-3 pt-2.5 border-t border-[var(--card-border)]/70' : ''}>
                                    <div className="px-2 pb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--foreground-subtle)]">
                                        <span>{t('deck.extraDeck')}</span>
                                        <span className="font-mono tabular-nums">{extraTotal}</span>
                                    </div>
                                    <div className="space-y-1">
                                        {renderGroupRows(extraGroups, 'extra')}
                                    </div>
                                </div>
                            )}
                            {/* Add Card button */}
                            <button
                                onClick={() => setSearchMode('add')}
                                className="w-full mt-2 px-3 py-2.5 rounded-lg border border-dashed border-[var(--card-border)] hover:border-[var(--primary)] text-[var(--foreground-muted)] hover:text-[var(--primary)] transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                                </svg>
                                <span className="text-sm font-medium">{t('sidebar.addCard')}</span>
                            </button>
                        </div>
                    </div>
                );
            })()}

            {/* 空闲状态 */}
            {processingStage === 'idle' && (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                    <div className="w-20 h-20 rounded-2xl bg-[var(--background-secondary)] flex items-center justify-center mb-6">
                        <svg className="w-10 h-10 text-[var(--foreground-muted)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                        </svg>
                    </div>
                    <p className="text-[var(--foreground)] font-medium mb-2">{t('sidebar.waitingUpload')}</p>
                    <p className="text-sm text-[var(--foreground-muted)]">{t('sidebar.uploadHint')}</p>
                </div>
            )}
        </div>
    );
}
