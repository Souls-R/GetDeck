import React, { useRef, useState, useCallback, useEffect } from 'react';
import { resolveFallbackCardImageUrl } from '@/app/config';

interface HoloCardProps {
    src: string;
    alt: string;
    className?: string;
}

const SQUIRCLE_PATH = "M 0.5 0 L 0.965 0 L 0.97632 0.00007 L 0.98096 0.00027 L 0.98446 0.00060 L 0.98732 0.00107 L 0.98975 0.00168 L 0.99183 0.00243 L 0.99363 0.00333 L 0.99517 0.00439 L 0.99648 0.00563 L 0.99757 0.00707 L 0.99845 0.00874 L 0.99913 0.01072 L 0.99962 0.01313 L 0.99990 0.01633 L 1.00000 0.02414 L 1 0.9758620689655172 L 0.99990 0.98367 L 0.99962 0.98687 L 0.99913 0.98928 L 0.99845 0.99126 L 0.99757 0.99293 L 0.99648 0.99437 L 0.99517 0.99561 L 0.99363 0.99667 L 0.99183 0.99757 L 0.98975 0.99832 L 0.98732 0.99893 L 0.98446 0.99940 L 0.98096 0.99973 L 0.97632 0.99993 L 0.96500 1.00000 L 0.035 1 L 0.02368 0.99993 L 0.01904 0.99973 L 0.01554 0.99940 L 0.01268 0.99893 L 0.01025 0.99832 L 0.00817 0.99757 L 0.00637 0.99667 L 0.00483 0.99561 L 0.00352 0.99437 L 0.00243 0.99293 L 0.00155 0.99126 L 0.00087 0.98928 L 0.00038 0.98687 L 0.00010 0.98367 L 0.00000 0.97586 L 0 0.024137931034482762 L 0.00010 0.01633 L 0.00038 0.01313 L 0.00087 0.01072 L 0.00155 0.00874 L 0.00243 0.00707 L 0.00352 0.00563 L 0.00483 0.00439 L 0.00637 0.00333 L 0.00817 0.00243 L 0.01025 0.00168 L 0.01268 0.00107 L 0.01554 0.00060 L 0.01904 0.00027 L 0.02368 0.00007 L 0.03500 0.00000 Z";

export default function HoloCard({ src, alt, className = '' }: HoloCardProps) {
    const cardRef = useRef<HTMLDivElement>(null);
    const imgRef = useRef<HTMLImageElement>(null);
    const [isInteracting, setIsInteracting] = useState(false);
    const [isImageLoaded, setIsImageLoaded] = useState(false);
    const [effectiveSrc, setEffectiveSrc] = useState(src);

    // 预加载图片（src 改变时重置并重新加载；若国内又拍云缺失自动回退 img.get-deck.com）
    useEffect(() => {
        setEffectiveSrc(src);
        setIsImageLoaded(false);
        let cancelled = false;
        const img = new Image();
        img.onload = () => {
            if (!cancelled) setIsImageLoaded(true);
        };
        img.onerror = () => {
            if (cancelled) return;
            const fallback = resolveFallbackCardImageUrl(src);
            if (fallback && fallback !== src) {
                const retryImg = new Image();
                retryImg.onload = () => {
                    if (!cancelled) {
                        setEffectiveSrc(fallback);
                        setIsImageLoaded(true);
                    }
                };
                retryImg.onerror = () => {
                    if (!cancelled) setIsImageLoaded(true);
                };
                retryImg.src = fallback;
            } else {
                setIsImageLoaded(true);
            }
        };
        img.src = src;
        return () => {
            cancelled = true;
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
                    <clipPath id="holo-card-squircle" clipPathUnits="objectBoundingBox">
                        <path d={SQUIRCLE_PATH} />
                    </clipPath>
                </defs>
            </svg>

            {/* 骨架屏 */}
            {!isImageLoaded && (
                <div className="absolute inset-0 bg-gradient-to-r from-[var(--card-border)] via-[var(--background-secondary)] to-[var(--card-border)] rounded-[22px] animate-pulse" />
            )}

            <div
                ref={cardRef}
                className={`holo-card ${isInteracting ? 'interacting' : ''}`}
            >
                <div className="holo-card-content">
                    <div className="holo-card__holo"></div>
                    <div className="holo-card__glare"></div>
                    <img
                        ref={imgRef}
                        src={effectiveSrc}
                        alt={alt}
                        draggable={false}
                        className={`pointer-events-none transition-opacity duration-500 ease-out ${isImageLoaded ? 'opacity-100' : 'opacity-0'}`}
                    />
                </div>
            </div>
        </div>
    );
}
