'use client';

import React from 'react';
import Link from 'next/link';
import { useTranslation } from '@/app/i18n';
import LanguageSwitcher from '@/app/components/ui/LanguageSwitcher';
import MaintenanceTimeline from '@/app/components/ui/MaintenanceTimeline';
import SiteFooter from '@/app/components/ui/SiteFooter';

export default function ChangelogPage() {
    const { t } = useTranslation();

    return (
        <div className="min-h-screen bg-(--background) flex flex-col">
            {/* 顶部导航 */}
            <nav className="sticky top-0 z-50 bg-(--background)/80 backdrop-blur-md border-b border-(--card-border)">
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
                        <Link
                            href="/"
                            className="inline-flex items-center gap-1 text-sm text-(--foreground-muted) hover:text-(--foreground) transition-colors"
                        >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                            </svg>
                            <span>{t('about.backHome')}</span>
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
                        className="inline-flex items-center gap-1 text-xs text-(--foreground-subtle) hover:text-(--foreground-muted) transition-colors"
                    >
                        <span>{t('changelog.cardSyncLink')}</span>
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M9 5l7 7-7 7" />
                        </svg>
                    </Link>
                </div>
            </main>

            <SiteFooter currentPage="changelog" maxWidth="max-w-3xl" />
        </div>
    );
}
