"use client";

import React from 'react';
import { useTranslation } from '@/app/i18n';
import { DeckRiskItem } from '@/app/utils/deckDiagnostics';

interface DeckRiskModalProps {
    isOpen: boolean;
    risks: DeckRiskItem[];
    isSubmitting?: boolean;
    onClose: () => void;
    onConfirm: () => void;
    onLocateCard?: (cardIndex: number) => void;
}

export default function DeckRiskModal({
    isOpen,
    risks,
    isSubmitting = false,
    onClose,
    onConfirm,
    onLocateCard,
}: DeckRiskModalProps) {
    const { t } = useTranslation();

    if (!isOpen || risks.length === 0) return null;

    const formatNames = (names?: string[]) => {
        if (!names || names.length === 0) return '';
        if (names.length <= 4) return names.join('、');
        return `${names.slice(0, 4).join('、')} (+${names.length - 4})`;
    };

    const renderRiskCopy = (risk: DeckRiskItem): { title: string; desc: string } => {
        const names = formatNames(risk.cardNames);
        const count = risk.count ?? 0;
        switch (risk.category) {
            case 'extra_over_15':
                return {
                    title: t('deckRisk.extraOver15Title', { count }),
                    desc: t('deckRisk.extraOver15Desc'),
                };
            case 'main_over_60':
                return {
                    title: t('deckRisk.mainOver60Title', { count }),
                    desc: t('deckRisk.mainOver60Desc'),
                };
            case 'main_under_40':
                return {
                    title: t('deckRisk.mainUnder40Title', { count }),
                    desc: t('deckRisk.mainUnder40Desc'),
                };
            case 'non_md_screenshot':
                return {
                    title: t('deckRisk.nonMdScreenshotTitle'),
                    desc: t('deckRisk.nonMdScreenshotDesc'),
                };
            case 'spatial_or_box_outlier':
                return {
                    title: t('deckRisk.spatialOutlierTitle', { count, names }),
                    desc: t('deckRisk.spatialOutlierDesc'),
                };
            case 'sort_order_outlier':
                return {
                    title: t('deckRisk.sortOutlierTitle', { count, names }),
                    desc: t('deckRisk.sortOutlierDesc'),
                };
            case 'over_three_copies':
                return {
                    title: t('deckRisk.overThreeTitle', { names }),
                    desc: t('deckRisk.overThreeDesc'),
                };
            case 'md_forbidden':
                return {
                    title: t('deckRisk.mdForbiddenTitle', { names }),
                    desc: t('deckRisk.mdForbiddenDesc'),
                };
            case 'md_limit_exceeded':
                return {
                    title: t('deckRisk.mdLimitTitle', { names }),
                    desc: t('deckRisk.mdLimitDesc'),
                };
            case 'low_confidence':
                return {
                    title: t('deckRisk.lowConfTitle', { count, names }),
                    desc: t('deckRisk.lowConfDesc'),
                };
        }
    };

    const hasHigh = risks.some((r) => r.severity === 'high');
    const hasBlocking = risks.some((r) => Boolean(r.blocking));

    return (
        <div
            className="fixed inset-0 z-60 flex items-center justify-center bg-black/55 backdrop-blur-xs px-4 animate-fade-in"
            onClick={() => {
                if (!isSubmitting) onClose();
            }}
        >
            <div
                className="bg-(--card-bg) rounded-2xl shadow-2xl border border-(--card-border) w-full max-w-lg overflow-hidden animate-scale-in flex flex-col max-h-[85dvh]"
                onClick={(e) => e.stopPropagation()}
            >
                {/* 头部 */}
                <div className="px-5 pt-5 pb-4 border-b border-(--card-border) flex items-start gap-3.5 shrink-0">
                    <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                            hasHigh
                                ? 'bg-red-500/12 text-red-500'
                                : 'bg-amber-500/12 text-amber-500'
                        }`}
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                            />
                        </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                        <h3 className="text-base sm:text-lg font-bold text-(--foreground) leading-snug">
                            {t('deckRisk.modalTitle', { count: risks.length })}
                        </h3>
                        <p className="text-xs text-(--foreground-muted) mt-1 leading-relaxed">
                            {hasBlocking ? t('deckRisk.modalSubtitleBlocking') : t('deckRisk.modalSubtitle')}
                        </p>
                    </div>
                </div>

                {/* 风险分条列表 */}
                <div className="px-5 py-4 overflow-y-auto custom-scrollbar space-y-2.5 flex-1">
                    {risks.map((risk) => {
                        const { title, desc } = renderRiskCopy(risk);
                        const isHigh = risk.severity === 'high';
                        const firstIdx = risk.cardIndices[0];

                        return (
                            <div
                                key={risk.id}
                                className={`rounded-xl border p-3.5 transition-colors ${
                                    isHigh
                                        ? 'border-red-500/25 bg-red-500/5'
                                        : 'border-amber-500/25 bg-amber-500/5'
                                }`}
                            >
                                <div className="flex items-start justify-between gap-2.5">
                                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                        <span
                                            className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                                                isHigh ? 'bg-red-500' : 'bg-amber-500'
                                            }`}
                                        />
                                        <div className="min-w-0 flex-1">
                                            <p className="text-sm font-semibold text-(--foreground) leading-snug break-words">
                                                {title}
                                            </p>
                                            {desc && (
                                                <p className="text-xs text-(--foreground-muted) mt-1 leading-relaxed">
                                                    {desc}
                                                </p>
                                            )}
                                        </div>
                                    </div>

                                    {typeof firstIdx === 'number' && onLocateCard && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onClose();
                                                onLocateCard(firstIdx);
                                            }}
                                            className="shrink-0 px-2.5 py-1 rounded-lg bg-(--card-bg) hover:bg-(--background-secondary) border border-(--card-border) text-xs font-medium text-(--primary) transition-colors cursor-pointer"
                                        >
                                            {t('deckRisk.locateBtn')}
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>

                {/* 底部操作栏：仅单区同名 >3 张硬阻断，其余风险允许用户继续生成 */}
                <div className="px-5 py-3.5 border-t border-(--card-border) bg-(--background-secondary)/40 flex items-center justify-end gap-2.5 shrink-0">
                    <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={onClose}
                        className="px-4 py-2 rounded-xl border border-(--card-border) bg-(--card-bg) hover:bg-(--background-secondary) text-sm font-medium text-(--foreground) transition-colors cursor-pointer disabled:opacity-50"
                    >
                        {t('deckRisk.reviewBtn')}
                    </button>
                    <button
                        type="button"
                        disabled={isSubmitting || hasBlocking}
                        onClick={() => {
                            if (hasBlocking || isSubmitting) return;
                            onConfirm();
                        }}
                        className="px-4 py-2 rounded-xl bg-(--primary) hover:bg-(--primary-hover) text-white text-sm font-semibold transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-(--primary)"
                    >
                        {isSubmitting && (
                            <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                                <circle
                                    className="opacity-25"
                                    cx="12"
                                    cy="12"
                                    r="10"
                                    stroke="currentColor"
                                    strokeWidth="4"
                                />
                                <path
                                    className="opacity-75"
                                    fill="currentColor"
                                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                                />
                            </svg>
                        )}
                        <span>{hasBlocking ? t('deckRisk.proceedBlockedBtn') : t('deckRisk.proceedBtn')}</span>
                    </button>
                </div>
            </div>
        </div>
    );
}
