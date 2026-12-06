"use client";

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/app/i18n';
import { safeGetStorage, safeSetStorage } from '@/app/utils/browserSafe';

const RECENT_LOOKUPS_KEY = 'getdeck-recent-lookups-v1';

export interface RecentDeckLookup {
    code: string;
    cardCount?: number;
    viewedAt: number;
}

export function extractDeckCodeFromInput(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const urlMatch = trimmed.match(/[?&]code=([a-z0-9]{6,12})\b/i);
    if (urlMatch) return urlMatch[1].toLowerCase();

    const labeledMatch = trimmed.match(
        /(?:卡组码|牌組碼|デッキコード|deck\s*code)\s*[:：]?\s*([a-z0-9]{6,12})/i
    );
    if (labeledMatch) return labeledMatch[1].toLowerCase();

    if (/^[a-z0-9]{6,12}$/i.test(trimmed)) return trimmed.toLowerCase();

    // Match 7-char Konami deck codes inside mixed sentences (require at least 1 digit to avoid English words)
    const tokens = trimmed.match(/(?<![a-z0-9])[a-z0-9]{7}(?![a-z0-9])/gi) || [];
    const withDigit = tokens.find((tok) => /\d/.test(tok));
    if (withDigit) return withDigit.toLowerCase();
    if (tokens[0]) return tokens[0].toLowerCase();

    return null;
}

export function getRecentDeckLookups(): RecentDeckLookup[] {
    try {
        const raw = safeGetStorage(RECENT_LOOKUPS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((x) => x && typeof x.code === 'string').slice(0, 6);
    } catch {
        return [];
    }
}

export function saveRecentDeckLookup(code: string, cardCount?: number): void {
    const clean = code.trim().toLowerCase();
    if (!clean) return;
    const prev = getRecentDeckLookups();
    const existing = prev.find((x) => x.code === clean);
    const next: RecentDeckLookup[] = [
        {
            code: clean,
            cardCount: cardCount ?? existing?.cardCount,
            viewedAt: Date.now(),
        },
        ...prev.filter((x) => x.code !== clean),
    ].slice(0, 6);
    safeSetStorage(RECENT_LOOKUPS_KEY, JSON.stringify(next));
}

export function clearRecentDeckLookups(): void {
    safeSetStorage(RECENT_LOOKUPS_KEY, '[]');
}

interface DeckLookupModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSelectCode: (code: string) => void;
    currentCode?: string | null;
}

export default function DeckLookupModal({
    isOpen,
    onClose,
    onSelectCode,
    currentCode,
}: DeckLookupModalProps) {
    const { t } = useTranslation();
    const inputRef = useRef<HTMLInputElement>(null);
    const [input, setInput] = useState('');
    const [recents, setRecents] = useState<RecentDeckLookup[]>([]);

    useEffect(() => {
        if (!isOpen) return;
        setInput('');
        setRecents(getRecentDeckLookups().filter((r) => r.code !== currentCode));
        const id = requestAnimationFrame(() => {
            inputRef.current?.focus({ preventScroll: true });
        });
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => {
            cancelAnimationFrame(id);
            window.removeEventListener('keydown', onKey);
        };
    }, [isOpen, currentCode, onClose]);

    if (!isOpen) return null;

    const parsedCode = extractDeckCodeFromInput(input);
    const showDetectedBadge = Boolean(
        parsedCode && input.trim().toLowerCase() !== parsedCode
    );

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!parsedCode) return;
        onSelectCode(parsedCode);
        onClose();
    };

    const handlePasteClipboard = async () => {
        try {
            const text = await navigator.clipboard.readText();
            if (!text) return;
            setInput(text);
            const code = extractDeckCodeFromInput(text);
            if (code) {
                onSelectCode(code);
                onClose();
            }
        } catch {
            inputRef.current?.focus();
        }
    };

    return (
        <div
            className="fixed inset-0 z-60 flex items-start sm:items-center justify-center px-4 pt-20 sm:pt-0 bg-black/60 backdrop-blur-sm animate-fade-in"
            onClick={onClose}
        >
            <div
                role="dialog"
                aria-modal="true"
                className="w-full max-w-md rounded-2xl bg-(--card-bg) border border-(--card-border) shadow-2xl overflow-hidden animate-scale-in"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="px-5 pt-5 pb-3.5 flex items-start justify-between gap-3">
                    <div>
                        <h3 className="text-base font-bold text-(--foreground)">
                            {t('deck.lookupTitle')}
                        </h3>
                        <p className="text-xs text-(--foreground-muted) mt-1 leading-relaxed">
                            {t('deck.lookupDesc')}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={t('common.close')}
                        className="p-1.5 -mr-1 -mt-0.5 rounded-lg text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-secondary) transition-colors cursor-pointer"
                    >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="px-5 pb-5 space-y-3.5">
                    <div className="relative flex items-center rounded-xl border border-(--card-border) bg-(--background-secondary) focus-within:border-(--primary) focus-within:ring-1 focus-within:ring-(--primary) transition-all">
                        <svg
                            className="w-4 h-4 ml-3.5 text-(--foreground-subtle) shrink-0"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={1.75}
                                d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z"
                            />
                        </svg>
                        <input
                            ref={inputRef}
                            type="text"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            placeholder={t('deck.lookupPlaceholder')}
                            maxLength={200}
                            autoComplete="off"
                            spellCheck={false}
                            className="flex-1 min-w-0 px-3 py-3 bg-transparent text-sm font-mono text-(--foreground) placeholder:font-sans placeholder:text-(--foreground-subtle) focus:outline-none"
                        />
                        {input && (
                            <button
                                type="button"
                                onClick={() => {
                                    setInput('');
                                    inputRef.current?.focus();
                                }}
                                className="p-1.5 mr-1.5 rounded-md text-(--foreground-subtle) hover:text-(--foreground) transition-colors cursor-pointer"
                            >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        )}
                    </div>

                    {showDetectedBadge && parsedCode && (
                        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-(--primary)/10 text-xs text-(--primary)">
                            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                            <span>{t('deck.detectedCode')}:</span>
                            <code className="font-mono font-bold">{parsedCode}</code>
                        </div>
                    )}

                    {recents.length > 0 && (
                        <div className="pt-0.5">
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-[11px] font-medium text-(--foreground-subtle)">
                                    {t('deck.recentLookups')}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        clearRecentDeckLookups();
                                        setRecents([]);
                                    }}
                                    className="text-[11px] text-(--foreground-subtle) hover:text-(--foreground-muted) transition-colors cursor-pointer"
                                >
                                    {t('common.clear')}
                                </button>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {recents.map((item) => (
                                    <button
                                        key={item.code}
                                        type="button"
                                        onClick={() => {
                                            onSelectCode(item.code);
                                            onClose();
                                        }}
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-(--background-secondary) hover:bg-(--background-tertiary) border border-(--card-border) hover:border-(--foreground-muted)/50 text-xs transition-colors cursor-pointer"
                                    >
                                        <span className="font-mono font-medium text-(--foreground)">
                                            {item.code}
                                        </span>
                                        {typeof item.cardCount === 'number' && (
                                            <span className="text-[10px] text-(--foreground-subtle)">
                                                {t('deck.cardCountBadge', { count: item.cardCount })}
                                            </span>
                                        )}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="flex items-center gap-2.5 pt-1">
                        <button
                            type="button"
                            onClick={() => void handlePasteClipboard()}
                            className="px-3.5 py-2.5 rounded-xl bg-(--background-secondary) hover:bg-(--background-tertiary) border border-(--card-border) text-xs sm:text-sm font-medium text-(--foreground) transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                            <svg className="w-3.5 h-3.5 text-(--foreground-muted)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2" />
                            </svg>
                            <span>{t('deck.pasteAndLookup')}</span>
                        </button>
                        <button
                            type="submit"
                            disabled={!parsedCode}
                            className="flex-1 py-2.5 px-4 rounded-xl bg-(--primary) hover:bg-(--primary-hover) disabled:opacity-45 disabled:pointer-events-none text-white text-sm font-semibold transition-all cursor-pointer shadow-sm"
                        >
                            {t('upload.viewDeckCode')} →
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
