import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from '@/app/i18n';
import type * as ort from 'onnxruntime-web/wasm';
import type { Database } from 'core-wasm';
import { Box, RecognizedCard, CardInfo, Match } from '../types';
import {
    preprocessImage,
    postprocessYOLO,
    sortBoxesByRow,
    ImageProcessor,
    STANDARD_CARD,
    PENDULUM_CARD,
    SAMPLE_OFFSETS,
    EARLY_EXIT_DISTANCE
} from '../utils/recognition';
import { getCardImageUrl } from '../config';
import { globalCardInfoCache, fetchCardInfo as apiFetchCardInfo, ensureCardInfoCacheHydrated } from '../utils/cardApi';
import { autoRefineRecognizedCardsByMdSort } from '../utils/deckDiagnostics';
import { getRecognitionRuntime, subscribeRuntime, type Runtime } from '../utils/recognitionRuntime';
import { isPageHidden, shouldSkipIdleWarmup, waitUntilPageVisible } from '../utils/browserSafe';

export { globalCardInfoCache };

export type ProcessingStage = 'idle' | 'detecting' | 'identifying' | 'done';

export interface ProcessingVisual {
    index: number;
    artworkUrl: string;
    currentMatchName: string;
}

export interface UseRecognitionReturn {
    // 状态
    isInitializing: boolean;
    initError: string | null;
    statusText: string;
    processingStage: ProcessingStage;
    progress: number;
    processingVisual: ProcessingVisual | null;
    recognizedCards: RecognizedCard[];
    selectedCardIndex: number;
    selectedCardInfo: CardInfo | null;
    isDetailLoading: boolean;
    originalImage: HTMLImageElement | null;
    modelDownloadProgress: number | null;

    // WASM相关
    session: ort.InferenceSession | null;
    wasmDb: Database | null;

    // 方法
    processImage: (img: HTMLImageElement) => Promise<void>;
    selectCard: (index: number) => Promise<void>;
    reprocessCard: (index: number, forcePendulum?: boolean, boxOverride?: Box) => Promise<RecognizedCard[] | undefined>;
    handleSelectAltMatch: (matchIndex: number) => RecognizedCard[] | undefined;
    updateCardBox: (index: number, box: Box) => void;
    setOriginalImage: (img: HTMLImageElement | null) => void;
    setSelectedCardIndex: (index: number) => void;
    setRecognizedCards: React.Dispatch<React.SetStateAction<RecognizedCard[]>>;
    setSelectedCardInfo: React.Dispatch<React.SetStateAction<CardInfo | null>>;
    setProcessingStage: React.Dispatch<React.SetStateAction<ProcessingStage>>;
    resetState: () => void;
    waitForInit: (options?: { silent?: boolean }) => Promise<void>;
    clearInitError: () => void;
    cardInfoVersion: number;
}

export function useRecognition(): UseRecognitionReturn {
    const { t, locale } = useTranslation();
    // 会话状态
    const [session, setSession] = useState<ort.InferenceSession | null>(null);
    const [wasmDb, setWasmDb] = useState<Database | null>(null);
    const [isInitializing, setIsInitializing] = useState(true);
    const [initError, setInitError] = useState<string | null>(null);
    const [statusText, setStatusText] = useState('');
    const [modelDownloadProgress, setModelDownloadProgress] = useState<number | null>(null);

    // 使用 ref 存储最新值，解决闭包陷阱问题
    const runtimeRef = useRef<Runtime | null>(null);
    const localeRef = useRef(locale);
    localeRef.current = locale;

    // 等待初始化完成的方法
    const translationRef = useRef(t);
    translationRef.current = t;
    const activeRef = useRef(false);
    const waitForInit = useCallback(async (options?: { silent?: boolean }) => {
        const silent = options?.silent === true;
        if (activeRef.current) {
            setIsInitializing(true);
            if (!silent) {
                setInitError(null);
            }
        }
        try {
            const runtime = await getRecognitionRuntime();
            if (!activeRef.current) return;
            runtimeRef.current = runtime;
            setSession(runtime.session);
            setWasmDb(runtime.database);
            setInitError(null);
            setStatusText(translationRef.current('recognition.ready'));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (activeRef.current && !silent) {
                setInitError(message);
                setStatusText(translationRef.current('recognition.initFailed', { message }));
            }
            throw error;
        } finally {
            if (activeRef.current) {
                setIsInitializing(false);
                setModelDownloadProgress(null);
            }
        }
    }, []);

    const clearInitError = useCallback(() => {
        setInitError(null);
    }, []);

    // 图像和处理状态
    const [originalImage, setOriginalImage] = useState<HTMLImageElement | null>(null);
    const [processingStage, setProcessingStage] = useState<ProcessingStage>('idle');
    const [progress, setProgress] = useState(0);
    const [processingVisual, setProcessingVisual] = useState<ProcessingVisual | null>(null);

    // 结果状态
    const [recognizedCards, setRecognizedCards] = useState<RecognizedCard[]>([]);
    const [selectedCardIndex, setSelectedCardIndex] = useState(-1);
    const [selectedCardInfo, setSelectedCardInfo] = useState<CardInfo | null>(null);
    const [isDetailLoading, setIsDetailLoading] = useState(false);
    const [cardInfoVersion, setCardInfoVersion] = useState(0);

    const latestRequestedNameRef = useRef<string | null>(null);

    // Share initialization across mounts; defer slightly so first paint and changelog load uncontested.
    useEffect(() => {
        activeRef.current = true;
        const unsubscribe = subscribeRuntime(({ stage, percent }) => {
            setModelDownloadProgress(stage === 'download' ? (percent ?? 0) : null);
            const translate = translationRef.current;
            setStatusText(stage === 'download'
                ? (percent === null ? translate('recognition.downloadingModel')
                    : translate('recognition.downloadingModelProgress', { progress: percent }))
                : translate(stage === 'cache' ? 'recognition.readingModelCache' : 'recognition.initializingEngine'));
        });

        // Pre-hydrate persisted card detail cache from IndexedDB into memory (~2ms) unconditionally.
        void ensureCardInfoCacheHydrated().catch(() => {});

        if (shouldSkipIdleWarmup()) {
            return () => {
                activeRef.current = false;
                unsubscribe();
            };
        }

        let cancelled = false;
        let idleId: number | null = null;
        let settleTimerId: ReturnType<typeof setTimeout> | null = null;
        let loadListenerAttached = false;

        const startWarmup = () => {
            if (cancelled) return;
            void (async () => {
                if (isPageHidden()) {
                    await waitUntilPageVisible();
                }
                if (!cancelled) {
                    await waitForInit({ silent: true }).catch(() => {});
                }
            })();
        };

        const scheduleAfterLoad = () => {
            if (cancelled) return;
            settleTimerId = setTimeout(() => {
                if (cancelled) return;
                if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
                    idleId = window.requestIdleCallback(startWarmup, { timeout: 1200 });
                } else {
                    startWarmup();
                }
            }, 350);
        };

        if (typeof document !== 'undefined' && document.readyState !== 'complete') {
            loadListenerAttached = true;
            window.addEventListener('load', scheduleAfterLoad, { once: true });
        } else {
            scheduleAfterLoad();
        }

        return () => {
            cancelled = true;
            activeRef.current = false;
            unsubscribe();
            if (loadListenerAttached && typeof window !== 'undefined') {
                window.removeEventListener('load', scheduleAfterLoad);
            }
            if (idleId !== null && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
                window.cancelIdleCallback(idleId);
            }
            if (settleTimerId !== null) clearTimeout(settleTimerId);
        };
    }, [waitForInit]);

    // 重置状态
    const resetState = useCallback(() => {
        setRecognizedCards([]);
        setSelectedCardIndex(-1);
        setSelectedCardInfo(null);
        setProcessingStage('idle');
        setProgress(0);
        setProcessingVisual(null);
    }, []);

    // 获取卡片信息
    const fetchCardInfo = useCallback(async (name: string, id: number, updateUI: boolean = true) => {
        if (globalCardInfoCache[name]) {
            if (updateUI && name === latestRequestedNameRef.current) {
                setSelectedCardInfo(globalCardInfoCache[name]);
                setIsDetailLoading(false);
            }
            return globalCardInfoCache[name];
        }

        if (updateUI) setIsDetailLoading(true);

        try {
            const data = await apiFetchCardInfo(name, id);
            setCardInfoVersion(v => v + 1);

            if (updateUI && name === latestRequestedNameRef.current) {
                setSelectedCardInfo(data);
            }
            return data;
        } catch (error) {
            console.error('获取卡片信息失败:', error);
            if (updateUI && name === latestRequestedNameRef.current) {
                setSelectedCardInfo(null);
            }
            return null;
        } finally {
            if (updateUI && name === latestRequestedNameRef.current) {
                setIsDetailLoading(false);
            }
        }
    }, []);

    // 处理图像管道
    const processImage = useCallback(async (img: HTMLImageElement) => {
        // 使用 ref 获取最新值，避免闭包陷阱
        const runtime = runtimeRef.current;
        if (!runtime) return;
        const { session: currentSession, database: currentWasmDb, getPhashRaw, createFloat32Tensor } = runtime;

        try {
            setProcessingStage('detecting');
            setStatusText(t('recognition.detectingCards'));
            await new Promise(resolve => requestAnimationFrame(resolve));

            const { float32Data, dims, scale, padX, padY } = preprocessImage(img);
            const tensor = createFloat32Tensor(float32Data, dims);
            const feeds = { images: tensor };
            const results = await currentSession.run(feeds);
            const output = results[Object.keys(results)[0]];
            const boxes = postprocessYOLO(output, scale, padX, padY, img.width, img.height);

            if (boxes.length === 0) {
                setStatusText(t('recognition.noCardsDetected'));
                setProcessingStage('done');
                return;
            }

            const sortedBoxes = sortBoxesByRow(boxes);
            const initialCards: RecognizedCard[] = sortedBoxes.map((box, i) => ({
                box,
                index: i,
                matches: [],
                selectedMatchIndex: 0,
                hashStandard: '',
                hashPendulum: ''
            }));
            setRecognizedCards(initialCards);

            setProcessingStage('identifying');
            setStatusText(t('recognition.identifyingCards'));

            const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
            ctx.canvas.width = img.width;
            ctx.canvas.height = img.height;
            ctx.drawImage(img, 0, 0);

            const finalResults: RecognizedCard[] = [...initialCards];
            const BATCH_SIZE = 10;

            const imageProcessor = new ImageProcessor(128);

            for (let i = 0; i < sortedBoxes.length; i++) {
                const box = sortedBoxes[i];
                // 多采样识别：在中心点及周围偏移点进行采样，取最佳匹配
                let bestMatchResult = { distance: Infinity, matches: [] as Match[], hashStandard: '', hashPendulum: '' };

                const startTime = performance.now();
                let sampleCount = 0;

                for (const offset of SAMPLE_OFFSETS) {
                    sampleCount++;
                    const sampleBox = {
                        ...box,
                        x1: box.x1 + offset.dx,
                        y1: box.y1 + offset.dy,
                        x2: box.x2 + offset.dx,
                        y2: box.y2 + offset.dy
                    };

                    // 使用优化的处理器直接获取处理后的数据
                    const dataStandard = imageProcessor.process(ctx, sampleBox, STANDARD_CARD);
                    const dataPendulum = imageProcessor.process(ctx, sampleBox, PENDULUM_CARD);

                    // ImageProcessor 固定输出 128x128
                    const hashStandard = getPhashRaw(dataStandard, 128, 128);
                    const hashPendulum = getPhashRaw(dataPendulum, 128, 128);

                    const matchesStandard = currentWasmDb.find_best_match(hashStandard, 'standard');
                    const matchesPendulum = currentWasmDb.find_best_match(hashPendulum, 'pendulum');
                    const allMatches = [...matchesStandard, ...matchesPendulum].sort(
                        (a: any, b: any) => a.distance - b.distance
                    );

                    const bestDist = allMatches[0]?.distance || Infinity;

                    // 如果找到更好的匹配（距离更小），更新最佳结果
                    if (bestDist < bestMatchResult.distance) {
                        bestMatchResult = {
                            distance: bestDist,
                            matches: allMatches.slice(0, 3).map((m: any) => ({
                                id: Number(m.id),
                                name: m.name,
                                distance: m.distance,
                                cardType: m.cardType,
                                dbHash: m.dbHash
                            })),
                            hashStandard,
                            hashPendulum
                        };
                    }

                    // 性能优化：如果首个采样点（中心点）的匹配距离小于阈值，则直接采纳，跳过后续采样
                    // 这样对于清晰的图片，性能消耗与修改前基本一致
                    if (sampleCount === 1 && bestDist < EARLY_EXIT_DISTANCE) {
                        break;
                    }
                }

                // console.log(`[Card ${i}] Processed with ${sampleCount} samples, best distance: ${bestMatchResult.distance}. Time: ${(performance.now() - startTime).toFixed(1)}ms`);

                const matches = bestMatchResult.matches;
                const hashStandard = bestMatchResult.hashStandard;
                const hashPendulum = bestMatchResult.hashPendulum;

                finalResults[i] = {
                    ...finalResults[i],
                    matches,
                    hashStandard,
                    hashPendulum
                };
            }

            setRecognizedCards(finalResults);
            setProgress(100);
            setProcessingStage('done');
            setStatusText(t('recognition.recognitionDone'));

            // 优先批量拉取首选匹配卡片信息，使主/额外统计与启发式标框即刻就绪；备选匹配放到后台静默预热
            const primaryEntries = new Map<string, { id: number; name: string }>();
            const altEntries = new Map<string, { id: number; name: string }>();
            for (const c of finalResults) {
                const primary = c.matches[c.selectedMatchIndex];
                if (primary && !primaryEntries.has(primary.name)) {
                    primaryEntries.set(primary.name, { id: primary.id, name: primary.name });
                }
                for (let idx = 0; idx < c.matches.length; idx++) {
                    if (idx === c.selectedMatchIndex) continue;
                    const m = c.matches[idx];
                    if (m && !primaryEntries.has(m.name) && !altEntries.has(m.name)) {
                        altEntries.set(m.name, { id: m.id, name: m.name });
                    }
                }
            }
            const { fetchCardInfoBatch } = await import('../utils/cardApi');
            await fetchCardInfoBatch(Array.from(primaryEntries.values()));

            // Bump version so consumers immediately re-render with localized names & diagnostics
            setCardInfoVersion(v => v + 1);

            if (altEntries.size > 0) {
                void fetchCardInfoBatch(Array.from(altEntries.values()))
                    .then(() => {
                        setRecognizedCards((prev) => {
                            if (prev.length !== finalResults.length) return prev;
                            const { cards: refined, refinedIndices } = autoRefineRecognizedCardsByMdSort(
                                prev,
                                globalCardInfoCache
                            );
                            return refinedIndices.length > 0 ? refined : prev;
                        });
                        setCardInfoVersion((v) => v + 1);
                    })
                    .catch(() => {});
            }

            // 后台空闲预热首选匹配的卡图（不阻塞主流程）
            const seenIds = new Set<number>();
            for (const c of finalResults) {
                const m = c.matches[c.selectedMatchIndex];
                if (!m) continue;
                const info = globalCardInfoCache[m.name];
                if (info?.password && !seenIds.has(info.password)) {
                    seenIds.add(info.password);
                    const img = new Image();
                    img.decoding = 'async';
                    img.src = getCardImageUrl(info.password, localeRef.current);
                }
            }
        } catch (error: any) {
            console.error(error);
            setStatusText(t('recognition.processingError', { message: error.message }));
            setProcessingStage('done');
        }
    }, [fetchCardInfo]);

    // 选择卡片
    const selectCard = useCallback(async (index: number) => {
        if (index === -1) return;
        const card = recognizedCards[index];
        setSelectedCardIndex(index);

        if (card.matches.length > 0) {
            const currentMatch = card.matches[card.selectedMatchIndex];
            latestRequestedNameRef.current = currentMatch.name;
            await fetchCardInfo(currentMatch.name, currentMatch.id, true);
        }
    }, [recognizedCards, fetchCardInfo]);

    // 重新处理卡片
    // box 参数可选，如果传入则使用传入的 box，否则从 recognizedCards 读取
    // 这解决了状态更新时序问题：当调用者已经有新的 box 时，直接传入避免读取旧状态
    const reprocessCard = useCallback(async (index: number, forcePendulum?: boolean, boxOverride?: Box): Promise<RecognizedCard[] | undefined> => {
        const runtime = runtimeRef.current;
        if (!originalImage || !runtime) return undefined;
        const { database: currentWasmDb, getPhashRaw } = runtime;
        const card = recognizedCards[index];
        if (!card) return undefined;
        const box = boxOverride || card.box;

        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        ctx.canvas.width = originalImage.width;
        ctx.canvas.height = originalImage.height;
        ctx.drawImage(originalImage, 0, 0);

        // 多采样识别
        let bestMatchResult = { distance: Infinity, matches: [] as Match[], hashStandard: '', hashPendulum: '' };

        const imageProcessor = new ImageProcessor(128);
        let sampleCount = 0;

        for (const offset of SAMPLE_OFFSETS) {
            sampleCount++;
            const sampleBox = {
                ...box,
                x1: box.x1 + offset.dx,
                y1: box.y1 + offset.dy,
                x2: box.x2 + offset.dx,
                y2: box.y2 + offset.dy
            };

            const dataStandard = imageProcessor.process(ctx, sampleBox, STANDARD_CARD);
            const dataPendulum = imageProcessor.process(ctx, sampleBox, PENDULUM_CARD);

            const hashStandard = getPhashRaw(dataStandard, 128, 128);
            const hashPendulum = getPhashRaw(dataPendulum, 128, 128);

            let candidateMatches: any[];
            if (forcePendulum === true) {
                candidateMatches = Array.from(currentWasmDb.find_best_match(hashPendulum, 'pendulum'));
            } else if (forcePendulum === false) {
                candidateMatches = Array.from(currentWasmDb.find_best_match(hashStandard, 'standard'));
            } else {
                const matchesStandard = currentWasmDb.find_best_match(hashStandard, 'standard');
                const matchesPendulum = currentWasmDb.find_best_match(hashPendulum, 'pendulum');
                candidateMatches = [...matchesStandard, ...matchesPendulum].sort(
                    (a: any, b: any) => a.distance - b.distance
                );
            }

            const bestDist = candidateMatches[0]?.distance ?? Infinity;

            if (bestDist < bestMatchResult.distance) {
                bestMatchResult = {
                    distance: bestDist,
                    matches: candidateMatches.slice(0, 3).map((m: any) => ({
                        id: Number(m.id),
                        name: m.name,
                        distance: m.distance,
                        cardType: m.cardType,
                        dbHash: m.dbHash
                    })),
                    hashStandard,
                    hashPendulum
                };
            }

            // 性能优化：Early Exit
            if (sampleCount === 1 && bestDist < EARLY_EXIT_DISTANCE) {
                break;
            }
        }

        const matches = bestMatchResult.matches;
        const hashStandard = bestMatchResult.hashStandard;
        const hashPendulum = bestMatchResult.hashPendulum;

        const nextCards = recognizedCards.map((c, idx) =>
            idx === index
                ? {
                      ...c,
                      box,
                      matches,
                      selectedMatchIndex: 0,
                      hashStandard,
                      hashPendulum,
                      isEdited: true,
                  }
                : c
        );

        setRecognizedCards(nextCards);

        if (matches.length > 0) {
            latestRequestedNameRef.current = matches[0].name;
            await fetchCardInfo(matches[0].name, matches[0].id, true);
        }
        return nextCards;
    }, [originalImage, recognizedCards, fetchCardInfo]);

    // 选择备选匹配
    const handleSelectAltMatch = useCallback((matchIndex: number): RecognizedCard[] | undefined => {
        if (selectedCardIndex === -1 || !recognizedCards[selectedCardIndex]) return undefined;
        const nextCards = recognizedCards.map((c, idx) =>
            idx === selectedCardIndex
                ? { ...c, selectedMatchIndex: matchIndex, isEdited: true }
                : c
        );
        setRecognizedCards(nextCards);

        const card = recognizedCards[selectedCardIndex];
        const newMatch = card.matches[matchIndex];
        if (newMatch) {
            latestRequestedNameRef.current = newMatch.name;
            fetchCardInfo(newMatch.name, newMatch.id, true);
        }
        return nextCards;
    }, [selectedCardIndex, recognizedCards, fetchCardInfo]);

    // 更新卡片框位置
    const updateCardBox = useCallback((index: number, box: Box) => {
        setRecognizedCards(prev => {
            const next = [...prev];
            next[index] = { ...next[index], box };
            return next;
        });
    }, []);

    return {
        isInitializing,
        initError,
        statusText,
        processingStage,
        progress,
        processingVisual,
        recognizedCards,
        selectedCardIndex,
        selectedCardInfo,
        isDetailLoading,
        originalImage,
        modelDownloadProgress,
        session,
        wasmDb,
        processImage,
        selectCard,
        reprocessCard,
        handleSelectAltMatch,
        updateCardBox,
        setOriginalImage,
        setSelectedCardIndex,
        setRecognizedCards,
        setSelectedCardInfo,
        setProcessingStage,
        resetState,
        waitForInit,
        clearInitError,
        cardInfoVersion
    };
}
