'use client';

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { RecognizedCard, CardInfo } from '../../types';
import HoloCard, { buildPixelSquirclePath } from './HoloCard';
import CardSearchPanel, { SearchResult } from './CardSearchPanel';
import { useTranslation } from '@/app/i18n';
import { getCardBadges, globalCardInfoCache } from '../../utils/cardApi';
import { getLocalizedCardName, getLocalizedCardText } from '../../i18n/cardName';
import { getCardImageUrl } from '../../config';
import { DeckDiagnosticsResult, formatCardAnomalyMessage } from '../../utils/deckDiagnostics';

interface CardFloatingPreviewProps {
    sourceType: 'image' | 'ydk';
    originalImage: HTMLImageElement | null;
    canvasRef: React.RefObject<HTMLCanvasElement | null>;
    containerRef: React.RefObject<HTMLDivElement | null>;
    recognizedCards: RecognizedCard[];
    selectedCardIndex: number;
    selectedCardInfo: CardInfo | null;
    isDetailLoading: boolean;
    selectedCardArtwork: string | null;
    forcePendulumMode: boolean;
    isCardPinned: boolean;
    diagnostics?: DeckDiagnosticsResult;
    onPinCard: () => void;
    onClose: () => void;
    onToggleCardMode: () => void;
    onSelectAltMatch: (matchIndex: number) => void;
    onMoveCardBox: (direction: 'up' | 'down' | 'left' | 'right') => void;
    onReplaceCard?: (cardIndex: number, searchResult: SearchResult) => void;
    onDeleteCard?: (cardIndex: number) => void;
    onDuplicateCard?: (cardIndex: number) => void;
}

interface ComputedPosition {
    left: number;
    top: number;
}

type MotionPhase = 'hidden' | 'entering' | 'open' | 'settled' | 'exiting';
type MotionCurveKey = 'snappy' | 'expo' | 'quint' | 'spring';

interface MotionCurvePreset {
    enterMs: number;
    enterOpacityMs: number;
    enterEasing: string;
    glideMs: number;
    glideEasing: string;
    exitMs: number;
    exitEasing: string;
}

/**
 * High-frequency HUD popover motion presets:
 * - `snappy` (Default): Expo-Out entrance + critically-damped fast magnetic glide (71% travel in ~33ms, 0 overshoot).
 * - `expo`: Pure aggressive exponential ease-out (`cubic-bezier(0.19, 1, 0.22, 1)`).
 * - `quint`: Classic quintic ease-out (`cubic-bezier(0.22, 1, 0.36, 1)`), slightly softer settle.
 * - `spring`: Micro-overshoot spring (`cubic-bezier(0.28, 1.16, 0.38, 1)`).
 */
const MOTION_CURVE_PRESETS: Record<MotionCurveKey, MotionCurvePreset> = {
    snappy: {
        enterMs: 135,
        enterOpacityMs: 105,
        enterEasing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        glideMs: 115,
        glideEasing: 'cubic-bezier(0.2, 0.95, 0.24, 1)',
        exitMs: 85,
        exitEasing: 'cubic-bezier(0.4, 0, 1, 1)',
    },
    expo: {
        enterMs: 145,
        enterOpacityMs: 110,
        enterEasing: 'cubic-bezier(0.19, 1, 0.22, 1)',
        glideMs: 125,
        glideEasing: 'cubic-bezier(0.19, 1, 0.22, 1)',
        exitMs: 85,
        exitEasing: 'cubic-bezier(0.4, 0, 1, 1)',
    },
    quint: {
        enterMs: 155,
        enterOpacityMs: 115,
        enterEasing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        glideMs: 135,
        glideEasing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        exitMs: 90,
        exitEasing: 'cubic-bezier(0.4, 0, 1, 1)',
    },
    spring: {
        enterMs: 165,
        enterOpacityMs: 105,
        enterEasing: 'cubic-bezier(0.28, 1.16, 0.38, 1)',
        glideMs: 145,
        glideEasing: 'cubic-bezier(0.26, 1.1, 0.36, 1)',
        exitMs: 85,
        exitEasing: 'cubic-bezier(0.4, 0, 1, 1)',
    },
};

interface ActiveCardSnapshot {
    cardIndex: number;
    card: RecognizedCard;
    match: RecognizedCard['matches'][number];
    cardInfo: CardInfo | null;
    isDetailLoading: boolean;
    artwork: string | null;
    isPinned: boolean;
}

function formatCardDesc(desc: string): string {
    if (!desc) return '';
    return desc.replace(/([^\n])(①|②|③|④|⑤|⑥|⑦|⑧|⑨|⑩)(?=：|:)/g, '$1\n$2');
}

const HEADER_SAFE_TOP = 60;
const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 8;
const POPOVER_PAD = 6;
const CARD_ART_WIDTH = 100;
const CARD_ART_HEIGHT = Math.round((CARD_ART_WIDTH * 986) / 680); // 145px
const ARTWORK_CENTER_OFFSET_Y = POPOVER_PAD + CARD_ART_HEIGHT / 2; // 78.5px from popover top
const DEFAULT_POPOVER_WIDTH = 332;
// Jump distance threshold beyond which we teleport + micro-pop instead of streaking across the full deck
const MAX_GLIDE_DISTANCE_PX = 460;
// Inner card squircle corner extent at 100px width is 0.035 * 100 = 3.5px;
// With 6px padding, outer G3 squircle cornerExtent = 14.5px yields an exact 6.00px 45-degree diagonal gap!
const OUTER_SQUIRCLE_EXTENT = 14.5;

export default function CardFloatingPreview({
    sourceType,
    originalImage,
    canvasRef,
    containerRef,
    recognizedCards,
    selectedCardIndex,
    selectedCardInfo,
    isDetailLoading,
    selectedCardArtwork,
    forcePendulumMode,
    isCardPinned,
    diagnostics,
    onPinCard,
    onClose,
    onToggleCardMode,
    onSelectAltMatch,
    onMoveCardBox,
    onReplaceCard,
    onDeleteCard,
    onDuplicateCard,
}: CardFloatingPreviewProps) {
    const { t, locale } = useTranslation();
    const popoverRef = useRef<HTMLDivElement>(null);
    const innerShellRef = useRef<HTMLDivElement>(null);

    const [pos, setPos] = useState<ComputedPosition | null>(null);
    const [phase, setPhase] = useState<MotionPhase>('hidden');
    const [shouldGlide, setShouldGlide] = useState(false);
    const [curveKey, setCurveKey] = useState<MotionCurveKey>('snappy');
    const [reducedMotion, setReducedMotion] = useState(false);
    const [surfaceSize, setSurfaceSize] = useState<{ w: number; h: number }>({
        w: DEFAULT_POPOVER_WIDTH,
        h: POPOVER_PAD * 2 + CARD_ART_HEIGHT,
    });
    const [isSourcePanelExpanded, setIsSourcePanelExpanded] = useState(false);
    const [showEditMenu, setShowEditMenu] = useState(false);
    const [deleteConfirm, setDeleteConfirm] = useState(false);
    const [showReplaceModal, setShowReplaceModal] = useState(false);

    const posRef = useRef<ComputedPosition | null>(null);
    const phaseRef = useRef<MotionPhase>('hidden');
    const lastCardIndexRef = useRef<number>(-1);
    const lastSnapshotRef = useRef<ActiveCardSnapshot | null>(null);
    const enterRafRef = useRef<number | null>(null);
    const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        if (mq) {
            setReducedMotion(mq.matches);
            const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
            mq.addEventListener?.('change', onChange);
            const params = new URLSearchParams(window.location.search);
            const rawCurve = params.get('curve');
            if (rawCurve === 'snappy' || rawCurve === 'expo' || rawCurve === 'quint' || rawCurve === 'spring') {
                setCurveKey(rawCurve);
            }
            return () => mq.removeEventListener?.('change', onChange);
        }
    }, []);

    const clearMotionTimers = useCallback(() => {
        if (enterRafRef.current !== null) {
            cancelAnimationFrame(enterRafRef.current);
            enterRafRef.current = null;
        }
        if (settleTimerRef.current !== null) {
            clearTimeout(settleTimerRef.current);
            settleTimerRef.current = null;
        }
        if (exitTimerRef.current !== null) {
            clearTimeout(exitTimerRef.current);
            exitTimerRef.current = null;
        }
    }, []);

    useEffect(() => clearMotionTimers, [clearMotionTimers]);

    const liveCard =
        selectedCardIndex >= 0 && selectedCardIndex < recognizedCards.length
            ? recognizedCards[selectedCardIndex]
            : null;
    const liveMatch = liveCard?.matches?.[liveCard.selectedMatchIndex] ?? null;

    if (liveCard && liveMatch) {
        lastSnapshotRef.current = {
            cardIndex: selectedCardIndex,
            card: liveCard,
            match: liveMatch,
            cardInfo: selectedCardInfo,
            isDetailLoading,
            artwork: selectedCardArtwork,
            isPinned: isCardPinned,
        };
    }

    const isLiveActive = Boolean(liveCard && liveMatch);
    const activeSnapshot = isLiveActive ? lastSnapshotRef.current : phase !== 'hidden' ? lastSnapshotRef.current : null;

    useEffect(() => {
        setShowEditMenu(false);
        setDeleteConfirm(false);
        if (!isCardPinned) {
            setIsSourcePanelExpanded(false);
            setShowReplaceModal(false);
        }
    }, [selectedCardIndex, isCardPinned]);

    const resolveAnchorRect = useCallback(
        (targetCard: RecognizedCard, targetIndex: number): {
            left: number;
            top: number;
            right: number;
            bottom: number;
            width: number;
            height: number;
        } | null => {
            if (sourceType === 'ydk') {
                const el = document.querySelector<HTMLElement>(
                    `[data-ydk-card-index="${targetIndex}"]`
                );
                if (!el) return null;
                const r = el.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return null;
                return {
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                    width: r.width,
                    height: r.height,
                };
            }

            const canvas = canvasRef.current;
            if (!canvas || !originalImage) return null;
            const { box } = targetCard;
            if (box.x1 === 0 && box.y1 === 0 && box.x2 === 0 && box.y2 === 0) {
                return null;
            }
            const cRect = canvas.getBoundingClientRect();
            if (cRect.width <= 0 || cRect.height <= 0) return null;

            const scaleX = cRect.width / originalImage.width;
            const scaleY = cRect.height / originalImage.height;
            const left = cRect.left + box.x1 * scaleX;
            const top = cRect.top + box.y1 * scaleY;
            const width = (box.x2 - box.x1) * scaleX;
            const height = (box.y2 - box.y1) * scaleY;
            return {
                left,
                top,
                right: left + width,
                bottom: top + height,
                width,
                height,
            };
        },
        [sourceType, canvasRef, originalImage]
    );

    const measureAndComputePlacement = useCallback(
        (targetCard: RecognizedCard, targetIndex: number): ComputedPosition | null => {
            if (typeof window === 'undefined') return null;

            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const popEl = popoverRef.current;
            const measuredW = popEl?.offsetWidth || 0;
            const measuredH = popEl?.offsetHeight || 0;
            const popW = Math.min(
                measuredW > 0 ? measuredW : DEFAULT_POPOVER_WIDTH,
                vw - VIEWPORT_MARGIN * 2
            );
            const popH = measuredH > 0 ? measuredH : POPOVER_PAD * 2 + CARD_ART_HEIGHT;

            if (measuredW > 0 && measuredH > 0) {
                setSurfaceSize((prev) =>
                    prev.w === measuredW && prev.h === measuredH
                        ? prev
                        : { w: measuredW, h: measuredH }
                );
            }

            const clampX = (idealX: number): number => {
                const maxX = Math.max(VIEWPORT_MARGIN, vw - VIEWPORT_MARGIN - popW);
                return Math.min(Math.max(VIEWPORT_MARGIN, idealX), maxX);
            };

            const clampY = (idealY: number): number => {
                const maxY = Math.max(HEADER_SAFE_TOP, vh - VIEWPORT_MARGIN - popH);
                return Math.min(Math.max(HEADER_SAFE_TOP, idealY), maxY);
            };

            const anchor = resolveAnchorRect(targetCard, targetIndex);
            if (!anchor) {
                const sidebarW = vw >= 1024 ? 400 : 340;
                const dockX = clampX(vw - sidebarW - popW - 14);
                const dockY = clampY((vh - popH) / 2);
                return { left: Math.round(dockX), top: Math.round(dockY) };
            }

            // Align the vertical center of the recognized card image 1:1 with the center of the screenshot card box
            const anchorCenterY = (anchor.top + anchor.bottom) / 2;
            const x = clampX(anchor.right + ANCHOR_GAP);
            const y = clampY(anchorCenterY - ARTWORK_CENTER_OFFSET_Y);
            return { left: Math.round(x), top: Math.round(y) };
        },
        [resolveAnchorRect]
    );

    const curve = MOTION_CURVE_PRESETS[curveKey];

    const triggerEntranceSequence = useCallback(() => {
        if (enterRafRef.current !== null) cancelAnimationFrame(enterRafRef.current);
        if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);

        phaseRef.current = 'entering';
        setPhase('entering');

        enterRafRef.current = requestAnimationFrame(() => {
            enterRafRef.current = null;
            // Force browser to commit initial snapped outer position + inner entering transform before animating
            void popoverRef.current?.offsetWidth;
            void innerShellRef.current?.offsetWidth;
            setShouldGlide(true);
            phaseRef.current = 'open';
            setPhase('open');
            settleTimerRef.current = setTimeout(() => {
                settleTimerRef.current = null;
                if (phaseRef.current === 'open') {
                    phaseRef.current = 'settled';
                    setPhase('settled');
                }
            }, curve.enterMs + 15);
        });
    }, [curve.enterMs]);

    useLayoutEffect(() => {
        if (!liveCard || !liveMatch) {
            if (enterRafRef.current !== null) {
                cancelAnimationFrame(enterRafRef.current);
                enterRafRef.current = null;
            }
            if (settleTimerRef.current !== null) {
                clearTimeout(settleTimerRef.current);
                settleTimerRef.current = null;
            }

            if (phaseRef.current !== 'hidden' && phaseRef.current !== 'exiting') {
                if (reducedMotion || !posRef.current) {
                    phaseRef.current = 'hidden';
                    posRef.current = null;
                    lastCardIndexRef.current = -1;
                    lastSnapshotRef.current = null;
                    setShouldGlide(false);
                    setPhase('hidden');
                    setPos(null);
                } else {
                    phaseRef.current = 'exiting';
                    setShouldGlide(false);
                    setPhase('exiting');
                    if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current);
                    exitTimerRef.current = setTimeout(() => {
                        exitTimerRef.current = null;
                        phaseRef.current = 'hidden';
                        posRef.current = null;
                        lastCardIndexRef.current = -1;
                        lastSnapshotRef.current = null;
                        setPhase('hidden');
                        setPos(null);
                    }, curve.exitMs + 12);
                }
            }
            return;
        }

        if (exitTimerRef.current !== null) {
            clearTimeout(exitTimerRef.current);
            exitTimerRef.current = null;
        }

        const nextPos = measureAndComputePlacement(liveCard, selectedCardIndex);
        if (!nextPos) return;

        const prevPos = posRef.current;
        const prevPhase = phaseRef.current;
        const cardChanged = lastCardIndexRef.current !== selectedCardIndex;

        posRef.current = nextPos;
        lastCardIndexRef.current = selectedCardIndex;
        setPos((cur) =>
            cur && cur.left === nextPos.left && cur.top === nextPos.top ? cur : nextPos
        );

        if (reducedMotion) {
            setShouldGlide(false);
            phaseRef.current = 'settled';
            setPhase('settled');
            return;
        }

        if (prevPhase === 'hidden' || !prevPos) {
            setShouldGlide(false);
            triggerEntranceSequence();
            return;
        }

        const jumpDist = Math.hypot(nextPos.left - prevPos.left, nextPos.top - prevPos.top);
        if (cardChanged && jumpDist > MAX_GLIDE_DISTANCE_PX) {
            // Long diagonal leap across the deck: teleport cleanly + crisp micro-pop instead of streaking across 30 cards
            setShouldGlide(false);
            triggerEntranceSequence();
            return;
        }

        if (jumpDist > 0.5) {
            setShouldGlide(true);
        }
        if (prevPhase === 'exiting') {
            // Interrupt exit smoothly back to open
            phaseRef.current = 'open';
            setPhase('open');
            if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
            settleTimerRef.current = setTimeout(() => {
                settleTimerRef.current = null;
                if (phaseRef.current === 'open') {
                    phaseRef.current = 'settled';
                    setPhase('settled');
                }
            }, curve.enterMs + 15);
        }
    }, [
        liveCard,
        liveMatch,
        selectedCardIndex,
        selectedCardInfo,
        isCardPinned,
        isSourcePanelExpanded,
        reducedMotion,
        curve.enterMs,
        curve.exitMs,
        measureAndComputePlacement,
        triggerEntranceSequence,
    ]);

    const syncDirectPlacement = useCallback(
        (allowSmoothClamp: boolean) => {
            const snap = lastSnapshotRef.current;
            if (!snap || phaseRef.current === 'hidden' || phaseRef.current === 'exiting') return;
            const nextPos = measureAndComputePlacement(snap.card, snap.cardIndex);
            if (!nextPos) return;
            const prev = posRef.current;
            if (prev && prev.left === nextPos.left && prev.top === nextPos.top) return;
            posRef.current = nextPos;
            if (!allowSmoothClamp || reducedMotion) {
                setShouldGlide(false);
            }
            setPos(nextPos);
        },
        [measureAndComputePlacement, reducedMotion]
    );

    useEffect(() => {
        const popEl = popoverRef.current;
        if (!popEl || !activeSnapshot) return;
        const ro = new ResizeObserver(() => {
            syncDirectPlacement(true);
        });
        ro.observe(popEl);
        return () => ro.disconnect();
    }, [activeSnapshot, syncDirectPlacement]);

    useEffect(() => {
        if (!isLiveActive) return;
        let rafId: number | null = null;
        const scheduleDirectViewportSync = () => {
            if (rafId !== null) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                // Lock 1:1 with canvas during zoom / pan / scroll without rubber-band lag
                syncDirectPlacement(false);
            });
        };

        const onContainerMove = (e: MouseEvent) => {
            if (e.buttons === 1) scheduleDirectViewportSync();
        };

        const container = containerRef.current;
        window.addEventListener('resize', scheduleDirectViewportSync);
        window.addEventListener('scroll', scheduleDirectViewportSync, true);
        container?.addEventListener('wheel', scheduleDirectViewportSync, { passive: true });
        container?.addEventListener('mousemove', onContainerMove);

        return () => {
            if (rafId !== null) cancelAnimationFrame(rafId);
            window.removeEventListener('resize', scheduleDirectViewportSync);
            window.removeEventListener('scroll', scheduleDirectViewportSync, true);
            container?.removeEventListener('wheel', scheduleDirectViewportSync);
            container?.removeEventListener('mousemove', onContainerMove);
        };
    }, [isLiveActive, containerRef, syncDirectPlacement]);

    if (!activeSnapshot) return null;

    const {
        cardIndex: renderIndex,
        card: renderCard,
        match: renderMatch,
        cardInfo: renderInfo,
        isDetailLoading: renderLoading,
        artwork: renderArtwork,
        isPinned: snapshotPinned,
    } = activeSnapshot;
    const renderPinned = isLiveActive && snapshotPinned && phase !== 'exiting';

    const cardName = getLocalizedCardName(renderInfo, renderMatch.name, locale);
    const cardDesc = renderInfo
        ? formatCardDesc(getLocalizedCardText(renderInfo, locale))
        : '';
    const badges = renderInfo ? getCardBadges(renderInfo, locale) : [];
    const cardIssues = diagnostics?.cardAnomalies.get(renderIndex);
    const hasHighIssue = Boolean(cardIssues?.some((x) => x.severity === 'high'));
    const altMatches = renderCard.matches
        .map((m, idx) => ({ match: m, idx }))
        .filter((x) => x.idx !== renderCard.selectedMatchIndex);

    const outerClipPath = buildPixelSquirclePath(
        surfaceSize.w,
        surfaceSize.h,
        OUTER_SQUIRCLE_EXTENT,
        0
    );
    const outerStrokePath = buildPixelSquirclePath(
        surfaceSize.w,
        surfaceSize.h,
        OUTER_SQUIRCLE_EXTENT,
        renderPinned ? 0.75 : 0.5
    );

    // Inner entrance/exit style: clears transform completely in `settled` state for crisp ClearType subpixel text
    let innerOpacity = 1;
    let innerTransform: string | undefined = undefined;
    let innerTransition = 'none';

    if (!pos) {
        innerOpacity = 0;
    } else if (phase === 'entering') {
        innerOpacity = 0;
        innerTransform = 'translate3d(-6px, 0, 0) scale(0.962)';
        innerTransition = 'none';
    } else if (phase === 'open') {
        innerOpacity = 1;
        innerTransform = 'translate3d(0, 0, 0) scale(1)';
        innerTransition = `opacity ${curve.enterOpacityMs}ms ${curve.enterEasing}, transform ${curve.enterMs}ms ${curve.enterEasing}`;
    } else if (phase === 'exiting') {
        innerOpacity = 0;
        innerTransform = 'translate3d(-4px, 0, 0) scale(0.972)';
        innerTransition = `opacity ${curve.exitMs}ms ${curve.exitEasing}, transform ${curve.exitMs}ms ${curve.exitEasing}`;
    }

    return (
        <>
            {showReplaceModal && isLiveActive && (
                <div
                    className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 animate-fade-in"
                    onClick={() => setShowReplaceModal(false)}
                >
                    <div
                        className="w-full max-w-md h-[min(540px,82dvh)] rounded-2xl bg-(--card-bg) border border-(--card-border) shadow-2xl overflow-hidden flex flex-col"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <CardSearchPanel
                            mode="replace"
                            onReplace={(r) => {
                                onReplaceCard?.(renderIndex, r);
                                setShowReplaceModal(false);
                            }}
                            onAdd={() => setShowReplaceModal(false)}
                            onClose={() => setShowReplaceModal(false)}
                        />
                    </div>
                </div>
            )}

            {/* Outer GPU position track: pure translate3d glide without re-rasterizing inner shadows/blur */}
            <div
                ref={popoverRef}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
                style={{
                    left: 0,
                    top: 0,
                    transform: pos ? `translate3d(${pos.left}px, ${pos.top}px, 0)` : 'translate3d(-9999px, -9999px, 0)',
                    transition: shouldGlide ? `transform ${curve.glideMs}ms ${curve.glideEasing}` : 'none',
                    willChange: shouldGlide ? 'transform' : undefined,
                }}
                className={`fixed z-[55] w-[min(332px,calc(100vw-16px))] select-none ${
                    renderPinned ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
            >
                {/* Inner entrance/exit shell anchored to the left card-box center (0px, 78.5px) */}
                <div
                    ref={innerShellRef}
                    style={{
                        opacity: innerOpacity,
                        transform: innerTransform,
                        transformOrigin: `0px ${ARTWORK_CENTER_OFFSET_Y}px`,
                        transition: innerTransition,
                        filter: 'drop-shadow(0 18px 34px rgba(15, 23, 42, 0.16)) drop-shadow(0 3px 8px rgba(15, 23, 42, 0.08))',
                    }}
                    className="relative w-full"
                >
                    {/* G3 continuous-curvature squircle glass background */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 bg-(--card-bg)/96 backdrop-blur-xl"
                        style={{ clipPath: `path('${outerClipPath}')` }}
                    />

                    {/* Razor-sharp vector squircle border matching the exact G3 corner profile */}
                    <svg
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-20"
                        width={surfaceSize.w}
                        height={surfaceSize.h}
                    >
                        <path
                            d={outerStrokePath}
                            fill="none"
                            stroke={renderPinned ? 'var(--primary)' : 'var(--card-border)'}
                            strokeOpacity={renderPinned ? 0.55 : 1}
                            strokeWidth={renderPinned ? 1.5 : 1}
                        />
                    </svg>

                    <div className="relative z-10 p-1.5 pr-2.5 space-y-1.5">
                        {/* Main Horizontal Split: Flush Squircle Card Art + Compact Right Info */}
                        <div className="flex gap-2.5 items-start">
                            {/* Left Column: Zero-padding HoloCard (100x145) vertically centered on screenshot box */}
                            <div className="w-[100px] shrink-0">
                                {renderInfo?.password ? (
                                    <HoloCard
                                        src={getCardImageUrl(renderInfo.password, locale)}
                                        alt={cardName}
                                        className="!p-0"
                                    />
                                ) : (
                                    <div className="w-full aspect-[680/986] rounded-[4px] bg-(--background-secondary) border border-(--card-border) flex items-center justify-center">
                                        {renderLoading ? (
                                            <div className="w-5 h-5 rounded-full border-2 border-(--card-border) border-t-(--primary) animate-spin" />
                                        ) : (
                                            <span className="text-[11px] text-(--foreground-muted) px-1.5 text-center line-clamp-3">
                                                {cardName}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* Right Column: Title (+ inline pinned actions, 0px vertical art shift), Badges, Effect */}
                            <div className="flex-1 min-w-0 flex flex-col max-h-[145px]">
                                <div className="flex items-center justify-between gap-1 mb-1">
                                    <h3
                                        onClick={() => {
                                            if (renderPinned && renderInfo?.password) {
                                                window.open(
                                                    `https://ygocdb.com/card/${renderInfo.password}`,
                                                    '_blank'
                                                );
                                            }
                                        }}
                                        className={`text-sm font-bold text-(--foreground) leading-tight truncate flex-1 min-w-0 ${
                                            renderPinned && renderInfo?.password
                                                ? 'hover:text-(--primary) hover:underline cursor-pointer'
                                                : ''
                                        }`}
                                    >
                                        {cardName}
                                    </h3>

                                    {renderPinned && (
                                        <div className="flex items-center gap-0.5 shrink-0">
                                            {/* Edit menu */}
                                            <div className="relative">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setShowEditMenu((v) => !v);
                                                        setDeleteConfirm(false);
                                                    }}
                                                    className={`p-1 rounded-md transition-colors cursor-pointer ${
                                                        showEditMenu
                                                            ? 'bg-(--primary) text-white'
                                                            : 'text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-secondary)'
                                                    }`}
                                                    title={t('sidebar.replaceCard')}
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path
                                                            strokeLinecap="round"
                                                            strokeLinejoin="round"
                                                            strokeWidth={1.8}
                                                            d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                                                        />
                                                    </svg>
                                                </button>
                                                {showEditMenu && (
                                                    <>
                                                        <div
                                                            className="fixed inset-0 z-10"
                                                            onClick={() => {
                                                                setShowEditMenu(false);
                                                                setDeleteConfirm(false);
                                                            }}
                                                        />
                                                        <div className="absolute right-0 top-full mt-1 z-20 rounded-xl shadow-xl bg-(--card-bg) border border-(--card-border) min-w-[104px] overflow-hidden">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    onPinCard();
                                                                    setShowEditMenu(false);
                                                                    setShowReplaceModal(true);
                                                                }}
                                                                className="w-full px-2.5 py-1.5 text-xs text-left text-(--foreground) hover:bg-(--background-secondary) transition-colors flex items-center gap-1.5 cursor-pointer"
                                                            >
                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                                                </svg>
                                                                {t('sidebar.replaceCard')}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    onDuplicateCard?.(renderIndex);
                                                                    setShowEditMenu(false);
                                                                }}
                                                                className="w-full px-2.5 py-1.5 text-xs text-left text-(--foreground) hover:bg-(--background-secondary) transition-colors flex items-center gap-1.5 cursor-pointer"
                                                            >
                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                                                                </svg>
                                                                {t('sidebar.duplicateCard')}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    if (deleteConfirm) {
                                                                        onDeleteCard?.(renderIndex);
                                                                        setShowEditMenu(false);
                                                                        setDeleteConfirm(false);
                                                                    } else {
                                                                        setDeleteConfirm(true);
                                                                    }
                                                                }}
                                                                className="w-full px-2.5 py-1.5 text-xs text-left text-red-500 hover:bg-red-500/10 transition-colors flex items-center gap-1.5 cursor-pointer"
                                                            >
                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                                                </svg>
                                                                {deleteConfirm ? t('sidebar.confirmDelete') : t('sidebar.deleteCard')}
                                                            </button>
                                                        </div>
                                                    </>
                                                )}
                                            </div>

                                            {sourceType !== 'ydk' && (
                                                <button
                                                    type="button"
                                                    onClick={() => setIsSourcePanelExpanded((v) => !v)}
                                                    className={`p-1 rounded-md transition-colors cursor-pointer ${
                                                        isSourcePanelExpanded
                                                            ? 'bg-(--primary) text-white'
                                                            : 'text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-secondary)'
                                                    }`}
                                                    title={t('sidebar.sourceImage')}
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                                    </svg>
                                                </button>
                                            )}

                                            <button
                                                type="button"
                                                onClick={onClose}
                                                className="p-1 rounded-md text-(--foreground-muted) hover:text-(--foreground) hover:bg-(--background-secondary) transition-colors cursor-pointer"
                                                title={t('common.close')}
                                            >
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                                </svg>
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {badges.length > 0 && (
                                    <div className="flex flex-wrap gap-1 mb-1 shrink-0">
                                        {badges.map((b, i) => (
                                            <span key={i} className="badge text-[10px] !px-1.5 !py-0">
                                                {b}
                                            </span>
                                        ))}
                                    </div>
                                )}

                                {cardDesc ? (
                                    <div
                                        className={`text-[11.5px] text-(--foreground)/88 leading-[1.45] whitespace-pre-line select-text flex-1 min-h-0 ${
                                            renderPinned
                                                ? 'overflow-y-auto custom-scrollbar pr-1'
                                                : 'line-clamp-5 overflow-hidden'
                                        }`}
                                    >
                                        {cardDesc}
                                    </div>
                                ) : renderLoading ? (
                                    <div className="py-3 flex items-center gap-1.5 text-xs text-(--foreground-muted)">
                                        <div className="w-3 h-3 rounded-full border-2 border-(--card-border) border-t-(--primary) animate-spin" />
                                        <span>{t('common.loading')}</span>
                                    </div>
                                ) : null}
                            </div>
                        </div>

                        {/* Anomaly Warning Banner */}
                        {cardIssues && cardIssues.length > 0 && (
                            <div
                                className={`rounded-md border px-2 py-1 text-[11px] space-y-0.5 ${
                                    hasHighIssue
                                        ? 'border-red-500/30 bg-red-500/10 text-red-500'
                                        : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                                }`}
                            >
                                {cardIssues.map((issue, idx) => (
                                    <div key={idx} className="flex items-start gap-1 leading-snug">
                                        <span className="shrink-0">⚠</span>
                                        <span>{formatCardAnomalyMessage(issue, t)}</span>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Source Crop & 4-Way Nudge Panel (when pinned & toggled open) */}
                        {renderPinned && isSourcePanelExpanded && sourceType !== 'ydk' && (
                            <div className="rounded-md bg-(--background-secondary)/80 border border-(--card-border) p-1.5 flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                    <div className="w-10 h-10 rounded-md bg-(--card-bg) border border-(--card-border) flex items-center justify-center overflow-hidden shrink-0">
                                        {renderArtwork ? (
                                            <img
                                                src={renderArtwork}
                                                className="w-full h-full object-contain"
                                                alt="source crop"
                                                draggable={false}
                                            />
                                        ) : (
                                            <span className="text-[10px] text-(--foreground-muted)">
                                                {t('sidebar.noSource')}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-1">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (forcePendulumMode) onToggleCardMode();
                                            }}
                                            className={`px-2 py-1 text-[11px] rounded-md font-medium transition-colors cursor-pointer ${
                                                !forcePendulumMode
                                                    ? 'bg-(--primary) text-white'
                                                    : 'bg-(--card-bg) text-(--foreground-muted) hover:text-(--foreground)'
                                            }`}
                                        >
                                            {t('sidebar.standardCard')}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (!forcePendulumMode) onToggleCardMode();
                                            }}
                                            className={`px-2 py-1 text-[11px] rounded-md font-medium transition-colors cursor-pointer ${
                                                forcePendulumMode
                                                    ? 'bg-(--success) text-white'
                                                    : 'bg-(--card-bg) text-(--foreground-muted) hover:text-(--foreground)'
                                            }`}
                                        >
                                            {t('sidebar.pendulumCard')}
                                        </button>
                                    </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => onMoveCardBox('left')}
                                        className="w-5 h-5 rounded bg-(--card-bg) hover:bg-(--primary) hover:text-white text-(--foreground-muted) transition-colors flex items-center justify-center cursor-pointer"
                                        title={t('sidebar.moveLeft')}
                                    >
                                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                                        </svg>
                                    </button>
                                    <div className="flex flex-col gap-0.5">
                                        <button
                                            type="button"
                                            onClick={() => onMoveCardBox('up')}
                                            className="w-5 h-4 rounded bg-(--card-bg) hover:bg-(--primary) hover:text-white text-(--foreground-muted) transition-colors flex items-center justify-center cursor-pointer"
                                            title={t('sidebar.moveUp')}
                                        >
                                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                                            </svg>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onMoveCardBox('down')}
                                            className="w-5 h-4 rounded bg-(--card-bg) hover:bg-(--primary) hover:text-white text-(--foreground-muted) transition-colors flex items-center justify-center cursor-pointer"
                                            title={t('sidebar.moveDown')}
                                        >
                                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                            </svg>
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => onMoveCardBox('right')}
                                        className="w-5 h-5 rounded bg-(--card-bg) hover:bg-(--primary) hover:text-white text-(--foreground-muted) transition-colors flex items-center justify-center cursor-pointer"
                                        title={t('sidebar.moveRight')}
                                    >
                                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Quick Alternative Matches (when pinned and alternatives exist) */}
                        {renderPinned && altMatches.length > 0 && (
                            <div className="pt-1.5 border-t border-(--card-border)/70 flex flex-wrap items-center gap-1">
                                <span className="text-[10px] text-(--foreground-subtle) mr-0.5">
                                    {t('sidebar.altMatches')}
                                </span>
                                {altMatches.slice(0, 3).map(({ match: m, idx }) => (
                                    <button
                                        key={idx}
                                        type="button"
                                        onClick={() => onSelectAltMatch(idx)}
                                        className="max-w-full px-2 py-0.5 rounded-md bg-(--background-secondary) hover:bg-(--primary)/12 border border-transparent hover:border-(--primary)/30 text-[11px] text-(--foreground) hover:text-(--primary) transition-colors flex items-center gap-1 cursor-pointer"
                                    >
                                        <span className="truncate max-w-[140px]">
                                            {getLocalizedCardName(
                                                globalCardInfoCache[m.name],
                                                m.name,
                                                locale
                                            )}
                                        </span>
                                        <span className="text-[10px] font-mono tabular-nums text-(--foreground-subtle)">
                                            {m.distance}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </>
    );
}
