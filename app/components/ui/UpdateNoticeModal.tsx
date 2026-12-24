"use client";

import React from 'react';
import Link from 'next/link';
import { useTranslation } from '@/app/i18n';
import { safeSetStorage } from '@/app/utils/browserSafe';
import { preloadDiscoverPayload } from '@/app/utils/discoverStore';

export const WELCOME_STORAGE_KEY = 'getdeck-welcome-shown-v3';
export const UPDATE_NOTICE_STORAGE_KEY = 'getdeck-update-notice-version';
export const CURRENT_UPDATE_NOTICE_VERSION = '2026-12-25';

interface UpdateNoticeModalProps {
    isOpen: boolean;
    onClose: () => void;
    onViewChangelog?: () => void;
}

export default function UpdateNoticeModal({
    isOpen,
    onClose,
    onViewChangelog,
}: UpdateNoticeModalProps) {
    const { t } = useTranslation();

    if (!isOpen) return null;

    const markSeenAndClose = () => {
        safeSetStorage(UPDATE_NOTICE_STORAGE_KEY, CURRENT_UPDATE_NOTICE_VERSION);
        onClose();
    };

    const highlights = [
        {
            title: t('updateNotice.item1Title'),
            desc: t('updateNotice.item1Desc'),
            href: '/discover/',
            icon: (
                <svg className="w-4 h-4 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="9" strokeWidth={1.85} />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.85} d="M15.8 8.2l-2.1 5.5-5.5 2.1 2.1-5.5 5.5-2.1z" />
                </svg>
            ),
        },
        {
            title: t('updateNotice.item2Title'),
            desc: t('updateNotice.item2Desc'),
            icon: (
                <svg className="w-4 h-4 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
                </svg>
            ),
        },
    ];

    return (
        <div className="fixed inset-0 z-[95] flex items-center justify-center p-4">
            {/* 背景遮罩 */}
            <div
                onClick={markSeenAndClose}
                className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in"
            />

            {/* 弹窗主体 */}
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="update-notice-title"
                className="relative w-full max-w-md bg-(--card-bg) rounded-2xl shadow-2xl border border-(--card-border) overflow-hidden animate-scale-in"
            >
                {/* 头部 */}
                <div className="px-5 pt-5 pb-4 border-b border-(--card-border) flex items-start justify-between gap-3">
                    <div>
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-(--primary)/10 text-(--primary) text-[11px] font-medium mb-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-(--primary)" />
                            <span>{t('updateNotice.badge')}</span>
                        </div>
                        <h2 id="update-notice-title" className="text-lg font-bold text-(--foreground)">
                            {t('updateNotice.title')}
                        </h2>
                        <p className="text-xs text-(--foreground-muted) mt-0.5">
                            {t('updateNotice.subtitle')}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={markSeenAndClose}
                        aria-label={t('common.close')}
                        className="p-1.5 -mr-1 -mt-0.5 rounded-lg text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-secondary) transition-colors cursor-pointer"
                    >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                {/* 更新要点列表 */}
                <div className="px-5 py-4 space-y-3.5 max-h-[58vh] overflow-y-auto">
                    {highlights.map((item, idx) =>
                        item.href ? (
                            <Link
                                key={idx}
                                href={item.href}
                                onMouseEnter={preloadDiscoverPayload}
                                onClick={markSeenAndClose}
                                className="flex items-start gap-3 -mx-2 px-2 py-1.5 rounded-xl hover:bg-(--background-secondary) transition-colors group"
                            >
                                <div className="w-8 h-8 rounded-xl bg-(--primary)/10 flex items-center justify-center shrink-0 mt-0.5">
                                    {item.icon}
                                </div>
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1">
                                        <p className="text-sm font-semibold text-(--foreground) group-hover:text-(--primary) transition-colors leading-snug">
                                            {item.title}
                                        </p>
                                        <svg className="w-3.5 h-3.5 text-(--foreground-subtle) group-hover:text-(--primary) transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                        </svg>
                                    </div>
                                    <p className="text-xs text-(--foreground-muted) mt-0.5 leading-relaxed">
                                        {item.desc}
                                    </p>
                                </div>
                            </Link>
                        ) : (
                            <div key={idx} className="flex items-start gap-3">
                                <div className="w-8 h-8 rounded-xl bg-(--primary)/10 flex items-center justify-center shrink-0 mt-0.5">
                                    {item.icon}
                                </div>
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-semibold text-(--foreground) leading-snug">
                                        {item.title}
                                    </p>
                                    <p className="text-xs text-(--foreground-muted) mt-0.5 leading-relaxed">
                                        {item.desc}
                                    </p>
                                </div>
                            </div>
                        )
                    )}
                </div>

                {/* 底部按钮栏 */}
                <div className="px-5 py-4 border-t border-(--card-border) flex items-center gap-3">
                    {onViewChangelog ? (
                        <button
                            type="button"
                            onClick={() => {
                                markSeenAndClose();
                                onViewChangelog();
                            }}
                            className="px-4 py-2.5 rounded-xl border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs sm:text-sm font-medium text-(--foreground-muted) hover:text-(--foreground) transition-colors cursor-pointer whitespace-nowrap"
                        >
                            {t('updateNotice.viewChangelog')}
                        </button>
                    ) : (
                        <Link
                            href="/changelog"
                            onClick={markSeenAndClose}
                            className="px-4 py-2.5 rounded-xl border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs sm:text-sm font-medium text-(--foreground-muted) hover:text-(--foreground) transition-colors cursor-pointer whitespace-nowrap"
                        >
                            {t('updateNotice.viewChangelog')}
                        </Link>
                    )}
                    <button
                        type="button"
                        onClick={markSeenAndClose}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-(--primary) hover:bg-(--primary-hover) text-white text-sm font-medium transition-colors cursor-pointer"
                    >
                        {t('updateNotice.confirm')}
                    </button>
                </div>
            </div>
        </div>
    );
}
