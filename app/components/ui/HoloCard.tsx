import React, { useRef, useState, useCallback, useEffect, useId } from 'react';
import { resolveFallbackCardImageUrl } from '@/app/config';
import { shouldSkipIdleWarmup } from '@/app/utils/browserSafe';

interface HoloCardProps {
    src: string;
    alt: string;
    className?: string;
}

export const HOLO_SQUIRCLE_PATH = "M 0.5 0 L 0.965 0 L 0.97632 0.00007 L 0.98096 0.00027 L 0.98446 0.00060 L 0.98732 0.00107 L 0.98975 0.00168 L 0.99183 0.00243 L 0.99363 0.00333 L 0.99517 0.00439 L 0.99648 0.00563 L 0.99757 0.00707 L 0.99845 0.00874 L 0.99913 0.01072 L 0.99962 0.01313 L 0.99990 0.01633 L 1.00000 0.02414 L 1 0.9758620689655172 L 0.99990 0.98367 L 0.99962 0.98687 L 0.99913 0.98928 L 0.99845 0.99126 L 0.99757 0.99293 L 0.99648 0.99437 L 0.99517 0.99561 L 0.99363 0.99667 L 0.99183 0.99757 L 0.98975 0.99832 L 0.98732 0.99893 L 0.98446 0.99940 L 0.98096 0.99973 L 0.97632 0.99993 L 0.96500 1.00000 L 0.035 1 L 0.02368 0.99993 L 0.01904 0.99973 L 0.01554 0.99940 L 0.01268 0.99893 L 0.01025 0.99832 L 0.00817 0.99757 L 0.00637 0.99667 L 0.00483 0.99561 L 0.00352 0.99437 L 0.00243 0.99293 L 0.00155 0.99126 L 0.00087 0.98928 L 0.00038 0.98687 L 0.00010 0.98367 L 0.00000 0.97586 L 0 0.024137931034482762 L 0.00010 0.01633 L 0.00038 0.01313 L 0.00087 0.01072 L 0.00155 0.00874 L 0.00243 0.00707 L 0.00352 0.00563 L 0.00483 0.00439 L 0.00637 0.00333 L 0.00817 0.00243 L 0.01025 0.00168 L 0.01268 0.00107 L 0.01554 0.00060 L 0.01904 0.00027 L 0.02368 0.00007 L 0.03500 0.00000 Z";
const SQUIRCLE_PATH = HOLO_SQUIRCLE_PATH;

// Exact normalized G3 continuous-curvature corner kernel extracted from HOLO_SQUIRCLE_PATH
const SQUIRCLE_CORNER_U = [
    1.0, 0.67657, 0.544, 0.444, 0.36229, 0.29286, 0.23343, 0.182,
    0.138, 0.10057, 0.06943, 0.04429, 0.02486, 0.01086, 0.00286, 0.0,
];
const SQUIRCLE_CORNER_V = [
    0.0, 0.00286, 0.01086, 0.02486, 0.04429, 0.06943, 0.10057, 0.138,
    0.182, 0.23343, 0.29286, 0.36229, 0.444, 0.544, 0.67657, 1.0,
];

/**
 * Generates an isotropic pixel-space G3 continuous squircle SVG path for arbitrary (width, height) containers
 * (prevents non-square aspect ratios from stretching objectBoundingBox corners into ovals).
 */
export function buildPixelSquirclePath(
    width: number,
    height: number,
    cornerExtent = 14.5,
    inset = 0
): string {
    const x0 = inset;
    const y0 = inset;
    const x1 = Math.max(x0 + 2, width - inset);
    const y1 = Math.max(y0 + 2, height - inset);
    const L = Math.min(cornerExtent, (x1 - x0) / 2, (y1 - y0) / 2);
    const f = (n: number) => n.toFixed(2);

    const pts: string[] = [`M ${f((x0 + x1) / 2)} ${f(y0)}`];
    // Top-right corner: (x1 - u*L, y0 + v*L)
    for (let i = 0; i < 16; i++) {
        pts.push(`L ${f(x1 - SQUIRCLE_CORNER_U[i] * L)} ${f(y0 + SQUIRCLE_CORNER_V[i] * L)}`);
    }
    // Bottom-right corner: (x1 - v*L, y1 - u*L)
    for (let i = 0; i < 16; i++) {
        pts.push(`L ${f(x1 - SQUIRCLE_CORNER_V[i] * L)} ${f(y1 - SQUIRCLE_CORNER_U[i] * L)}`);
    }
    // Bottom-left corner: (x0 + u*L, y1 - v*L)
    for (let i = 0; i < 16; i++) {
        pts.push(`L ${f(x0 + SQUIRCLE_CORNER_U[i] * L)} ${f(y1 - SQUIRCLE_CORNER_V[i] * L)}`);
    }
    // Top-left corner: (x0 + v*L, y0 + u*L)
    for (let i = 0; i < 16; i++) {
        pts.push(`L ${f(x0 + SQUIRCLE_CORNER_V[i] * L)} ${f(y0 + SQUIRCLE_CORNER_U[i] * L)}`);
    }
    pts.push('Z');
    return pts.join(' ');
}

// 会话级已解码卡图缓存：二次悬浮切回同一张卡时 0ms 同步直出，彻底消除骨架闪烁与半透明黑边过渡
const decodedCardUrlCache = new Map<string, string>();
const MAX_DECODED_CACHE = 400;

function rememberDecodedUrl(requestedSrc: string, finalSrc: string) {
    if (decodedCardUrlCache.size >= MAX_DECODED_CACHE && !decodedCardUrlCache.has(requestedSrc)) {
        const oldestKey = decodedCardUrlCache.keys().next().value;
        if (oldestKey !== undefined) decodedCardUrlCache.delete(oldestKey);
    }
    decodedCardUrlCache.set(requestedSrc, finalSrc);
}

/**
 * PC 桌面端空闲后台预热当前卡组的唯一大图（并发度 2，自动跳过省流/弱网模式）：
 * 预热完成后鼠标首次划过任意卡片即可 0ms 同步切换，无任何加载断层
 */
export function warmHoloCardImages(urls: string[]): () => void {
    if (typeof window === 'undefined' || window.innerWidth < 1024 || shouldSkipIdleWarmup()) {
        return () => {};
    }
    const queue = Array.from(new Set(urls)).filter((u) => Boolean(u) && !decodedCardUrlCache.has(u));
    if (queue.length === 0) return () => {};

    let cancelled = false;
    let cursor = 0;

    const preloadOne = (url: string): Promise<void> =>
        new Promise((resolve) => {
            if (cancelled || decodedCardUrlCache.has(url)) {
                resolve();
                return;
            }
            const finish = async (img: HTMLImageElement, finalUrl: string) => {
                try {
                    if (typeof img.decode === 'function') await img.decode();
                } catch {
                    // ignore
                }
                if (!cancelled) rememberDecodedUrl(url, finalUrl);
                resolve();
            };
            const probe = new Image();
            probe.onload = () => void finish(probe, url);
            probe.onerror = () => {
                const fb = resolveFallbackCardImageUrl(url);
                if (!cancelled && fb && fb !== url) {
                    const retry = new Image();
                    retry.onload = () => void finish(retry, fb);
                    retry.onerror = () => resolve();
                    retry.src = fb;
                } else {
                    resolve();
                }
            };
            probe.src = url;
        });

    const runWorker = async () => {
        while (!cancelled && cursor < queue.length) {
            const nextUrl = queue[cursor++];
            await preloadOne(nextUrl);
        }
    };

    const startTimer = window.setTimeout(() => {
        if (cancelled) return;
        void runWorker();
        void runWorker();
    }, 120);

    return () => {
        cancelled = true;
        window.clearTimeout(startTimer);
    };
}

export default function HoloCard({ src, alt, className = '' }: HoloCardProps) {
    const rawId = useId();
    const clipId = `holo-card-squircle-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const cardRef = useRef<HTMLDivElement>(null);
    const imgRef = useRef<HTMLImageElement>(null);
    const [isInteracting, setIsInteracting] = useState(false);

    const cachedInitial = decodedCardUrlCache.get(src);
    const [prevPropSrc, setPrevPropSrc] = useState(src);
    const [displayedSrc, setDisplayedSrc] = useState<string | null>(cachedInitial ?? null);
    const [showSkeleton, setShowSkeleton] = useState<boolean>(!cachedInitial);

    // 渲染期同步命中已缓存卡图：避免 useEffect 晚一帧造成的旧图残留或 opacity 闪烁
    if (src !== prevPropSrc) {
        setPrevPropSrc(src);
        const hit = decodedCardUrlCache.get(src);
        if (hit) {
            if (displayedSrc !== hit) setDisplayedSrc(hit);
            if (showSkeleton) setShowSkeleton(false);
        } else if (!displayedSrc) {
            if (!showSkeleton) setShowSkeleton(true);
        }
    }

    // 后台预加载并解码新卡图（解码完成后原子替换 displayedSrc；若国内又拍云缺失自动回退 img.get-deck.com）
    useEffect(() => {
        const hit = decodedCardUrlCache.get(src);
        if (hit) {
            setDisplayedSrc(hit);
            setShowSkeleton(false);
            return;
        }

        let cancelled = false;
        // 65ms 宽限期：浏览器磁盘缓存或高速 CDN 命中时直接无感原子换图；慢网才在卡框内部显示柔和骨架屏
        const skeletonTimer = window.setTimeout(() => {
            if (!cancelled) setShowSkeleton(true);
        }, 65);

        const commitImage = async (probe: HTMLImageElement, resolvedUrl: string) => {
            try {
                if (typeof probe.decode === 'function') {
                    await probe.decode();
                }
            } catch {
                // ignore decode errors after onload
            }
            if (cancelled) return;
            window.clearTimeout(skeletonTimer);
            rememberDecodedUrl(src, resolvedUrl);
            setDisplayedSrc(resolvedUrl);
            setShowSkeleton(false);
        };

        const img = new Image();
        img.onload = () => {
            void commitImage(img, src);
        };
        img.onerror = () => {
            if (cancelled) return;
            const fallback = resolveFallbackCardImageUrl(src);
            if (fallback && fallback !== src) {
                const retryImg = new Image();
                retryImg.onload = () => {
                    void commitImage(retryImg, fallback);
                };
                retryImg.onerror = () => {
                    if (cancelled) return;
                    window.clearTimeout(skeletonTimer);
                    setDisplayedSrc(fallback);
                    setShowSkeleton(false);
                };
                retryImg.src = fallback;
            } else {
                window.clearTimeout(skeletonTimer);
                setDisplayedSrc(src);
                setShowSkeleton(false);
            }
        };
        img.src = src;

        return () => {
            cancelled = true;
            window.clearTimeout(skeletonTimer);
        };
    }, [src]);

    const applyTilt = useCallback((clientX: number, clientY: number) => {
        if (!cardRef.current) return;
        const rect = cardRef.current.getBoundingClientRect();
        const xRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const yRatio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
        const rx = (0.5 - yRatio) * 30;
        const ry = (xRatio - 0.5) * 30;
        cardRef.current.style.setProperty('--rx', `${rx}deg`);
        cardRef.current.style.setProperty('--ry', `${ry}deg`);
        cardRef.current.style.setProperty('--mx', `${xRatio * 100}%`);
        cardRef.current.style.setProperty('--my', `${yRatio * 100}%`);
        cardRef.current.style.setProperty('--sx', `${(xRatio - 0.5) * -20}px`);
        cardRef.current.style.setProperty('--sy', `${(yRatio - 0.5) * -20}px`);
    }, []);

    const resetTilt = useCallback(() => {
        setIsInteracting(false);
        if (cardRef.current) {
            cardRef.current.style.setProperty('--rx', '0deg');
            cardRef.current.style.setProperty('--ry', '0deg');
            cardRef.current.style.setProperty('--mx', '50%');
            cardRef.current.style.setProperty('--my', '50%');
            cardRef.current.style.setProperty('--sx', '0px');
            cardRef.current.style.setProperty('--sy', '0px');
        }
    }, []);

    const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        setIsInteracting(true);
        applyTilt(e.clientX, e.clientY);
    }, [applyTilt]);

    const handleMouseLeave = resetTilt;

    const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
        setIsInteracting(true);
        const touch = e.touches[0];
        applyTilt(touch.clientX, touch.clientY);
    }, [applyTilt]);

    const handleTouchEnd = resetTilt;

    return (
        <div
            className={`holo-card-container ${className}`}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
        >
            <svg width="0" height="0" className="absolute pointer-events-none" style={{ position: 'absolute', opacity: 0 }}>
                <defs>
                    <clipPath id={clipId} clipPathUnits="objectBoundingBox">
                        <path d={SQUIRCLE_PATH} />
                    </clipPath>
                </defs>
            </svg>

            <div
                ref={cardRef}
                className={`holo-card ${isInteracting ? 'interacting' : ''}`}
                style={{ '--holo-clip': `url(#${clipId})` } as React.CSSProperties}
            >
                <div className="holo-card-content">
                    <div className="holo-card__holo"></div>
                    <div className="holo-card__glare"></div>
                    {displayedSrc && !showSkeleton && (
                        <img
                            ref={imgRef}
                            src={displayedSrc}
                            alt={alt}
                            draggable={false}
                            className="pointer-events-none select-none"
                        />
                    )}
                    {/* 骨架屏严格约束在卡面裁切容器内部，杜绝溢出 10px 外黑/灰边框 */}
                    {showSkeleton && (
                        <div className="absolute inset-0 bg-gradient-to-r from-[var(--background-secondary)] via-[var(--background-tertiary)] to-[var(--background-secondary)] animate-pulse" />
                    )}
                </div>
            </div>
        </div>
    );
}
