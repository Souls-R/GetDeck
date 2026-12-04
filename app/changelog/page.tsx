'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/app/i18n';
import LanguageSwitcher from '@/app/components/ui/LanguageSwitcher';
import MaintenanceTimeline from '@/app/components/ui/MaintenanceTimeline';

export default function ChangelogPage() {
    const { t } = useTranslation();

    // 解除全局画布页面的固定滚动限制（与 /about 页一致）
    useEffect(() => {
        const html = document.documentElement;
        const body = document.body;

        const originalHtmlOverflow = html.style.overflow;
        const originalBodyOverflow = body.style.overflow;
        const originalBodyPosition = body.style.position;
        const originalBodyHeight = body.style.height;
        const originalBodyWidth = body.style.width;
        const originalHtmlOverscrollBehavior = html.style.overscrollBehavior;
        const originalBodyOverscrollBehavior = body.style.overscrollBehavior;

        html.style.overflow = 'auto';
        html.style.overscrollBehavior = 'auto';
        body.style.overflow = 'auto';
        body.style.overscrollBehavior = 'auto';
        body.style.position = 'static';
        body.style.height = 'auto';
        body.style.width = 'auto';

        return () => {
            html.style.overflow = originalHtmlOverflow;
            html.style.overscrollBehavior = originalHtmlOverscrollBehavior;
            body.style.overflow = originalBodyOverflow;
            body.style.overscrollBehavior = originalBodyOverscrollBehavior;
            body.style.position = originalBodyPosition;
            body.style.height = originalBodyHeight;
            body.style.width = originalBodyWidth;
        };
    }, []);

    return (
        <div className="min-h-screen bg-(--background) flex flex-col">
            {/* 顶部导航 */}
            <nav className="sticky top-0 z-50 bg-(--background)/80 backdrop-blur-sm border-b border-(--card-border)">
                <div className="max-w-3xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
                    <Link href="/" className="flex items-center gap-2 hover:opacity-80 transition-opacity">
                        <div className="w-8 h-8 rounded-lg bg-(--primary) flex items-center justify-center">
                            <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                            </svg>
                        </div>
                        <span className="font-semibold text-(--foreground)">GetDeck</span>
                    </Link>
                    <div className="flex items-center gap-4">
                        <LanguageSwitcher />
                        <Link
                            href="/"
                            className="text-sm text-(--foreground-muted) hover:text-(--foreground) transition-colors"
                        >
                            {t('about.backHome')}
                        </Link>
                    </div>
                </div>
            </nav>

            {/* 主内容区 */}
            <main className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
                <header className="mb-10">
                    <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-(--foreground)">
                        {t('changelog.pageTitle')}
                    </h1>
                    <p className="text-sm text-(--foreground-muted) mt-2">
                        {t('changelog.pageSubtitle')}
                    </p>
                </header>

                <MaintenanceTimeline mode="full" />

                <div className="mt-8">
                    <Link
                        href="/#changelog-cards"
                        className="text-xs text-(--foreground-subtle) hover:text-(--foreground-muted) transition-colors"
                    >
                        {t('changelog.cardSyncLink')}
                    </Link>
                </div>
            </main>

            {/* 页脚 */}
            <footer className="py-8 px-4 sm:px-6 border-t border-(--card-border)">
                <div className="max-w-3xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-(--foreground-muted)">
                    <p>{t('upload.footerCopyright')}</p>
                    <div className="flex flex-wrap items-center justify-center gap-6">
                        <Link href="/" className="hover:text-(--foreground) transition-colors">{t('common.home')}</Link>
                        <Link href="/about" className="hover:text-(--foreground) transition-colors">{t('common.about')}</Link>
                        <a href="https://github.com/Souls-R/GetDeck" target="_blank" rel="noopener noreferrer" className="hover:text-(--foreground) transition-colors">GitHub</a>
                        <a href="https://github.com/Souls-R/GetDeck/issues" target="_blank" rel="noopener noreferrer" className="hover:text-(--foreground) transition-colors">{t('common.feedback')}</a>
                        <a href="https://qm.qq.com/q/BMOI04uaNG" target="_blank" rel="noopener noreferrer" className="hover:text-(--foreground) transition-colors">{t('common.joinGroup')}</a>
                    </div>
                </div>
            </footer>
        </div>
    );
}
