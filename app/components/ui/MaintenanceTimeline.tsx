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
                                <li key={idx} className="flex items-start gap-2">
                                    <span
                                        className="text-(--foreground-subtle) select-none"
                                        aria-hidden="true"
                                    >
                                        ·
                                    </span>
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
                        className="text-xs text-(--foreground-muted) hover:text-(--foreground) transition-colors"
                    >
                        {t('changelog.viewAll')}
                    </Link>
                </div>
            )}
        </div>
    );
}
