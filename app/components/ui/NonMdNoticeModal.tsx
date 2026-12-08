"use client";

import React, { useEffect } from 'react';
import { useTranslation } from '@/app/i18n';

interface NonMdNoticeModalProps {
    isOpen: boolean;
    onClose: () => void;
}

export default function NonMdNoticeModal({ isOpen, onClose }: NonMdNoticeModalProps) {
    const { t } = useTranslation();

    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    return (
        <div
            className="fixed inset-0 z-60 flex items-center justify-center px-4 bg-black/55 backdrop-blur-xs animate-fade-in"
            onClick={onClose}
        >
            <div
                className="bg-(--card-bg) rounded-2xl shadow-2xl border border-amber-500/30 p-6 max-w-md w-full animate-scale-in relative overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="absolute top-0 right-0 -mt-4 -mr-4 w-24 h-24 bg-amber-500/8 rounded-full blur-2xl pointer-events-none" />

                <div className="relative">
                    <div className="flex items-center gap-3 mb-4">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/12 text-amber-500 flex items-center justify-center shrink-0">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    strokeWidth={2}
                                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                                />
                            </svg>
                        </div>
                        <h3 className="text-base sm:text-lg font-bold text-foreground leading-snug">
                            {t('deckRisk.nonMdInstantTitle')}
                        </h3>
                    </div>

                    <div className="space-y-3 mb-6">
                        <p className="text-sm text-foreground leading-relaxed">
                            {t('deckRisk.nonMdInstantBody')}
                        </p>
                        <div className="p-3 rounded-xl bg-(--background-secondary) border border-(--card-border)">
                            <p className="text-xs text-(--foreground-muted) leading-relaxed">
                                {t('deckRisk.nonMdInstantHint')}
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        className="w-full py-2.5 rounded-xl bg-(--primary) text-white text-sm font-semibold hover:bg-(--primary-hover) transition-all active:scale-[0.99] cursor-pointer shadow-lg shadow-(--primary)/20"
                    >
                        {t('common.gotIt')}
                    </button>
                </div>
            </div>
        </div>
    );
}
