import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/app/i18n';

interface ChangelogUpdate {
    version: string;
    sync_date: string;
    added_count: number;
    updated_count: number;
}

interface FloatingToolbarProps {
    onCropClick: () => void;
    onUploadClick: () => void;
    onCardListClick?: () => void;
    onHistoryClick?: () => void;
    onQuickStart?: () => void;
    showCardListButton?: boolean;
    cardCount?: number;
    disabled?: boolean;
    hideCropButton?: boolean;
}

export default function FloatingToolbar({
    onCropClick,
    onUploadClick,
    onCardListClick,
    onHistoryClick,
    onQuickStart,
    showCardListButton = false,
    cardCount = 0,
    disabled = false,
    hideCropButton = false
}: FloatingToolbarProps) {
    const { t } = useTranslation();
    const [showAboutTip, setShowAboutTip] = useState(false);
    const [isPinned, setIsPinned] = useState(false);
    const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && (window.innerWidth < 768 || 'ontouchstart' in window));
    const [isLargeScreen, setIsLargeScreen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024);
    const [latestUpdate, setLatestUpdate] = useState<ChangelogUpdate | null>(null);
    const tooltipRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        const checkMobile = () => {
            setIsMobile(window.innerWidth < 768 || 'ontouchstart' in window);
            setIsLargeScreen(window.innerWidth >= 1024);
        };
        window.addEventListener('resize', checkMobile);
        return () => window.removeEventListener('resize', checkMobile);
    }, []);

    // 加载最新更新日志
    useEffect(() => {
        fetch('/changelog.json')
            .then(res => res.json())
            .then(data => {
                if (data.updates && data.updates.length > 0) {
                    setLatestUpdate(data.updates[0]);
                }
            })
            .catch(() => {});
    }, []);

    // 点击外部关闭固定的悬浮窗
    useEffect(() => {
        if (!isPinned) return;

        const handleClickOutside = (e: MouseEvent) => {
            if (
                tooltipRef.current &&
                !tooltipRef.current.contains(e.target as Node) &&
                buttonRef.current &&
                !buttonRef.current.contains(e.target as Node)
            ) {
                setIsPinned(false);
                setShowAboutTip(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [isPinned]);

    const handleAboutClick = () => {
        if (isPinned) {
            setIsPinned(false);
            setShowAboutTip(false);
        } else {
            setIsPinned(true);
            setShowAboutTip(true);
        }
    };

    const handleMouseEnter = () => {
        if (!isPinned) {
            setShowAboutTip(true);
        }
    };

    const handleMouseLeave = () => {
        if (!isPinned) {
            setShowAboutTip(false);
        }
    };

    return (
        <div className="fixed bottom-[max(1.5rem,calc(env(safe-area-inset-bottom,0px)+0.75rem))] left-0 right-0 flex justify-center md:pr-[340px] lg:pr-[400px] z-50 animate-slide-up-toolbar-v2 pointer-events-none transition-all duration-300 ease-out">
            {/* Toolbar */}
            <div className="flex items-center gap-1 px-2 py-2 rounded-2xl bg-[var(--card-bg)] border border-[var(--card-border)] shadow-xl pointer-events-auto">
                {/* Crop */}
                {!hideCropButton && (
                    <>
                        <button
                            onClick={onCropClick}
                            disabled={disabled}
                            className="p-3 rounded-xl hover:bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-all disabled:opacity-40 disabled:pointer-events-none"
                            title={t('toolbar.cropImage')}
                        >
                            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="6" cy="6" r="3" />
                                <circle cx="6" cy="18" r="3" />
                                <line x1="20" y1="4" x2="8.12" y2="15.88" />
                                <line x1="14.47" y1="14.48" x2="20" y2="20" />
                                <line x1="8.12" y1="8.12" x2="12" y2="12" />
                            </svg>
                        </button>

                        {/* Divider */}
                        <div className="w-px h-6 bg-[var(--card-border)]" />
                    </>
                )}

                {/* Upload */}
                <button
                    onClick={onUploadClick}
                    disabled={disabled}
                    className="p-3 rounded-xl hover:bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-all disabled:opacity-40 disabled:pointer-events-none"
                    title={t('toolbar.uploadNew')}
                >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                    </svg>
                </button>

                {/* History */}
                {onHistoryClick && (
                    <>
                        <div className="w-px h-6 bg-[var(--card-border)]" />
                        <button
                            onClick={onHistoryClick}
                            disabled={disabled}
                            className="p-3 rounded-xl hover:bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-all disabled:opacity-40 disabled:pointer-events-none"
                            title={t('toolbar.historyRecord')}
                        >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                        </button>
                    </>
                )}

                {/* Card List Button - 移动端和PC端都显示 */}
                {(showCardListButton || cardCount > 0) && (
                    <>
                        <div className="w-px h-6 bg-[var(--card-border)]" />
                        <button
                            onClick={onCardListClick}
                            disabled={disabled}
                            className="p-3 rounded-xl hover:bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-all disabled:opacity-40 disabled:pointer-events-none relative"
                            title={t('toolbar.deckList')}
                        >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                            </svg>
                            {cardCount > 0 && (
                                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] rounded-full bg-[var(--primary)] text-white text-[10px] font-bold flex items-center justify-center px-1">
                                    {cardCount > 99 ? '99+' : cardCount}
                                </span>
                            )}
                        </button>
                    </>
                )}

                {/* Divider */}
                <div className="w-px h-6 bg-[var(--card-border)]" />

                {/* About */}
                <div className="relative">
                    <button
                        ref={buttonRef}
                        onClick={handleAboutClick}
                        onMouseEnter={handleMouseEnter}
                        onMouseLeave={handleMouseLeave}
                        className={`p-3 rounded-xl hover:bg-[var(--background-secondary)] text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-all ${isPinned ? 'bg-[var(--background-secondary)] text-[var(--foreground)]' : ''}`}
                        title={t('common.about')}
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    </button>
                    {/* About Tooltip */}
                    {showAboutTip && (
                        <div
                            ref={tooltipRef}
                            className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 w-72 sm:w-80 p-3 rounded-xl bg-[var(--card-bg)] border border-[var(--card-border)] shadow-xl animate-float-in pointer-events-auto max-sm:fixed max-sm:bottom-20 max-sm:left-1/2 max-sm:-translate-x-1/2 max-sm:w-[calc(100vw-2rem)]"
                        >
                    <div className="text-xs text-[var(--foreground)] space-y-2">
                        <p className="font-medium text-[var(--foreground)]">{t('toolbar.usageTips')}</p>
                        {isMobile ? (
                            <ul className="text-[var(--foreground-muted)] space-y-1.5">
                                <li>• {t('toolbar.tipMobileUpload')}</li>
                                <li>• {t('toolbar.tipMobileSwipe')}</li>
                                <li>• {t('toolbar.tipMobileSource').split('{icon}')[0]}<svg className="w-3.5 h-3.5 inline align-text-bottom mx-0.5 text-[var(--foreground)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>{t('toolbar.tipMobileSource').split('{icon}')[1]}</li>
                                <li>• {t('toolbar.tipMobileDeckList')}</li>
                                {latestUpdate && (
                                    <li>
                                        • <a
                                            href="/#changelog-cards"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                e.preventDefault();
                                                // 强制刷新页面并跳转到卡片数据更新锚点
                                                window.location.href = window.location.origin + '/?_t=' + Date.now() + '#changelog-cards';
                                            }}
                                            className="text-[var(--primary)] hover:underline cursor-pointer"
                                        >
                                            {latestUpdate.updated_count > 0 ? t('toolbar.cardDataUpdateWithUpdated', { added: latestUpdate.added_count, updated: latestUpdate.updated_count }) : t('toolbar.cardDataUpdate', { added: latestUpdate.added_count })}
                                        </a>
                                    </li>
                                )}
                            </ul>
                        ) : (
                            <ul className="text-[var(--foreground-muted)] space-y-1.5">
                                <li>• <kbd className="px-1 py-0.5 rounded bg-[var(--background-secondary)] text-[10px]">Ctrl+V</kbd> {t('toolbar.tipPCPaste').split('{shortcut}')[1]}</li>
                                <li>• {t('toolbar.tipPCArrowKeys').split('{keys}')[0]}<kbd className="px-1 py-0.5 rounded bg-[var(--background-secondary)] text-[10px]">↑</kbd><kbd className="px-1 py-0.5 rounded bg-[var(--background-secondary)] text-[10px]">↓</kbd><kbd className="px-1 py-0.5 rounded bg-[var(--background-secondary)] text-[10px]">←</kbd><kbd className="px-1 py-0.5 rounded bg-[var(--background-secondary)] text-[10px]">→</kbd> {t('toolbar.tipPCArrowKeys').split('{keys}')[1]}</li>
                                <li>• {t('toolbar.tipPCSource').split('{icon}')[0]}<svg className="w-3.5 h-3.5 inline align-text-bottom mx-0.5 text-[var(--foreground)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" /></svg>{t('toolbar.tipPCSource').split('{icon}')[1]}</li>
                                <li>• {t('toolbar.tipPCDeckList')}</li>
                                {latestUpdate && (
                                    <li>
                                        • <a
                                            href="/#changelog-cards"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                e.preventDefault();
                                                // 强制刷新页面并跳转到卡片数据更新锚点
                                                window.location.href = window.location.origin + '/?_t=' + Date.now() + '#changelog-cards';
                                            }}
                                            className="text-[var(--primary)] hover:underline cursor-pointer"
                                        >
                                            {latestUpdate.updated_count > 0 ? t('toolbar.cardDataUpdateWithUpdated', { added: latestUpdate.added_count, updated: latestUpdate.updated_count }) : t('toolbar.cardDataUpdate', { added: latestUpdate.added_count })}
                                        </a>
                                    </li>
                                )}
                            </ul>
                        )}
                        <div className="pt-2 mt-2 border-t border-[var(--card-border)] flex items-center justify-between">
                            <span className="text-[10px] text-[var(--foreground-muted)]">
                                {t('toolbar.getdeckDesc')}
                            </span>
                            <div className="flex items-center gap-3">
                                <Link
                                    href="/changelog"
                                    onClick={(e) => { e.stopPropagation(); setShowAboutTip(false); setIsPinned(false); }}
                                    className="text-[10px] text-[var(--foreground-muted)] hover:text-[var(--primary)] transition-colors"
                                >
                                    {t('header.changelog')}
                                </Link>
                                <button
                                    onClick={(e) => { e.stopPropagation(); onQuickStart?.(); setShowAboutTip(false); setIsPinned(false); }}
                                    className="text-[10px] text-[var(--foreground-muted)] hover:text-[var(--primary)] transition-colors"
                                >
                                    {t('header.quickStart')}
                                </button>
                                <a
                                    href="https://github.com/Souls-R/getdeck"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="text-[var(--foreground-muted)] hover:text-[var(--foreground)] transition-colors"
                                    title="GitHub"
                                >
                                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                                        <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
                                    </svg>
                                </a>
                            </div>
                        </div>
                    </div>
                    {/* Arrow */}
                    <div className="max-sm:hidden absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 bg-[var(--card-bg)] border-r border-b border-[var(--card-border)]" />
                </div>
            )}
                </div>
            </div>
        </div>
    );
}
