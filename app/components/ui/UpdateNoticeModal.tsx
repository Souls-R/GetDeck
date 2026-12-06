"use client";

import React from 'react';
import { useTranslation } from '@/app/i18n';
import { safeSetStorage } from '@/app/utils/browserSafe';

export const WELCOME_STORAGE_KEY = 'getdeck-welcome-shown-v3';
export const UPDATE_NOTICE_STORAGE_KEY = 'getdeck-update-notice-version';
export const CURRENT_UPDATE_NOTICE_VERSION = '2026-12-06';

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

    const handleViewChangelog = () => {
        safeSetStorage(UPDATE_NOTICE_STORAGE_KEY, CURRENT_UPDATE_NOTICE_VERSION);
        onClose();
        if (onViewChangelog) {
            onViewChangelog();
            return;
        }
        if (typeof window !== 'undefined') {
            if (window.location.hash === '#changelog-site') {
                window.dispatchEvent(new HashChangeEvent('hashchange'));
            } else {
                window.location.hash = 'changelog-site';
            }
        }
    };

    const highlights = [
        {
            title: t('updateNotice.item1Title'),
            desc: t('updateNotice.item1Desc'),
            icon: (
                <svg className="w-4 h-4 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
            ),
        },
        {
            title: t('updateNotice.item2Title'),
            desc: t('updateNotice.item2Desc'),
            icon: (
                <svg className="w-4 h-4 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
            ),
        },
        {
            title: t('updateNotice.item3Title'),
            desc: t('updateNotice.item3Desc'),
            icon: (
                <svg className="w-4 h-4 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-5.2-5.2m1.7-4.3a6 6 0 11-12 0 6 6 0 0112 0z" />
                </svg>
            ),
        },
        {
            title: t('updateNotice.item4Title'),
            desc: t('updateNotice.item4Desc'),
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
                    {highlights.map((item, idx) => (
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
                    ))}
                </div>

                {/* 底部按钮栏 */}
                <div className="px-5 py-4 border-t border-(--card-border) flex items-center gap-3">
                    <button
                        type="button"
                        onClick={handleViewChangelog}
                        className="px-4 py-2.5 rounded-xl border border-(--card-border) bg-(--background-secondary) hover:bg-(--background-tertiary) text-xs sm:text-sm font-medium text-(--foreground-muted) hover:text-(--foreground) transition-colors cursor-pointer whitespace-nowrap"
                    >
                        {t('updateNotice.viewChangelog')}
                    </button>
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
