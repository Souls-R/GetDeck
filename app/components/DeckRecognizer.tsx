"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRecognition } from '../hooks/useRecognition';
import { usePreventSwipeBack } from '../hooks/usePreventSwipeBack';
import { globalCardInfoCache, fetchCardInfoBatch, fetchCardInfoByPasswords, isExtraDeck, normalizeYdkPassword, buildCardInfoFromYgocdb } from '../utils/cardApi';
import { isAppleTouchDevice, safeGetStorage, safeSetStorage } from '../utils/browserSafe';
import { loadCardDataMap } from '../utils/cardDataLoader';
import { useCanvasInteraction } from '../hooks/useCanvasInteraction';
import { useMobile } from '../hooks/useMobile';
import { extractArtworkDataUrlFromImage, STANDARD_CARD, PENDULUM_CARD } from '../utils/recognition';
import { saveHistory, saveYdkHistory, updateHistory, getHistoryCount, MAX_HISTORY_ITEMS, DeckHistory } from '../utils/historyDb';
import { fetchApi, DECK_CODE_API_PATH, getCardImageUrl } from '../config';
import {
    extractHumanCorrections,
    trackTelemetryEvent,
    type TelemetryLocale,
} from '../utils/telemetry';
import { warmHoloCardImages } from './ui/HoloCard';
import { RecognizedCard } from '../types';
import type { SearchResult } from './ui/CardSearchPanel';
import type { ChangelogUpdateEntry } from './ui/Changelog';
import Header from './ui/Header';
import UploadArea from './ui/UploadArea';
import { useTranslation } from '@/app/i18n';
import {
    evaluateDeckDiagnostics,
    DeckRiskItem,
    MDM_YDK_SWAP_PASSWORDS,
    hasMdmSwapCandidatePassword,
    reconcileMdmYdkPasswords,
    rewriteMdmSwappedYdkText,
} from '../utils/deckDiagnostics';

import WelcomeModal from './ui/WelcomeModal';
import {
    WELCOME_STORAGE_KEY,
    UPDATE_NOTICE_STORAGE_KEY,
    CURRENT_UPDATE_NOTICE_VERSION,
} from './ui/UpdateNoticeModal';

const CardCanvas = dynamic(() => import('./ui/CardCanvas'), { ssr: false });
const Sidebar = dynamic(() => import('./ui/Sidebar'), { ssr: false });
const CardFloatingPreview = dynamic(() => import('./ui/CardFloatingPreview'), { ssr: false });
const FloatingToolbar = dynamic(() => import('./ui/FloatingToolbar'), { ssr: false });
const MobileCardDrawer = dynamic(() => import('./ui/MobileCardDrawer'), { ssr: false });
const HistoryDrawer = dynamic(() => import('./ui/HistoryDrawer'), { ssr: false });
const YdkCanvas = dynamic(() => import('./ui/YdkCanvas'), { ssr: false });
const UpdateNoticeModal = dynamic(() => import('./ui/UpdateNoticeModal'), { ssr: false });
const CropperModal = dynamic(() => import('./ui/CropperModal'), {
    ssr: false,
    loading: () => (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-(--background)">
            <div className="w-11 h-11 rounded-full border-3 border-(--card-border) border-t-(--primary) animate-spin" />
        </div>
    ),
});
const ShareModal = dynamic(() => import('./ui/ShareModal'), { ssr: false });
const DeckRiskModal = dynamic(() => import('./ui/DeckRiskModal'), { ssr: false });
const NonMdNoticeModal = dynamic(() => import('./ui/NonMdNoticeModal'), { ssr: false });

const loadImage = (file: File): Promise<HTMLImageElement> => {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = URL.createObjectURL(file);
    });
};

// 解析 YDK 文本（自动归一化前导零卡密，如 00423585 -> 423585）
const parseYdk = (text: string): { main: string[]; extra: string[] } => {
    const lines = text.split(/\r?\n/).map(l => l.trim());
    const main: string[] = [];
    const extra: string[] = [];
    let section: 'main' | 'extra' | 'side' | null = null;

    for (const line of lines) {
        if (line === '#main') { section = 'main'; continue; }
        if (line === '#extra') { section = 'extra'; continue; }
        if (line === '!side') { section = 'side'; continue; }
        if (section === 'side') continue; // 忽略 side deck
        const normPw = normalizeYdkPassword(line);
        if (normPw) {
            if (section === 'extra') extra.push(normPw);
            else if (section === 'main') main.push(normPw);
        }
    }
    return { main, extra };
};

// 检测文本是否为 YDK 格式
const isYdkText = (text: string): boolean => {
    return text.includes('#main') || text.includes('#extra');
};

interface DeckRecognizerProps {
    initialChangelogUpdates?: ChangelogUpdateEntry[];
}

export default function DeckRecognizer({ initialChangelogUpdates }: DeckRecognizerProps = {}) {
    const { t, locale } = useTranslation();
    const isMobile = useMobile();
    const recognition = useRecognition();
    const {
        isInitializing,
        initError,
        statusText,
        processingStage,
        recognizedCards,
        selectedCardIndex,
        selectedCardInfo,
        isDetailLoading,
        originalImage,
        modelDownloadProgress,
        autoCropPercent,
        lastRecognitionStats,
        processImage,
        selectCard,
        reprocessCard,
        handleSelectAltMatch,
        updateCardBox,
        setOriginalImage,
        setSelectedCardIndex,
        setSelectedCardInfo,
        setProcessingStage,
        resetState,
        waitForInit,
        clearInitError,
        cardInfoVersion
    } = recognition;

    const hasActiveCanvas = Boolean(originalImage || recognizedCards.length > 0);
    usePreventSwipeBack(isMobile && hasActiveCanvas);

    useEffect(() => {
        document.documentElement.dataset.fullscreenPane = '1';
        return () => {
            delete document.documentElement.dataset.fullscreenPane;
        };
    }, []);

    useEffect(() => {
        if (!hasActiveCanvas) {
            delete document.documentElement.dataset.canvasLock;
            return;
        }
        document.documentElement.dataset.canvasLock = '1';
        return () => {
            delete document.documentElement.dataset.canvasLock;
        };
    }, [hasActiveCanvas]);

    // New reference when cardInfoVersion bumps, so Sidebar/MobileCardDrawer re-render with localized names
    const recognizedCardsWithInfo = useMemo(() => [...recognizedCards], [recognizedCards, cardInfoVersion]);

    const [showCropper, setShowCropper] = useState(false);
    const [forcePendulumMode, setForcePendulumMode] = useState(false);
    const [selectedCardArtwork, setSelectedCardArtwork] = useState<string | null>(null);
    const [uploadedImage, setUploadedImage] = useState<HTMLImageElement | null>(null);
    const [appleTouch, setAppleTouch] = useState(false);
    const [isFloatingPreviewMode, setIsFloatingPreviewMode] = useState(true);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const handleSetFloatingPreviewMode = useCallback((enabled: boolean) => {
        setIsFloatingPreviewMode(enabled);
        safeSetStorage('getdeck-pc-preview-mode-v2', enabled ? 'floating' : 'sidebar');
    }, []);

    useEffect(() => {
        setAppleTouch(isAppleTouchDevice());
        const params = new URLSearchParams(window.location.search);
        const forceNotice = params.get('notice') === '1';
        const previewParam = params.get('preview');
        if (previewParam === 'floating') {
            setIsFloatingPreviewMode(true);
        } else if (previewParam === 'sidebar') {
            setIsFloatingPreviewMode(false);
        } else {
            const saved = safeGetStorage('getdeck-pc-preview-mode-v2');
            setIsFloatingPreviewMode(saved !== 'sidebar');
        }
        if (!safeGetStorage(WELCOME_STORAGE_KEY)) {
            setShowWelcome(true);
        }
        if (forceNotice || safeGetStorage(UPDATE_NOTICE_STORAGE_KEY) !== CURRENT_UPDATE_NOTICE_VERSION) {
            setShowUpdateNotice(true);
        }
    }, []);

    const preloadCropper = useCallback(() => {
        void import('./ui/CropperModal');
        void waitForInit({ silent: true }).catch(() => {});
    }, [waitForInit]);

    // 移动端抽屉状态
    const [showMobileDrawer, setShowMobileDrawer] = useState(false);
    const [mobileDrawerViewMode, setMobileDrawerViewMode] = useState<'list' | 'detail'>('list');
    const [mobileDrawerEntryPoint, setMobileDrawerEntryPoint] = useState<'canvas' | 'list'>('list');

    // 卡片列表滚动位置（提升到父组件以防止子组件卸载时丢失）
    const [sidebarScrollPosition, setSidebarScrollPosition] = useState(0);
    const [mobileDrawerScrollPosition, setMobileDrawerScrollPosition] = useState(0);

    // 卡组码相关状态
    const [isGeneratingDeckCode, setIsGeneratingDeckCode] = useState(false);
    const [isExportingYdk, setIsExportingYdk] = useState(false);
    const [ydkExported, setYdkExported] = useState(false);
    const [deckCodeModal, setDeckCodeModal] = useState<{ show: boolean; code?: string; error?: string; warning?: string }>({ show: false });
    const [deckCodeCopied, setDeckCodeCopied] = useState(false);
    const [showShareModal, setShowShareModal] = useState(false);
    const [showLowCountWarning, setShowLowCountWarning] = useState(false);
    const [dismissedNonMdImage, setDismissedNonMdImage] = useState<HTMLImageElement | null>(null);
    const [isCardPinned, setIsCardPinned] = useState(false);
    const [hoveredCanvasCardIndex, setHoveredCanvasCardIndex] = useState(-1);
    const isCardPinnedRef = useRef(false);
    const hoveredCanvasCardRef = useRef(-1);
    const selectedCardIndexRef = useRef(selectedCardIndex);
    selectedCardIndexRef.current = selectedCardIndex;
    const hoverReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [riskModal, setRiskModal] = useState<{
        open: boolean;
        mode: 'code' | 'share';
        risks: DeckRiskItem[];
    }>({ open: false, mode: 'code', risks: [] });

    // 数据来源类型
    const [sourceType, setSourceType] = useState<'image' | 'ydk'>('image');

    // 历史记录与示例体验状态
    const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
    const [showWelcome, setShowWelcome] = useState(false);
    const [showUpdateNotice, setShowUpdateNotice] = useState(false);
    const [delayingUpdateNotice, setDelayingUpdateNotice] = useState(false);
    const [historyCount, setHistoryCount] = useState(0);
    const [currentHistoryId, setCurrentHistoryId] = useState<string | null>(null);
    const [isSampleSession, setIsSampleSession] = useState(false);
    const [isLoadingSample, setIsLoadingSample] = useState(false);
    const [sampleToastState, setSampleToastState] = useState<'hidden' | 'visible' | 'fading'>('hidden');
    const reportedRecognitionTokenRef = useRef<number>(0);
    const reportedCorrectionsRef = useRef<Set<string>>(new Set());
    const isRestoredHistoryRef = useRef(false);
    const telemetryLocale: TelemetryLocale = locale === 'ja' ? 'ja' : locale === 'en' ? 'en' : 'zh';

    // 用户进入裁剪或 YDK 模式后，在后台静默预加载识别结果页 UI 分包
    useEffect(() => {
        if (!uploadedImage && sourceType !== 'ydk') return;
        void import('./ui/FloatingToolbar');
        if (sourceType === 'ydk') {
            void import('./ui/YdkCanvas');
        } else {
            void import('./ui/CardCanvas');
        }
        if (isMobile) {
            void import('./ui/MobileCardDrawer');
        } else {
            void import('./ui/Sidebar');
            void import('./ui/CardFloatingPreview');
        }
    }, [uploadedImage, sourceType, isMobile]);

    // PC 端后台空闲预热当前卡组所有唯一卡图，使侧栏模式与隐藏侧栏悬浮模式首次划过均 0ms 同步切图
    useEffect(() => {
        if (isMobile || processingStage !== 'done' || recognizedCards.length === 0) return;
        const urls: string[] = [];
        for (const card of recognizedCards) {
            const topName = card.matches?.[card.selectedMatchIndex]?.name;
            if (!topName) continue;
            const info = globalCardInfoCache[topName];
            if (info?.password && info.password > 0) {
                urls.push(getCardImageUrl(info.password, locale));
            }
        }
        return warmHoloCardImages(urls);
    }, [isMobile, processingStage, recognizedCards, cardInfoVersion, locale]);

    // 识别数量较少时的提示 (仅移动端)
    useEffect(() => {
        if (isMobile && processingStage === 'done' && sourceType === 'image' && recognizedCards.length < 20) {
            setShowLowCountWarning(true);
        }
    }, [isMobile, processingStage, sourceType, recognizedCards.length]);

    // Artwork 缓存（避免重复绘制 canvas）与图片 Blob URL 生命周期回收
    const artworkCacheRef = useRef<Map<string, string>>(new Map());
    const activeBlobUrlsRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        const nextUrls = new Set<string>();
        if (uploadedImage?.src?.startsWith('blob:')) nextUrls.add(uploadedImage.src);
        if (originalImage?.src?.startsWith('blob:')) nextUrls.add(originalImage.src);

        for (const oldUrl of activeBlobUrlsRef.current) {
            if (!nextUrls.has(oldUrl)) {
                URL.revokeObjectURL(oldUrl);
            }
        }
        activeBlobUrlsRef.current = nextUrls;
    }, [uploadedImage, originalImage]);

    useEffect(() => {
        const cache = artworkCacheRef.current;
        const blobUrls = activeBlobUrlsRef.current;
        return () => {
            cache.clear();
            for (const url of blobUrls) {
                URL.revokeObjectURL(url);
            }
            blobUrls.clear();
        };
    }, []);

    // 使用 ref 存储 processImage 的最新引用，解决闭包陷阱
    const processImageRef = useRef(processImage);
    useEffect(() => { processImageRef.current = processImage; }, [processImage]);

    // 获取卡片 artwork 的函数（带缓存）
    const getCardArtwork = useCallback((index: number): string | null => {
        if (index === selectedCardIndex) {
            return selectedCardArtwork;
        }
        if (!originalImage || index < 0 || index >= recognizedCards.length) {
            return null;
        }

        const card = recognizedCards[index];
        if (card.box.x1 === 0 && card.box.y1 === 0 && card.box.x2 === 0 && card.box.y2 === 0) return null;
        const currentMatch = card.matches[card.selectedMatchIndex];
        const isPendulum = currentMatch?.cardType === 'pendulum';

        // 生成缓存 key
        const cacheKey = `${index}-${card.box.x1}-${card.box.y1}-${card.box.x2}-${card.box.y2}-${isPendulum}`;

        // 检查缓存
        if (artworkCacheRef.current.has(cacheKey)) {
            return artworkCacheRef.current.get(cacheKey)!;
        }

        // 生成 artwork（9 参数 drawImage 直接裁剪目标小块，避免分配整张原图尺寸临时 Canvas）
        const cropConfig = isPendulum ? PENDULUM_CARD : STANDARD_CARD;
        const dataUrl = extractArtworkDataUrlFromImage(originalImage, card.box, cropConfig);

        // 存入缓存
        artworkCacheRef.current.set(cacheKey, dataUrl);

        return dataUrl;
    }, [originalImage, recognizedCards, selectedCardIndex, selectedCardArtwork]);

    const clearHoverReturnTimer = useCallback(() => {
        if (hoverReturnTimerRef.current !== null) {
            clearTimeout(hoverReturnTimerRef.current);
            hoverReturnTimerRef.current = null;
        }
    }, []);

    const resetHoverLockState = useCallback(() => {
        clearHoverReturnTimer();
        isCardPinnedRef.current = false;
        hoveredCanvasCardRef.current = -1;
        setIsCardPinned(false);
        setHoveredCanvasCardIndex(-1);
    }, [clearHoverReturnTimer]);

    useEffect(() => {
        return () => clearHoverReturnTimer();
    }, [clearHoverReturnTimer]);

    const scheduleHoverReturnToList = useCallback(
        (delayMs = 180) => {
            clearHoverReturnTimer();
            hoverReturnTimerRef.current = setTimeout(() => {
                hoverReturnTimerRef.current = null;
                if (!isCardPinnedRef.current && hoveredCanvasCardRef.current === -1) {
                    setSelectedCardIndex(-1);
                }
            }, delayMs);
        },
        [clearHoverReturnTimer, setSelectedCardIndex]
    );

    const updateArtworkPreview = useCallback((index: number, isPendulum: boolean) => {
        if (!originalImage || index === -1) return;
        const card = recognizedCards[index];
        if (!card) return;
        // Skip artwork for edited/added cards with no canvas position
        if (card.box.x1 === 0 && card.box.y1 === 0 && card.box.x2 === 0 && card.box.y2 === 0) {
            setSelectedCardArtwork(null);
            return;
        }

        const cacheKey = `${index}-${card.box.x1}-${card.box.y1}-${card.box.x2}-${card.box.y2}-${isPendulum}`;
        const cached = artworkCacheRef.current.get(cacheKey);
        if (cached) {
            setSelectedCardArtwork(cached);
            return;
        }

        const cropConfig = isPendulum ? PENDULUM_CARD : STANDARD_CARD;
        const dataUrl = extractArtworkDataUrlFromImage(originalImage, card.box, cropConfig);
        artworkCacheRef.current.set(cacheKey, dataUrl);
        setSelectedCardArtwork(dataUrl);
    }, [originalImage, recognizedCards]);

    const activateCardDetail = useCallback(
        (index: number) => {
            const card = recognizedCards[index];
            if (!card) return;
            const currentMatch = card.matches[card.selectedMatchIndex];
            const isPendulumMatch = currentMatch?.cardType === 'pendulum';
            setForcePendulumMode(isPendulumMatch);
            updateArtworkPreview(index, isPendulumMatch);
            void selectCard(index);
        },
        [recognizedCards, selectCard, updateArtworkPreview]
    );

    const handleCanvasCardHover = useCallback(
        (index: number) => {
            if (isMobile || processingStage !== 'done') return;
            hoveredCanvasCardRef.current = index;
            setHoveredCanvasCardIndex(index);

            if (index !== -1) {
                clearHoverReturnTimer();
                if (!isCardPinnedRef.current && selectedCardIndexRef.current !== index) {
                    activateCardDetail(index);
                }
            } else if (!isCardPinnedRef.current && selectedCardIndexRef.current !== -1) {
                scheduleHoverReturnToList(isFloatingPreviewMode ? 110 : 180);
            }
        },
        [isMobile, processingStage, isFloatingPreviewMode, clearHoverReturnTimer, activateCardDetail, scheduleHoverReturnToList]
    );

    const handleCanvasCardClick = useCallback(
        (index: number) => {
            clearHoverReturnTimer();
            if (index === -1) {
                isCardPinnedRef.current = false;
                setIsCardPinned(false);
                setSelectedCardIndex(-1);
                if (isMobile) {
                    setShowMobileDrawer(false);
                }
                return;
            }

            if (isMobile) {
                activateCardDetail(index);
                if (!showMobileDrawer) {
                    setMobileDrawerViewMode('detail');
                    setMobileDrawerEntryPoint('canvas');
                    setShowMobileDrawer(true);
                }
                return;
            }

            // PC 端：已锁定在当前卡时再次点击同一张卡 -> 解锁回到自由悬浮模式；否则锁定到点击的卡片
            if (isCardPinnedRef.current && selectedCardIndexRef.current === index) {
                isCardPinnedRef.current = false;
                setIsCardPinned(false);
                if (hoveredCanvasCardRef.current === -1) {
                    scheduleHoverReturnToList(180);
                }
            } else {
                isCardPinnedRef.current = true;
                setIsCardPinned(true);
                activateCardDetail(index);
            }
        },
        [
            clearHoverReturnTimer,
            setSelectedCardIndex,
            isMobile,
            activateCardDetail,
            showMobileDrawer,
            scheduleHoverReturnToList,
        ]
    );

    const handleSidebarMouseEnter = useCallback(() => {
        if (!isFloatingPreviewMode || isCardPinnedRef.current) return;
        clearHoverReturnTimer();
        hoveredCanvasCardRef.current = -1;
        setHoveredCanvasCardIndex(-1);
        if (selectedCardIndexRef.current !== -1) {
            setSelectedCardIndex(-1);
        }
    }, [isFloatingPreviewMode, clearHoverReturnTimer, setSelectedCardIndex]);

    const handlePinCurrentCard = useCallback(() => {
        clearHoverReturnTimer();
        isCardPinnedRef.current = true;
        setIsCardPinned(true);
    }, [clearHoverReturnTimer]);

    const handleTogglePin = useCallback(() => {
        clearHoverReturnTimer();
        const nextPinned = !isCardPinnedRef.current;
        isCardPinnedRef.current = nextPinned;
        setIsCardPinned(nextPinned);
        if (!nextPinned && hoveredCanvasCardRef.current === -1) {
            scheduleHoverReturnToList(180);
        }
    }, [clearHoverReturnTimer, scheduleHoverReturnToList]);

    const canvasInteraction = useCanvasInteraction({
        originalImage,
        recognizedCards,
        selectedCardIndex,
        enableHover: !isMobile,
        onHoverCard: handleCanvasCardHover,
        onSelectCard: handleCanvasCardClick,
    });

    const {
        canvasRef,
        containerRef,
        handleMouseDown,
        handleMouseMove,
        handleMouseUp,
        handleMouseLeave,
    } = canvasInteraction;

    const continueWithUploadedImage = useCallback(async (img: HTMLImageElement) => {
        try {
            await waitForInit();
            void processImageRef.current(img);
        } catch (error) {
            // initError state drives the recovery UI overlay (Retry / Choose Another Image) so we never show a blank screen.
            console.error('模型初始化失败:', error);
        }
    }, [waitForInit]);

    const handleFile = useCallback(async (file: File) => {
        let img: HTMLImageElement;
        try {
            img = await loadImage(file);
        } catch (error) {
            console.error('图片加载失败:', error);
            setDeckCodeModal({ show: true, error: t('recognition.imageDecodeFailed') });
            return;
        }

        artworkCacheRef.current.clear();
        resetHoverLockState();
        resetState();
        clearInitError();
        setOriginalImage(null);
        setShowCropper(false);
        setIsSampleSession(false);
        setSampleToastState('hidden');
        isRestoredHistoryRef.current = false;
        reportedCorrectionsRef.current.clear();
        setSourceType('image');
        setForcePendulumMode(false);
        setSelectedCardArtwork(null);
        setShowMobileDrawer(false);
        setShowLowCountWarning(false);
        setMobileDrawerViewMode('list');
        setMobileDrawerEntryPoint('list');
        setCurrentHistoryId(null);
        setDeckCodeModal({ show: false }); // 重置卡组码状态，避免新图片使用旧卡组码

        // 清除 URL 中的 hash
        if (window.location.hash) {
            history.replaceState(null, '', window.location.pathname);
        }

        setUploadedImage(img);
        await continueWithUploadedImage(img);
    }, [resetHoverLockState, resetState, clearInitError, setOriginalImage, continueWithUploadedImage, t]);

    const handleTrySample = useCallback(async () => {
        if (isLoadingSample) return;
        setIsLoadingSample(true);
        try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = reject;
                el.src = '/sample-deck.jpg';
            });

            artworkCacheRef.current.clear();
            resetHoverLockState();
            resetState();
            clearInitError();
            setOriginalImage(null);
            setIsSampleSession(true);
            setSampleToastState('hidden');
            setShowCropper(false);
            setSourceType('image');
            setForcePendulumMode(false);
            setSelectedCardArtwork(null);
            setShowMobileDrawer(false);
            setShowLowCountWarning(false);
            setMobileDrawerViewMode('list');
            setMobileDrawerEntryPoint('list');
            setCurrentHistoryId(null);
            setDeckCodeModal({ show: false });

            if (window.location.hash) {
                history.replaceState(null, '', window.location.pathname);
            }

            setUploadedImage(img);
            await continueWithUploadedImage(img);
        } catch (error) {
            console.error('示例截图加载失败:', error);
            setDeckCodeModal({ show: true, error: t('recognition.imageDecodeFailed') });
        } finally {
            setIsLoadingSample(false);
        }
    }, [isLoadingSample, resetHoverLockState, resetState, clearInitError, setOriginalImage, continueWithUploadedImage, t]);

    // 处理 YDK 导入
    const handleYdkImport = useCallback(async (ydkText: string, fileName?: string) => {
        resetHoverLockState();
        resetState();
        setShowWelcome(false);
        setShowUpdateNotice(false);
        setIsSampleSession(false);
        setSampleToastState('hidden');
        isRestoredHistoryRef.current = false;
        reportedCorrectionsRef.current.clear();
        setSourceType('ydk');
        setForcePendulumMode(false);
        setSelectedCardArtwork(null);
        setCurrentHistoryId(null);
        setUploadedImage(null);
        setProcessingStage('identifying');

        try {
            const { main: rawMain, extra } = parseYdk(ydkText);
            if (rawMain.length === 0 && extra.length === 0) {
                setProcessingStage('idle');
                return;
            }

            const passwordsToFetch = hasMdmSwapCandidatePassword(rawMain)
                ? [...rawMain, ...extra, ...MDM_YDK_SWAP_PASSWORDS]
                : [...rawMain, ...extra];

            // Batch fetch by passwords
            const resultMap = await fetchCardInfoByPasswords(passwordsToFetch, locale);

            const { main, swapped: mdmSwapped } = reconcileMdmYdkPasswords(rawMain, resultMap, {
                rawYdkText: ydkText,
                fileName,
            });
            const allPasswords = [...main, ...extra];
            const historyYdkText = mdmSwapped ? rewriteMdmSwappedYdkText(ydkText) : ydkText;

            // Also load card_data.json map to get proper zh names
            const cardDataMap = await loadCardDataMap();
            const cardDataByPassword = new Map<number, { id: number; name: string }>();

            for (const [pw, info] of resultMap) {
                const cdEntry = cardDataMap.get(info.konamiId);
                if (cdEntry) {
                    // Override zh name with card_data.json name
                    info.name = cdEntry.name;
                    info.cardInfo.name.zh = cdEntry.name;
                    globalCardInfoCache[cdEntry.name] = info.cardInfo;
                    cardDataByPassword.set(Number(pw), cdEntry);
                } else {
                    globalCardInfoCache[info.name] = info.cardInfo;
                }
            }

            const buildCard = (pw: string, idx: number): RecognizedCard | null => {
                const info = resultMap.get(pw);
                if (!info) return null;
                const cdEntry = cardDataByPassword.get(Number(pw));
                return {
                    box: { x1: 0, y1: 0, x2: 0, y2: 0, conf: 1 },
                    index: idx,
                    matches: [{
                        id: cdEntry?.id || info.konamiId,
                        name: cdEntry?.name || info.name,
                        distance: 0,
                        cardType: 'standard',
                        dbHash: ''
                    }],
                    selectedMatchIndex: 0,
                    hashStandard: '',
                    hashPendulum: ''
                };
            };

            let idx = 0;
            const cards: RecognizedCard[] = [];
            for (const pw of allPasswords) {
                const card = buildCard(pw, idx);
                if (card) {
                    cards.push(card);
                    idx++;
                }
            }

            recognition.setRecognizedCards(cards);
            setProcessingStage('done');

            if (cards.length > 0) {
                trackTelemetryEvent({
                    type: 'ydk_import',
                    device: isMobile ? 'mobile' : 'desktop',
                    previewMode: isFloatingPreviewMode ? 'floating' : 'sidebar',
                    locale: telemetryLocale,
                });
            }

            // 保存历史记录
            if (cards.length > 0) {
                saveYdkHistory(historyYdkText, cards)
                    .then((history) => {
                        setCurrentHistoryId(history.id);
                        setHistoryCount((prev) => Math.min(MAX_HISTORY_ITEMS, prev + 1));
                    })
                    .catch(console.error);
            }

            // 移动端自动打开抽屉
            if (isMobile && cards.length > 0) {
                setShowMobileDrawer(true);
                setMobileDrawerViewMode('list');
                setMobileDrawerEntryPoint('list');
            }
        } catch (error) {
            console.error('YDK 导入失败:', error);
            setProcessingStage('idle');
        }
    }, [
        resetHoverLockState,
        resetState,
        setProcessingStage,
        recognition,
        isMobile,
        isFloatingPreviewMode,
        telemetryLocale,
        locale,
    ]);

    useEffect(() => {
        const handlePaste = (e: ClipboardEvent) => {
            // 先检查文本是否为 YDK
            const text = e.clipboardData?.getData('text/plain');
            if (text && isYdkText(text)) {
                e.preventDefault();
                handleYdkImport(text);
                return;
            }

            // 否则检查图片
            const items = e.clipboardData?.items;
            if (!items) return;
            for (const item of items) {
                if (item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) {
                        setSourceType('image');
                        handleFile(file);
                    }
                    break;
                }
            }
        };
        window.addEventListener('paste', handlePaste);
        return () => window.removeEventListener('paste', handlePaste);
    }, [handleFile, handleYdkImport]);

    // 加载历史记录数量
    useEffect(() => {
        getHistoryCount().then(setHistoryCount).catch(console.error);
    }, []);

    // 示例卡组识别完成后展示极简提示，几秒后或任意交互后自动淡出
    useEffect(() => {
        if (isSampleSession && processingStage === 'done' && recognizedCards.length > 0) {
            setSampleToastState('visible');
        }
    }, [isSampleSession, processingStage, recognizedCards.length]);

    useEffect(() => {
        if (sampleToastState !== 'visible') return;
        let fadeTimer: ReturnType<typeof setTimeout> | null = null;
        let hideTimer: ReturnType<typeof setTimeout> | null = null;
        let armed = false;

        const dismiss = () => {
            setSampleToastState((prev) => (prev === 'visible' ? 'fading' : prev));
            hideTimer = setTimeout(() => {
                setSampleToastState('hidden');
            }, 300);
        };

        const armTimer = setTimeout(() => {
            armed = true;
        }, 200);
        fadeTimer = setTimeout(dismiss, 2800);

        const onInteract = () => {
            if (!armed) return;
            if (fadeTimer) clearTimeout(fadeTimer);
            dismiss();
        };

        window.addEventListener('pointerdown', onInteract, { passive: true });
        window.addEventListener('wheel', onInteract, { passive: true });
        window.addEventListener('keydown', onInteract);

        return () => {
            clearTimeout(armTimer);
            if (fadeTimer) clearTimeout(fadeTimer);
            if (hideTimer) clearTimeout(hideTimer);
            window.removeEventListener('pointerdown', onInteract);
            window.removeEventListener('wheel', onInteract);
            window.removeEventListener('keydown', onInteract);
        };
    }, [sampleToastState]);

    // 识别完成后自动保存历史（示例卡组不写入用户本地历史记录）
    useEffect(() => {
        if (processingStage === 'done' && originalImage && recognizedCards.length > 0 && !currentHistoryId && !isSampleSession) {
            saveHistory(originalImage, recognizedCards)
                .then((history) => {
                    setCurrentHistoryId(history.id);
                    setHistoryCount((prev) => Math.min(MAX_HISTORY_ITEMS, prev + 1));
                })
                .catch(console.error);
        }
    }, [processingStage, originalImage, recognizedCards, currentHistoryId, isSampleSession]);

    // 加载历史记录
    const handleLoadHistory = useCallback((image: HTMLImageElement | null, history: DeckHistory) => {
        resetHoverLockState();
        resetState();
        setShowWelcome(false);
        setShowUpdateNotice(false);
        setIsSampleSession(false);
        setSampleToastState('hidden');
        isRestoredHistoryRef.current = true;
        reportedCorrectionsRef.current.clear();
        setForcePendulumMode(false);
        setSelectedCardArtwork(null);
        setShowMobileDrawer(false);
        setMobileDrawerViewMode('list');
        setMobileDrawerEntryPoint('list');
        setCurrentHistoryId(history.id);

        if (history.sourceType === 'ydk') {
            // YDK 模式
            setSourceType('ydk');
            setUploadedImage(null);
            setOriginalImage(null);
        } else {
            // 图片模式（从历史记录恢复时不再重复弹出非 MD 截图初次识别提示）
            setSourceType('image');
            setDismissedNonMdImage(image);
            setUploadedImage(image);
            setOriginalImage(image);
        }

        // 恢复识别结果
        recognition.setRecognizedCards(history.recognizedCards);

        // 设置处理阶段为完成
        setProcessingStage('done');

        // 如果有卡组码，保存到状态
        if (history.deckCode) {
            setDeckCodeModal({ show: false, code: history.deckCode });
        }
    }, [resetHoverLockState, resetState, setOriginalImage, recognition, setProcessingStage]);

    // 全局拖拽支持
    const [isDragOver, setIsDragOver] = useState(false);

    useEffect(() => {
        const handleDragOver = (e: DragEvent) => {
            e.preventDefault();
            if (e.dataTransfer?.types.includes('Files')) {
                setIsDragOver(true);
            }
        };

        const handleDragLeave = (e: DragEvent) => {
            e.preventDefault();
            if (e.relatedTarget === null) {
                setIsDragOver(false);
            }
        };

        const handleDrop = (e: DragEvent) => {
            e.preventDefault();
            setIsDragOver(false);
            const file = e.dataTransfer?.files[0];
            if (!file) return;
            if (file.name.toLowerCase().endsWith('.ydk')) {
                void file.text().then((text) => handleYdkImport(text, file.name));
                return;
            }
            if (file.type.startsWith('image/')) {
                handleFile(file);
            }
        };

        window.addEventListener('dragover', handleDragOver);
        window.addEventListener('dragleave', handleDragLeave);
        window.addEventListener('drop', handleDrop);

        return () => {
            window.removeEventListener('dragover', handleDragOver);
            window.removeEventListener('dragleave', handleDragLeave);
            window.removeEventListener('drop', handleDrop);
        };
    }, [handleFile, handleYdkImport]);

    const handleCardSelect = useCallback(async (index: number, _fromList?: boolean) => {
        clearHoverReturnTimer();
        if (index === -1) {
            isCardPinnedRef.current = false;
            setIsCardPinned(false);
            setSelectedCardIndex(-1);
            return;
        }
        if (!isMobile) {
            isCardPinnedRef.current = true;
            setIsCardPinned(true);
        }
        activateCardDetail(index);
    }, [clearHoverReturnTimer, setSelectedCardIndex, isMobile, activateCardDetail]);

    // 从画布点击卡片时调用
    const handleCardSelectFromCanvas = useCallback(async (index: number) => {
        handleCanvasCardClick(index);
    }, [handleCanvasCardClick]);

    const deckDiagnostics = useMemo(() => {
        if (processingStage !== 'done' || recognizedCards.length === 0) {
            return undefined;
        }
        return evaluateDeckDiagnostics(recognizedCards, globalCardInfoCache, {
            sourceType,
            locale,
        });
    }, [processingStage, recognizedCards, cardInfoVersion, sourceType, locale]);

    // 异步上报匿名本地识别统计（仅真实用户新上传截图触发一次，示例与历史恢复不触发）
    useEffect(() => {
        if (
            isSampleSession ||
            isRestoredHistoryRef.current ||
            sourceType !== 'image' ||
            processingStage !== 'done' ||
            !lastRecognitionStats ||
            !deckDiagnostics
        ) {
            return;
        }
        if (reportedRecognitionTokenRef.current === lastRecognitionStats.token) {
            return;
        }
        reportedRecognitionTokenRef.current = lastRecognitionStats.token;
        trackTelemetryEvent({
            type: 'recognize_done',
            durationMs: lastRecognitionStats.durationMs,
            isNonMd: deckDiagnostics.risks.some((r) => r.category === 'non_md_screenshot'),
            isManualCrop: lastRecognitionStats.isManualCrop,
            device: isMobile ? 'mobile' : 'desktop',
            previewMode: isFloatingPreviewMode ? 'floating' : 'sidebar',
            locale: telemetryLocale,
        });
    }, [
        isSampleSession,
        sourceType,
        processingStage,
        lastRecognitionStats,
        deckDiagnostics,
        isMobile,
        isFloatingPreviewMode,
        telemetryLocale,
    ]);

    const hasManualEdits = useMemo(
        () => recognizedCards.some((c) => c.isEdited),
        [recognizedCards]
    );

    const showNonMdNotice = Boolean(
        sourceType === 'image' &&
            processingStage === 'done' &&
            originalImage &&
            !isSampleSession &&
            !hasManualEdits &&
            !showCropper &&
            !showLowCountWarning &&
            !showWelcome &&
            !showUpdateNotice &&
            !riskModal.open &&
            dismissedNonMdImage !== originalImage &&
            deckDiagnostics?.risks.some((r) => r.category === 'non_md_screenshot')
    );

    // PC端方向键切换卡片
    useEffect(() => {
        if (isMobile) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            // 只在有选中卡片且有识别结果时处理
            if (selectedCardIndex === -1 || recognizedCards.length === 0) return;

            // 输入框聚焦或任意模态弹窗开启时不劫持方向键（避免搜索换卡时按方向键误切选中卡片）
            const target = e.target as HTMLElement | null;
            if (
                target &&
                (target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.tagName === 'SELECT' ||
                    target.isContentEditable)
            ) {
                return;
            }
            if (
                showCropper ||
                showShareModal ||
                deckCodeModal.show ||
                riskModal.open ||
                showHistoryDrawer ||
                showWelcome ||
                showUpdateNotice ||
                showNonMdNotice
            ) {
                return;
            }

            if (e.key === 'Escape') {
                e.preventDefault();
                clearHoverReturnTimer();
                isCardPinnedRef.current = false;
                setIsCardPinned(false);
                setSelectedCardIndex(-1);
                return;
            }

            // 检查是否是方向键
            if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;

            e.preventDefault();

            const currentCard = recognizedCards[selectedCardIndex];
            if (currentCard.box.x1 === 0 && currentCard.box.y1 === 0 && currentCard.box.x2 === 0 && currentCard.box.y2 === 0) return;
            const currentCenterX = (currentCard.box.x1 + currentCard.box.x2) / 2;
            const currentCenterY = (currentCard.box.y1 + currentCard.box.y2) / 2;
            const cardHeight = currentCard.box.y2 - currentCard.box.y1;

            let bestIndex = -1;
            let bestScore = Infinity;

            // 用于左右换行：先找最近的行，再在该行中找目标
            let nextRowY = Infinity;  // 下一行的 Y 坐标
            let prevRowY = -Infinity; // 上一行的 Y 坐标

            const isZeroBox = (b: typeof currentCard.box) => b.x1 === 0 && b.y1 === 0 && b.x2 === 0 && b.y2 === 0;

            // 第一遍：找到最近的下一行和上一行的 Y 坐标
            recognizedCards.forEach((card, index) => {
                if (index === selectedCardIndex || isZeroBox(card.box)) return;
                const centerY = (card.box.y1 + card.box.y2) / 2;
                const dy = centerY - currentCenterY;

                // 下一行：Y 坐标比当前大，但要找最近的
                if (dy > cardHeight * 0.5 && centerY < nextRowY) {
                    nextRowY = centerY;
                }
                // 上一行：Y 坐标比当前小，但要找最近的
                if (dy < -cardHeight * 0.5 && centerY > prevRowY) {
                    prevRowY = centerY;
                }
            });

            recognizedCards.forEach((card, index) => {
                if (index === selectedCardIndex || isZeroBox(card.box)) return;

                const centerX = (card.box.x1 + card.box.x2) / 2;
                const centerY = (card.box.y1 + card.box.y2) / 2;
                const dx = centerX - currentCenterX;
                const dy = centerY - currentCenterY;

                let isValidDirection = false;
                let score = Infinity;

                switch (e.key) {
                    case 'ArrowUp':
                        // 向上：目标卡片中心在当前卡片上方
                        if (dy < -10) {
                            isValidDirection = true;
                            // 优先选择正上方的，横向偏移作为惩罚
                            score = Math.abs(dy) + Math.abs(dx) * 2;
                        }
                        break;
                    case 'ArrowDown':
                        // 向下：目标卡片中心在当前卡片下方
                        if (dy > 10) {
                            isValidDirection = true;
                            score = Math.abs(dy) + Math.abs(dx) * 2;
                        }
                        break;
                    case 'ArrowLeft':
                        // 向左：目标卡片中心在当前卡片左侧（同行）
                        if (dx < -10 && Math.abs(dy) < cardHeight * 0.5) {
                            isValidDirection = true;
                            score = Math.abs(dx) + Math.abs(dy) * 2;
                        }
                        // 换行备选：上一行最右边的卡片
                        else if (prevRowY > -Infinity && Math.abs(centerY - prevRowY) < cardHeight * 0.5) {
                            // 在上一行中，选择最右边的
                            isValidDirection = true;
                            score = 100000 - centerX; // 大基数确保换行优先级低于同行，centerX 越大分数越小
                        }
                        break;
                    case 'ArrowRight':
                        // 向右：目标卡片中心在当前卡片右侧（同行）
                        if (dx > 10 && Math.abs(dy) < cardHeight * 0.5) {
                            isValidDirection = true;
                            score = Math.abs(dx) + Math.abs(dy) * 2;
                        }
                        // 换行备选：下一行最左边的卡片
                        else if (nextRowY < Infinity && Math.abs(centerY - nextRowY) < cardHeight * 0.5) {
                            // 在下一行中，选择最左边的
                            isValidDirection = true;
                            score = 100000 + centerX; // 大基数确保换行优先级低于同行，centerX 越小分数越小
                        }
                        break;
                }

                if (isValidDirection && score < bestScore) {
                    bestScore = score;
                    bestIndex = index;
                }
            });

            if (bestIndex !== -1) {
                handleCardSelect(bestIndex);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        isMobile,
        selectedCardIndex,
        recognizedCards,
        handleCardSelect,
        showCropper,
        showShareModal,
        deckCodeModal.show,
        riskModal.open,
        showHistoryDrawer,
        showWelcome,
        showUpdateNotice,
        showNonMdNotice,
        clearHoverReturnTimer,
        setSelectedCardIndex,
    ]);

    const commitManualDeckChange = useCallback(
        (nextCards: RecognizedCard[]) => {
            setDeckCodeModal((prev) => (prev.code ? { ...prev, code: undefined } : prev));
            if (currentHistoryId && !isSampleSession) {
                void updateHistory(currentHistoryId, {
                    recognizedCards: nextCards,
                    deckCode: undefined,
                }).catch(() => {});
            }
        },
        [currentHistoryId, isSampleSession]
    );

    const toggleCardMode = useCallback(() => {
        if (selectedCardIndex === -1) return;
        const newMode = !forcePendulumMode;
        setForcePendulumMode(newMode);
        updateArtworkPreview(selectedCardIndex, newMode);
        void reprocessCard(selectedCardIndex, newMode).then((nextCards) => {
            if (nextCards) commitManualDeckChange(nextCards);
        });
    }, [selectedCardIndex, forcePendulumMode, updateArtworkPreview, reprocessCard, commitManualDeckChange]);

    const handleAltMatchSelect = useCallback((matchIndex: number) => {
        if (selectedCardIndex === -1) return;
        const card = recognizedCards[selectedCardIndex];
        const newMatch = card.matches[matchIndex];
        const isPendulum = newMatch.cardType === 'pendulum';
        setForcePendulumMode(isPendulum);
        updateArtworkPreview(selectedCardIndex, isPendulum);
        const nextCards = handleSelectAltMatch(matchIndex);
        if (nextCards) commitManualDeckChange(nextCards);
    }, [selectedCardIndex, recognizedCards, handleSelectAltMatch, updateArtworkPreview, commitManualDeckChange]);

    const handleMoveCardBox = useCallback((direction: 'up' | 'down' | 'left' | 'right') => {
        if (selectedCardIndex === -1 || !recognizedCards[selectedCardIndex]) return;

        const card = recognizedCards[selectedCardIndex];
        const { box } = card;
        const step = 1;

        const newBox = { ...box };
        switch (direction) {
            case 'up':
                newBox.y1 -= step;
                newBox.y2 -= step;
                break;
            case 'down':
                newBox.y1 += step;
                newBox.y2 += step;
                break;
            case 'left':
                newBox.x1 -= step;
                newBox.x2 -= step;
                break;
            case 'right':
                newBox.x1 += step;
                newBox.x2 += step;
                break;
        }

        // 先更新 box，然后基于新 box 更新预览和重新识别
        updateCardBox(selectedCardIndex, newBox);

        // 直接使用新 box 更新预览
        if (originalImage) {
            const cropConfig = forcePendulumMode ? PENDULUM_CARD : STANDARD_CARD;
            setSelectedCardArtwork(extractArtworkDataUrlFromImage(originalImage, newBox, cropConfig));
        }

        void reprocessCard(selectedCardIndex, forcePendulumMode, newBox).then((nextCards) => {
            if (nextCards) commitManualDeckChange(nextCards);
        });
    }, [selectedCardIndex, recognizedCards, updateCardBox, originalImage, forcePendulumMode, reprocessCard, commitManualDeckChange]);

    // Deck editing handlers
    const handleReplaceCard = useCallback((cardIndex: number, searchResult: SearchResult) => {
        if (!recognizedCards[cardIndex]) return;
        const { name, konamiId, cardInfo } = buildCardInfoFromYgocdb(searchResult, searchResult.id);
        globalCardInfoCache[name] = cardInfo;
        const nextCards = recognizedCards.map((c, idx) =>
            idx === cardIndex
                ? {
                      ...c,
                      initialCid: c.initialCid ?? c.matches[c.selectedMatchIndex]?.id,
                      matches: [{ id: konamiId, name, distance: 0, cardType: 'standard' as const, dbHash: '' }],
                      selectedMatchIndex: 0,
                      isEdited: true,
                      correctionVia: 'replace' as const,
                  }
                : c
        );
        recognition.setRecognizedCards(nextCards);
        setSelectedCardInfo(cardInfo);
        commitManualDeckChange(nextCards);
    }, [recognizedCards, recognition, setSelectedCardInfo, commitManualDeckChange]);

    const handleDeleteCard = useCallback((cardIndex: number) => {
        const nextCards = recognizedCards.filter((_, i) => i !== cardIndex).map((c, i) => ({ ...c, index: i }));
        recognition.setRecognizedCards(nextCards);
        resetHoverLockState();
        setSelectedCardIndex(-1);
        commitManualDeckChange(nextCards);
    }, [recognizedCards, recognition, resetHoverLockState, setSelectedCardIndex, commitManualDeckChange]);

    const handleDuplicateCard = useCallback((cardIndex: number) => {
        const source = recognizedCards[cardIndex];
        if (!source) return;
        const copy: RecognizedCard = {
            ...source,
            box: { x1: 0, y1: 0, x2: 0, y2: 0, conf: 0 },
            index: 0,
            isEdited: true,
            initialCid: undefined,
            correctionVia: undefined,
        };
        const nextCards = [
            ...recognizedCards.slice(0, cardIndex + 1),
            copy,
            ...recognizedCards.slice(cardIndex + 1),
        ].map((c, i) => ({ ...c, index: i }));
        recognition.setRecognizedCards(nextCards);
        setSelectedCardIndex(cardIndex + 1);
        commitManualDeckChange(nextCards);
    }, [recognizedCards, recognition, setSelectedCardIndex, commitManualDeckChange]);

    const handleAddCard = useCallback((searchResult: SearchResult) => {
        const { name, konamiId, cardInfo } = buildCardInfoFromYgocdb(searchResult, searchResult.id);
        const newCard: RecognizedCard = {
            box: { x1: 0, y1: 0, x2: 0, y2: 0, conf: 0 },
            index: recognizedCards.length,
            matches: [{ id: konamiId, name, distance: 0, cardType: 'standard', dbHash: '' }],
            selectedMatchIndex: 0,
            hashStandard: '',
            hashPendulum: '',
            isEdited: true,
        };
        globalCardInfoCache[name] = cardInfo;
        const nextCards = [...recognizedCards, newCard];
        recognition.setRecognizedCards(nextCards);
        commitManualDeckChange(nextCards);
    }, [recognizedCards, recognition, commitManualDeckChange]);

    const ensureAllCardInfoLoaded = useCallback(async () => {
        const missingEntries: { id: number; name: string }[] = [];
        for (const c of recognizedCards) {
            const m = c.matches[c.selectedMatchIndex];
            if (m && !globalCardInfoCache[m.name]) {
                missingEntries.push({ id: m.id, name: m.name });
            }
        }
        if (missingEntries.length > 0) {
            await fetchCardInfoBatch(missingEntries, locale);
        }
    }, [recognizedCards, locale]);

    const executeDeckCodeRequest = useCallback(async (mode: 'code' | 'share') => {
        if (isGeneratingDeckCode) return;
        setIsGeneratingDeckCode(true);

        try {
            await ensureAllCardInfoLoaded();

            const deck: { monsters: string[]; spells: string[]; traps: string[]; extra: string[] } = {
                monsters: [], spells: [], traps: [], extra: []
            };

            recognizedCards.forEach(card => {
                const match = card.matches[card.selectedMatchIndex];
                if (!match) return;
                const cid = String(match.id);
                const cardInfo = globalCardInfoCache[match.name];

                if (isExtraDeck(cardInfo)) {
                    deck.extra.push(cid);
                } else if (cardInfo?.card_type === 'Spell') {
                    deck.spells.push(cid);
                } else if (cardInfo?.card_type === 'Trap') {
                    deck.traps.push(cid);
                } else {
                    deck.monsters.push(cid);
                }
            });

            const mainDeckCount = deck.monsters.length + deck.spells.length + deck.traps.length;
            const mainDeckWarning = mainDeckCount < 40;

            const entry = isSampleSession ? 'other' : sourceType === 'ydk' ? 'ydk' : 'image';
            const edited = !isSampleSession && hasManualEdits;

            const response = await fetchApi(DECK_CODE_API_PATH, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ deck, entry, edited })
            });
            const data = await response.json();

            if (data.error) {
                setRiskModal(prev => ({ ...prev, open: false }));
                setDeckCodeModal({ show: true, error: data.error });
            } else if (data.deck_code) {
                if (!isSampleSession) {
                    const corrections =
                        sourceType === 'image' && !isRestoredHistoryRef.current
                            ? extractHumanCorrections(recognizedCards, reportedCorrectionsRef.current)
                            : [];
                    trackTelemetryEvent({
                        type: mode === 'share' ? 'export_share' : 'export_code',
                        ...(corrections.length > 0 ? { corrections } : {}),
                    });
                }
                setRiskModal(prev => ({ ...prev, open: false }));
                if (mode === 'share') {
                    setDeckCodeModal({ show: false, code: data.deck_code, warning: mainDeckWarning ? t('deckCodeModal.mainDeckTooFew') : undefined });
                    setShowShareModal(true);
                } else {
                    setDeckCodeModal({ show: true, code: data.deck_code, warning: mainDeckWarning ? t('deckCodeModal.mainDeckTooFew') : undefined });
                }
                if (currentHistoryId) {
                    updateHistory(currentHistoryId, { deckCode: data.deck_code }).catch(console.error);
                }
            } else {
                setRiskModal(prev => ({ ...prev, open: false }));
                setDeckCodeModal({ show: true, error: t('deckCodeModal.unknownError') });
            }
        } catch (error) {
            console.error('Failed to generate deck code:', error);
            setRiskModal(prev => ({ ...prev, open: false }));
            setDeckCodeModal({ show: true, error: t('deckCodeModal.networkError') });
        } finally {
            setIsGeneratingDeckCode(false);
        }
    }, [
        recognizedCards,
        isGeneratingDeckCode,
        currentHistoryId,
        ensureAllCardInfoLoaded,
        t,
        isSampleSession,
        sourceType,
        hasManualEdits,
    ]);

    // 生成卡组码（若命中启发式风险则先弹分条风险提示，用户可继续生成或返回核对）
    const handleGenerateDeckCode = useCallback(async () => {
        if (isGeneratingDeckCode) return;
        await ensureAllCardInfoLoaded();
        const fresh = evaluateDeckDiagnostics(recognizedCards, globalCardInfoCache, {
            sourceType,
            locale,
        });
        if (fresh.risks.length > 0) {
            setRiskModal({ open: true, mode: 'code', risks: fresh.risks });
            return;
        }
        await executeDeckCodeRequest('code');
    }, [isGeneratingDeckCode, ensureAllCardInfoLoaded, recognizedCards, sourceType, locale, executeDeckCodeRequest]);

    // 分享功能：如果已有卡组码直接分享，否则先检查风险再生成并分享
    const handleShare = useCallback(async () => {
        if (deckCodeModal.code) {
            if (!isSampleSession) {
                const corrections =
                    sourceType === 'image' && !isRestoredHistoryRef.current
                        ? extractHumanCorrections(recognizedCards, reportedCorrectionsRef.current)
                        : [];
                trackTelemetryEvent({
                    type: 'export_share',
                    ...(corrections.length > 0 ? { corrections } : {}),
                });
            }
            setShowShareModal(true);
            return;
        }
        if (isGeneratingDeckCode) return;
        await ensureAllCardInfoLoaded();
        const fresh = evaluateDeckDiagnostics(recognizedCards, globalCardInfoCache, {
            sourceType,
            locale,
        });
        if (fresh.risks.length > 0) {
            setRiskModal({ open: true, mode: 'share', risks: fresh.risks });
            return;
        }
        await executeDeckCodeRequest('share');
    }, [deckCodeModal.code, isSampleSession, isGeneratingDeckCode, ensureAllCardInfoLoaded, recognizedCards, sourceType, locale, executeDeckCodeRequest]);

    // 导出 YDK 文件
    const handleExportYdk = useCallback(async () => {
        if (isExportingYdk) return;
        setIsExportingYdk(true);

        try {
            // Batch fetch missing card info
            const missingEntries: { id: number; name: string }[] = [];
            for (const c of recognizedCards) {
                const m = c.matches[c.selectedMatchIndex];
                if (m && !globalCardInfoCache[m.name]) {
                    missingEntries.push({ id: m.id, name: m.name });
                }
            }
            if (missingEntries.length > 0) await fetchCardInfoBatch(missingEntries, locale);

            const mainDeck: number[] = [];
            const extraDeck: number[] = [];

            recognizedCards.forEach(card => {
                const match = card.matches[card.selectedMatchIndex];
                if (!match) return;
                const cardInfo = globalCardInfoCache[match.name];
                const baigeId = cardInfo?.password;
                if (!baigeId) return;

                if (isExtraDeck(cardInfo)) {
                    extraDeck.push(baigeId);
                } else {
                    mainDeck.push(baigeId);
                }
            });

            const ydk = `#created by GetDeck\n#main\n${mainDeck.join('\n')}\n#extra\n${extraDeck.join('\n')}\n!side\n`;

            // 复制到剪贴板
            navigator.clipboard.writeText(ydk).catch(() => {});

            // 下载文件
            const blob = new Blob([ydk], { type: 'text/plain' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'deck.ydk';
            a.click();
            URL.revokeObjectURL(url);

            if (!isSampleSession) {
                const corrections =
                    sourceType === 'image' && !isRestoredHistoryRef.current
                        ? extractHumanCorrections(recognizedCards, reportedCorrectionsRef.current)
                        : [];
                trackTelemetryEvent({
                    type: 'export_ydk',
                    ...(corrections.length > 0 ? { corrections } : {}),
                });
            }

            setYdkExported(true);
            setTimeout(() => setYdkExported(false), 2000);
        } finally {
            setIsExportingYdk(false);
        }
    }, [recognizedCards, isExportingYdk, locale, isSampleSession, sourceType]);

    const getCroppedImg = (sourceImg: HTMLImageElement, pixelCrop: any): Promise<HTMLImageElement> => {
        return new Promise((resolve, reject) => {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const cropW = Math.max(1, Math.round(pixelCrop.width));
            const cropH = Math.max(1, Math.round(pixelCrop.height));
            canvas.width = cropW;
            canvas.height = cropH;
            ctx?.drawImage(
                sourceImg,
                pixelCrop.x,
                pixelCrop.y,
                pixelCrop.width,
                pixelCrop.height,
                0,
                0,
                cropW,
                cropH
            );
            // 使用高画质 JPEG 编码替代默认无损 PNG zlib 压缩，避免大图裁剪时主线程卡顿 300-600ms
            canvas.toBlob(
                blob => {
                    if (!blob) {
                        reject(new Error('Failed to create blob'));
                        return;
                    }
                    const croppedImage = new Image();
                    croppedImage.onload = () => resolve(croppedImage);
                    croppedImage.onerror = reject;
                    croppedImage.src = URL.createObjectURL(blob);
                },
                'image/jpeg',
                0.95
            );
        });
    };

    const applyCrop = async (croppedAreaPixels: any) => {
        if (!uploadedImage) return;
        // 立即关闭裁剪弹窗切入识别过渡态，避免按钮点击后界面静止卡顿
        setShowCropper(false);
        resetHoverLockState();
        resetState();
        setForcePendulumMode(false);
        setSelectedCardArtwork(null);
        try {
            const [croppedImage] = await Promise.all([
                getCroppedImg(uploadedImage, croppedAreaPixels),
                waitForInit(),
            ]);
            artworkCacheRef.current.clear();
            setOriginalImage(croppedImage);
            void processImageRef.current(croppedImage, { isManualCrop: true });
        } catch (error: any) {
            console.error('裁剪或模型初始化失败:', error);
        }
    };

    const handleCropCancel = () => {
        setShowCropper(false);
        // 如果取消裁剪且没有已处理的图片，直接使用原图
        if (uploadedImage && !originalImage) {
            void (async () => {
                try {
                    await waitForInit();
                    setOriginalImage(uploadedImage);
                    processImageRef.current(uploadedImage);
                } catch (error) {
                    console.error('模型初始化失败:', error);
                }
            })();
        }
    };

    const handleBackToHome = useCallback(() => {
        resetHoverLockState();
        resetState();
        artworkCacheRef.current.clear();
        setIsSampleSession(false);
        setSampleToastState('hidden');
        isRestoredHistoryRef.current = false;
        reportedCorrectionsRef.current.clear();
        setSourceType('image');
        setForcePendulumMode(false);
        setSelectedCardArtwork(null);
        setCurrentHistoryId(null);
        setUploadedImage(null);
        setOriginalImage(null);
        setShowCropper(false);
        setShowMobileDrawer(false);
        setRiskModal((prev) => ({ ...prev, open: false }));
        setDeckCodeModal({ show: false });
    }, [resetHoverLockState, resetState, setOriginalImage]);

    const isProcessing = processingStage === 'detecting' || processingStage === 'identifying';

    return (
        <div className="flex flex-col h-dvh bg-background text-foreground overflow-hidden">
            {/* 全局拖拽覆盖层 */}
            {isDragOver && (
                <div className="fixed inset-0 z-50 bg-(--primary)/10 backdrop-blur-sm flex items-center justify-center pointer-events-none animate-fade-in">
                    <div className="flex flex-col items-center gap-4 p-8 rounded-2xl bg-(--card-bg) border-2 border-dashed border-(--primary) shadow-2xl">
                        <svg className="w-12 h-12 text-(--primary)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                        </svg>
                        <span className="text-lg font-medium text-foreground">{t('upload.dropOverlay')}</span>
                    </div>
                </div>
            )}

            <Header
                show={originalImage !== null || sourceType === 'ydk' || (uploadedImage !== null && !showCropper)}
                onQuickStart={() => setShowWelcome(true)}
                onBackHome={handleBackToHome}
            />

            <div className={`flex flex-1 overflow-hidden relative ${isMobile ? 'flex-col' : ''}`}>
                {/* 裁剪器 */}
                {showCropper && uploadedImage && (
                    <CropperModal
                        imageSrc={uploadedImage.src}
                        initialCropPercent={autoCropPercent}
                        onApply={applyCrop}
                        onCancel={handleCropCancel}
                    />
                )}

                {/* 上传区域 - 尚未生成识别画布（含首次进入裁剪器覆盖期间）保持在底层，避免背景闪变 */}
                {!originalImage && sourceType !== 'ydk' && (!uploadedImage || showCropper) && (
                    <UploadArea
                        isInitializing={isInitializing}
                        modelDownloadProgress={modelDownloadProgress}
                        onFileSelect={handleFile}
                        onYdkImport={handleYdkImport}
                        onHistoryClick={() => setShowHistoryDrawer(true)}
                        onQuickStart={() => setShowWelcome(true)}
                        onPreloadCropper={preloadCropper}
                        onTrySample={handleTrySample}
                        isLoadingSample={isLoadingSample}
                        historyCount={historyCount}
                        initialChangelogUpdates={initialChangelogUpdates}
                    />
                )}

                {/* 等待模型加载 / 加载失败恢复界面 - 已上传图片但尚未进入裁剪或画布时始终覆盖，彻底杜绝白屏 */}
                {uploadedImage && !originalImage && !showCropper && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center bg-(--background) px-4">
                        {initError && !isInitializing ? (
                            <div className="max-w-md w-full rounded-2xl bg-(--card-bg) border border-(--card-border) shadow-xl p-6 text-center">
                                <div className="w-12 h-12 mx-auto mb-4 rounded-full bg-red-500/15 flex items-center justify-center">
                                    <svg className="w-6 h-6 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                    </svg>
                                </div>
                                <h3 className="text-lg font-bold text-(--foreground) mb-2">
                                    {t('recognition.loadErrorTitle')}
                                </h3>
                                <p className="text-xs font-mono text-(--foreground-muted) bg-(--background-secondary) rounded-lg px-3 py-2 mb-3 break-all">
                                    {initError}
                                </p>
                                <p className="text-sm text-(--foreground-muted) mb-6">
                                    {t('recognition.loadErrorHint')}
                                </p>
                                <div className="flex gap-3">
                                    <button
                                        onClick={() => {
                                            setUploadedImage(null);
                                            clearInitError();
                                        }}
                                        className="flex-1 py-2.5 px-4 rounded-xl bg-(--background-secondary) text-(--foreground) font-medium hover:bg-(--card-border) transition-colors cursor-pointer"
                                    >
                                        {t('recognition.backToUpload')}
                                    </button>
                                    <button
                                        onClick={() => void continueWithUploadedImage(uploadedImage)}
                                        className="flex-1 py-2.5 px-4 rounded-xl bg-(--primary) text-white font-medium hover:bg-(--primary-hover) transition-colors cursor-pointer shadow-lg shadow-(--primary)/20"
                                    >
                                        {t('recognition.retryLoad')}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center gap-4 p-8">
                                <div className="w-12 h-12 rounded-full border-3 border-(--card-border) border-t-(--primary) animate-spin"></div>
                                <div className="text-center">
                                    <p className="text-(--foreground) font-medium mb-1">
                                        {statusText || t('recognition.loadingModel')}
                                    </p>
                                    <p className="text-sm tabular-nums text-(--foreground-muted)">
                                        {modelDownloadProgress !== null
                                            ? `${modelDownloadProgress}%`
                                            : ''}
                                    </p>
                                </div>
                                {modelDownloadProgress !== null && (
                                    <div className="w-full max-w-xs h-1.5 bg-(--card-border) rounded-full overflow-hidden">
                                        <div
                                            className="h-full bg-(--primary) transition-all duration-300"
                                            style={{ width: `${modelDownloadProgress}%` }}
                                        />
                                    </div>
                                )}
                                <p className="text-xs text-(--foreground-subtle) mt-2">
                                    {t('recognition.imageReady')}
                                </p>
                            </div>
                        )}
                    </div>
                )}

                {/* 主画布区域 */}
                <div className={`relative flex-1 flex flex-col overflow-hidden ${(originalImage || sourceType === 'ydk') ? 'animate-fade-in' : ''}`}>
                    {sampleToastState !== 'hidden' && (
                        <div
                            className={`pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full bg-(--card-bg)/90 backdrop-blur-md border border-(--card-border) shadow-sm text-xs text-(--foreground-muted) whitespace-nowrap transition-all duration-300 ${
                                sampleToastState === 'fading' ? 'opacity-0 -translate-y-1' : 'opacity-100 translate-y-0 animate-fade-in'
                            }`}
                        >
                            {t('upload.sampleLoaded')}
                        </div>
                    )}
                    {/* PC 预览模式极简切换器（与 /deck/ 视图分段胶囊同款凹槽灰底 + 白色凸起选中滑块） */}
                    {!isMobile && processingStage === 'done' && recognizedCards.length > 0 && (
                        <div className="absolute top-3 right-3 z-20 inline-flex items-center p-0.5 rounded-lg border border-(--card-border) bg-(--background-secondary)">
                            <button
                                type="button"
                                onClick={() => handleSetFloatingPreviewMode(true)}
                                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                                    isFloatingPreviewMode
                                        ? 'bg-(--card-bg) text-(--foreground) shadow-2xs'
                                        : 'text-(--foreground-muted) hover:text-(--foreground)'
                                }`}
                            >
                                {t('sidebar.floatingModeShort')}
                            </button>
                            <button
                                type="button"
                                onClick={() => handleSetFloatingPreviewMode(false)}
                                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                                    !isFloatingPreviewMode
                                        ? 'bg-(--card-bg) text-(--foreground) shadow-2xs'
                                        : 'text-(--foreground-muted) hover:text-(--foreground)'
                                }`}
                            >
                                {t('sidebar.sidebarModeShort')}
                            </button>
                        </div>
                    )}
                    {sourceType === 'ydk' ? (
                        <YdkCanvas
                            recognizedCards={recognizedCards}
                            selectedCardIndex={selectedCardIndex}
                            hoveredCardIndex={hoveredCanvasCardIndex}
                            isCardPinned={isCardPinned}
                            onCardHover={handleCanvasCardHover}
                            onCardClick={handleCanvasCardClick}
                            isMobile={isMobile}
                        />
                    ) : originalImage ? (
                        <CardCanvas
                            originalImage={originalImage}
                            recognizedCards={recognizedCards}
                            selectedCardIndex={selectedCardIndex}
                            hoveredCardIndex={hoveredCanvasCardIndex}
                            isCardPinned={isCardPinned}
                            canvasRef={canvasRef}
                            containerRef={containerRef}
                            onMouseDown={handleMouseDown}
                            onMouseMove={handleMouseMove}
                            onMouseUp={handleMouseUp}
                            onMouseLeave={handleMouseLeave}
                            onCardTap={isMobile ? (index) => {
                                handleCardSelectFromCanvas(index);
                            } : undefined}
                            onBackgroundClick={!isMobile ? () => handleCanvasCardClick(-1) : undefined}
                            cardSeverity={deckDiagnostics?.cardSeverity}
                        />
                    ) : null}
                </div>

                {/* 底部浮动工具栏 - 放在主画布外面避免被 overflow-hidden 限制 */}
                {(originalImage || sourceType === 'ydk') && (
                    <FloatingToolbar
                        onCropClick={() => setShowCropper(true)}
                        onUploadClick={() => fileInputRef.current?.click()}
                        onHistoryClick={() => setShowHistoryDrawer(true)}
                        onCardListClick={() => {
                            if (isMobile) {
                                setMobileDrawerViewMode('list');
                                setMobileDrawerEntryPoint('list');
                                setShowMobileDrawer(true);
                            } else {
                                // PC端：取消选中卡片，回到列表视图
                                resetHoverLockState();
                                setSelectedCardIndex(-1);
                            }
                        }}
                        showCardListButton={isMobile}
                        cardCount={recognizedCards.length}
                        disabled={isInitializing || isProcessing}
                        hideCropButton={sourceType === 'ydk'}
                        onQuickStart={() => setShowWelcome(true)}
                    />
                )}

                {/* 电脑端就近悬浮模式：固定在当前卡框右侧悬浮预览，右侧侧边栏保持常驻卡组列表 */}
                {!isMobile && isFloatingPreviewMode && (originalImage || sourceType === 'ydk') && processingStage === 'done' && (
                    <CardFloatingPreview
                        sourceType={sourceType}
                        originalImage={originalImage}
                        canvasRef={canvasRef}
                        containerRef={containerRef}
                        recognizedCards={recognizedCardsWithInfo}
                        selectedCardIndex={selectedCardIndex}
                        selectedCardInfo={selectedCardInfo}
                        isDetailLoading={isDetailLoading}
                        selectedCardArtwork={selectedCardArtwork}
                        forcePendulumMode={forcePendulumMode}
                        isCardPinned={isCardPinned}
                        diagnostics={deckDiagnostics}
                        onPinCard={handlePinCurrentCard}
                        onClose={() => handleCanvasCardClick(-1)}
                        onToggleCardMode={toggleCardMode}
                        onSelectAltMatch={handleAltMatchSelect}
                        onMoveCardBox={handleMoveCardBox}
                        onReplaceCard={handleReplaceCard}
                        onDeleteCard={handleDeleteCard}
                        onDuplicateCard={handleDuplicateCard}
                    />
                )}

                {/* 电脑端侧边栏 */}
                {!isMobile && (originalImage || sourceType === 'ydk') && (
                    <div className="animate-fade-in h-full relative z-10">
                        <Sidebar
                            processingStage={processingStage}
                            recognizedCards={recognizedCardsWithInfo}
                            selectedCardIndex={selectedCardIndex}
                            selectedCardInfo={selectedCardInfo}
                            isDetailLoading={isDetailLoading}
                            selectedCardArtwork={selectedCardArtwork}
                            forcePendulumMode={forcePendulumMode}
                            onToggleCardMode={toggleCardMode}
                            onSelectAltMatch={handleAltMatchSelect}
                            onSelectCard={handleCardSelect}
                            onMoveCardBox={handleMoveCardBox}
                            scrollPosition={sidebarScrollPosition}
                            onScrollPositionChange={setSidebarScrollPosition}
                            onGenerateDeckCode={handleGenerateDeckCode}
                            isGeneratingDeckCode={isGeneratingDeckCode}
                            onShare={handleShare}
                            onExportYdk={handleExportYdk}
                            isExportingYdk={isExportingYdk}
                            ydkExported={ydkExported}
                            sourceType={sourceType}
                            onReplaceCard={handleReplaceCard}
                            onDeleteCard={handleDeleteCard}
                            onDuplicateCard={handleDuplicateCard}
                            onAddCard={handleAddCard}
                            diagnostics={deckDiagnostics}
                            isCardPinned={isCardPinned}
                            onTogglePin={handleTogglePin}
                            onPinCard={handlePinCurrentCard}
                            isFloatingPreviewMode={isFloatingPreviewMode}
                            onSidebarMouseEnter={handleSidebarMouseEnter}
                        />
                    </div>
                )}

                {/* 移动端抽屉 */}
                {isMobile && (originalImage !== null || sourceType === 'ydk' || showMobileDrawer) && (
                    <MobileCardDrawer
                        isOpen={showMobileDrawer}
                        onClose={() => {
                            setShowMobileDrawer(false);
                            setSelectedCardIndex(-1);
                        }}
                        processingStage={processingStage}
                        recognizedCards={recognizedCardsWithInfo}
                        selectedCardIndex={selectedCardIndex}
                        onSelectCard={handleCardSelect}
                        scrollPosition={mobileDrawerScrollPosition}
                        onScrollPositionChange={setMobileDrawerScrollPosition}
                        onGenerateDeckCode={handleGenerateDeckCode}
                        isGeneratingDeckCode={isGeneratingDeckCode}
                        onShare={handleShare}
                        onExportYdk={handleExportYdk}
                        isExportingYdk={isExportingYdk}
                        ydkExported={ydkExported}
                        getCardInfo={(cardName) => globalCardInfoCache[cardName] || null}
                        isDetailLoading={isDetailLoading}
                        getCardArtwork={getCardArtwork}
                        forcePendulumMode={forcePendulumMode}
                        onToggleCardMode={toggleCardMode}
                        onSelectAltMatch={handleAltMatchSelect}
                        onMoveCardBox={handleMoveCardBox}
                        initialViewMode={mobileDrawerViewMode}
                        entryPoint={mobileDrawerEntryPoint}
                        onReplaceCard={handleReplaceCard}
                        onDeleteCard={handleDeleteCard}
                        onDuplicateCard={handleDuplicateCard}
                        onAddCard={handleAddCard}
                        diagnostics={deckDiagnostics}
                    />
                )}
            </div>

            <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                accept={appleTouch ? undefined : 'image/*,.ydk'}
                onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    if (file.name.toLowerCase().endsWith('.ydk')) {
                        handleYdkImport(await file.text());
                        return;
                    }
                    if (!file.type.startsWith('image/') && file.size > 0 && file.size < 256 * 1024) {
                        const text = await file.text();
                        if (isYdkText(text)) {
                            handleYdkImport(text);
                            return;
                        }
                    }
                    handleFile(file);
                }}
            />

            {/* 生成前启发式风险分条提示弹窗 */}
            {riskModal.open && (
                <DeckRiskModal
                    isOpen={riskModal.open}
                    risks={riskModal.risks}
                    isSubmitting={isGeneratingDeckCode}
                    onClose={() => setRiskModal(prev => ({ ...prev, open: false }))}
                    onConfirm={() => {
                        if (riskModal.risks.some((r) => r.blocking)) return;
                        void executeDeckCodeRequest(riskModal.mode);
                    }}
                    onLocateCard={(idx) => {
                        if (isMobile) {
                            handleCardSelectFromCanvas(idx);
                        } else {
                            void handleCardSelect(idx);
                        }
                    }}
                />
            )}

            {/* 卡组码弹窗 */}
            {deckCodeModal.show && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in">
                    <div className="bg-(--card-bg) rounded-2xl shadow-2xl border border-(--card-border) p-6 mx-4 max-w-md w-full animate-scale-in">
                        {deckCodeModal.error ? (
                            <>
                                <div className="flex items-center gap-3 mb-4">
                                    <div className="w-10 h-10 rounded-full bg-red-500/20 flex items-center justify-center">
                                        <svg className="w-5 h-5 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </div>
                                    <h3 className="text-lg font-bold text-foreground">{t('deckCodeModal.generateFailed')}</h3>
                                </div>
                                <p className="text-sm text-(--foreground-muted) mb-6">{deckCodeModal.error}</p>
                                <button
                                    onClick={() => setDeckCodeModal({ show: false })}
                                    className="w-full py-2.5 rounded-lg bg-(--background-secondary) text-foreground font-medium hover:bg-(--card-border) transition-colors"
                                >
                                    {t('common.close')}
                                </button>
                            </>
                        ) : (
                            <>
                                <div className="flex items-center gap-3 mb-4">
                                    <div className="w-10 h-10 rounded-full bg-green-500/20 flex items-center justify-center">
                                        <svg className="w-5 h-5 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                        </svg>
                                    </div>
                                    <h3 className="text-lg font-bold text-foreground">{t('deckCodeModal.generateSuccess')}</h3>
                                </div>
                                <div className="bg-(--background-secondary) rounded-lg p-4 mb-4">
                                    <p className="text-sm text-foreground font-mono tabular-nums break-all select-all">{deckCodeModal.code}</p>
                                </div>
                                {deckCodeModal.warning && (
                                    <p className="text-xs text-yellow-500 mb-4">{deckCodeModal.warning}</p>
                                )}
                                <p className="text-xs text-(--foreground-muted) mb-4">{t('deckCodeModal.thankSharer')}</p>
                                <div className="flex gap-3">
                                    <button
                                        onClick={() => {
                                            if (deckCodeModal.code) {
                                                navigator.clipboard.writeText(deckCodeModal.code);
                                                setDeckCodeCopied(true);
                                                setTimeout(() => setDeckCodeCopied(false), 2000);
                                            }
                                        }}
                                        className={`flex-1 py-2.5 rounded-lg font-medium transition-colors flex items-center justify-center gap-2 ${
                                            deckCodeCopied
                                                ? 'bg-[var(--success)] text-white'
                                                : 'bg-(--primary) text-white hover:bg-(--primary)/90'
                                        }`}
                                    >
                                        {deckCodeCopied ? (
                                            <>
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                                </svg>
                                                {t('common.copied')}
                                            </>
                                        ) : (
                                            <>
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                                </svg>
                                                {t('common.copy')}
                                            </>
                                        )}
                                    </button>
                                    <button
                                        onClick={() => {
                                            setDeckCodeModal(prev => ({ ...prev, show: false }));
                                            setShowShareModal(true);
                                        }}
                                        className="flex-1 py-2.5 rounded-lg bg-(--primary) text-white font-medium hover:bg-(--primary-hover) transition-colors flex items-center justify-center gap-2"
                                    >
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
                                        </svg>
                                        {t('common.share')}
                                    </button>
                                    <button
                                        onClick={() => setDeckCodeModal({ show: false })}
                                        className="py-2.5 px-4 rounded-lg bg-(--background-secondary) text-foreground font-medium hover:bg-(--card-border) transition-colors"
                                    >
                                        {t('common.close')}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* 识别数量过少提示 (移动端) */}
            {showLowCountWarning && (
                <div className="fixed inset-0 z-60 flex items-center justify-center px-4 bg-black/60 backdrop-blur-sm animate-fade-in">
                    <div className="bg-(--card-bg) rounded-2xl shadow-2xl border border-(--warning)/30 p-6 max-w-sm w-full animate-scale-in relative overflow-hidden">
                        {/* 背景装饰 */}
                        <div className="absolute top-0 right-0 -mt-4 -mr-4 w-24 h-24 bg-(--warning)/5 rounded-full blur-2xl" />
                        
                        <div className="relative">
                            <div className="flex items-center gap-3 mb-4">
                                <div className="w-10 h-10 rounded-xl bg-(--warning)/10 flex items-center justify-center shrink-0">
                                    <svg className="w-6 h-6 text-(--warning)" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                    </svg>
                                </div>
                                <h3 className="text-lg font-bold text-foreground">{t('mobile.lowCountTitle')}</h3>
                            </div>
                            
                            <div className="space-y-3 mb-6">
                                <p className="text-sm text-foreground leading-relaxed">
                                    {(() => {
                                        const parts = t('mobile.lowCountDesc').split(/\{bold\}|\{\/bold\}/);
                                        return <>{parts[0]}<span className="font-bold">{parts[1]}</span>{parts[2]}</>;
                                    })()}
                                </p>
                                <div className="p-3 rounded-xl bg-(--background-secondary) border border-(--card-border)">
                                    <p className="text-xs text-(--foreground-muted) leading-relaxed">
                                        {t('mobile.lowCountCropHint').split('{icon}')[0]}<svg className="w-3.5 h-3.5 inline-block align-text-bottom text-(--primary)" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><line x1="20" y1="4" x2="8.12" y2="15.88" /><line x1="14.47" y1="14.48" x2="20" y2="20" /><line x1="8.12" y1="8.12" x2="12" y2="12" /></svg>{t('mobile.lowCountCropHint').split('{icon}')[1]}
                                    </p>
                                </div>
                            </div>

                            <button
                                onClick={() => setShowLowCountWarning(false)}
                                className="w-full py-3 rounded-xl bg-(--primary) text-white font-bold hover:bg-(--primary-hover) transition-all active:scale-[0.98] shadow-lg shadow-(--primary)/20"
                            >
                                {t('common.gotIt')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 识别完成后检测到非 Master Duel 截图时立即弹出提醒（每张图仅提示一次） */}
            {showNonMdNotice && (
                <NonMdNoticeModal
                    isOpen={showNonMdNotice}
                    onClose={() => setDismissedNonMdImage(originalImage)}
                />
            )}

            {/* 历史记录抽屉 */}
            {showHistoryDrawer && (
                <HistoryDrawer
                    isOpen={showHistoryDrawer}
                    onClose={() => setShowHistoryDrawer(false)}
                    onLoadHistory={handleLoadHistory}
                    onHistoryCountChange={setHistoryCount}
                />
            )}

            {/* 分享弹窗 */}
            {showShareModal && (
                <ShareModal
                    isOpen={showShareModal}
                    onClose={() => setShowShareModal(false)}
                    deckCode={deckCodeModal.code || ''}
                    recognizedCards={recognizedCards}
                />
            )}

            {/* 首次访问欢迎弹窗 */}
            {showWelcome && (
                <WelcomeModal
                    isOpen={showWelcome}
                    onClose={() => {
                        setShowWelcome(false);
                        if (showUpdateNotice) {
                            setDelayingUpdateNotice(true);
                            setTimeout(() => setDelayingUpdateNotice(false), 180);
                        }
                    }}
                />
            )}

            {/* 版本化更新通知弹窗（首次访问在关闭欢迎弹窗后平滑衔接弹出） */}
            {showUpdateNotice && !showWelcome && !delayingUpdateNotice && (
                <UpdateNoticeModal
                    isOpen={showUpdateNotice}
                    onClose={() => setShowUpdateNotice(false)}
                />
            )}
        </div>
    );
}
