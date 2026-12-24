'use client';

import React from 'react';
import Link from 'next/link';
import { useTranslation } from '@/app/i18n';
import { MAINTENANCE_ENTRIES, pickLocalized } from '@/app/data/maintenanceChangelog';

interface MaintenanceTimelineProps {
    mode?: 'compact' | 'full';
}

export default function MaintenanceTimeline({ mode = 'compact' }: MaintenanceTimelineProps) {
    const { t, locale } = useTranslation();
    const visibleEntries = mode === 'compact' ? MAINTENANCE_ENTRIES.slice(0, 5) : MAINTENANCE_ENTRIES;

    return (
        <div>
            <div className="divide-y divide-(--card-border) border-t border-b border-(--card-border)">
                {visibleEntries.map((entry) => (
                    <div
                        key={entry.id}
                        className="py-4 sm:py-5 flex flex-col sm:flex-row gap-1.5 sm:gap-10"
                    >
                        <time className="sm:w-28 shrink-0 text-xs font-mono tabular-nums text-(--foreground-subtle) sm:pt-0.5">
                            {entry.date}
                        </time>
                        <ul className="flex-1 space-y-1.5 text-sm text-(--foreground-muted) leading-relaxed">
                            {entry.items.map((item, idx) => (
                                <li key={idx} className="flex items-start gap-2.5">
                                    <span
                                        className="w-1 h-1 rounded-full bg-(--foreground-subtle) mt-2 shrink-0 select-none"
                                        aria-hidden="true"
                                    />
                                    <span>{pickLocalized(item, locale)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            </div>

            {mode === 'compact' && (
                <div className="mt-4 flex justify-end">
                    <Link
                        href="/changelog"
                        className="inline-flex items-center gap-1 text-xs text-(--foreground-muted) hover:text-(--foreground) transition-colors"
                    >
                        <span>{t('changelog.viewAll')}</span>
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M9 5l7 7-7 7" />
                        </svg>
                    </Link>
                </div>
            )}
        </div>
    );
}
