"use client";

import React from 'react';
import Link from 'next/link';
import { useTranslation } from '@/app/i18n';
import { preloadDiscoverPayload } from '@/app/utils/discoverStore';

interface SiteFooterProps {
    currentPage?: 'home' | 'about' | 'changelog' | 'discover';
    maxWidth?: 'max-w-5xl' | 'max-w-4xl' | 'max-w-3xl';
}

export default function SiteFooter({
    currentPage = 'home',
    maxWidth = 'max-w-5xl',
}: SiteFooterProps) {
    const { t } = useTranslation();

    return (
        <footer className="py-8 px-4 sm:px-6 border-t border-(--card-border)">
            <div className={`${maxWidth} mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-(--foreground-muted)`}>
                <p className="tabular-nums">{t('upload.footerCopyright')}</p>
                <div className="flex flex-wrap items-center justify-center gap-6">
                    {currentPage !== 'home' && (
                        <Link href="/" className="hover:text-(--foreground) transition-colors">
                            {t('common.home')}
                        </Link>
                    )}
                    {currentPage !== 'discover' && (
                        <Link
                            href="/discover"
                            onMouseEnter={preloadDiscoverPayload}
                            onFocus={preloadDiscoverPayload}
                            className="hover:text-(--foreground) transition-colors"
                        >
                            {t('header.discover')}
                        </Link>
                    )}
                    {currentPage !== 'about' && (
                        <Link href="/about" className="hover:text-(--foreground) transition-colors">
                            {t('common.about')}
                        </Link>
                    )}
                    {currentPage !== 'changelog' && (
                        <Link href="/changelog" className="hover:text-(--foreground) transition-colors">
                            {t('header.changelog')}
                        </Link>
                    )}
                    <a
                        href="https://github.com/Souls-R/GetDeck"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-(--foreground) transition-colors"
                    >
                        GitHub
                    </a>
                    <a
                        href="https://github.com/Souls-R/GetDeck/issues"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-(--foreground) transition-colors"
                    >
                        {t('common.feedback')}
                    </a>
                    <a
                        href="https://github.com/Souls-R/GetDeck/wiki/GetDeck-API-%E6%96%87%E6%A1%A3"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-(--foreground) transition-colors"
                    >
                        API
                    </a>
                    <a
                        href="https://qm.qq.com/q/BMOI04uaNG"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-(--foreground) transition-colors"
                    >
                        {t('common.joinGroup')}
                    </a>
                </div>
            </div>
        </footer>
    );
}
