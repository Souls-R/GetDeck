import { useRef, useCallback } from 'react';
import { RecognizedCard } from '../types';

export interface HoverCardMeta {
    movingTowardSidebar?: boolean;
}

interface UseCanvasInteractionProps {
    originalImage: HTMLImageElement | null;
    recognizedCards: RecognizedCard[];
    selectedCardIndex: number;
    onSelectCard: (index: number) => void;
    onHoverCard?: (index: number, meta?: HoverCardMeta) => void;
    enableHover?: boolean;
}

export interface UseCanvasInteractionReturn {
    canvasRef: React.RefObject<HTMLCanvasElement | null>;
    containerRef: React.RefObject<HTMLDivElement | null>;
    handleMouseDown: (e: React.MouseEvent<HTMLCanvasElement>) => void;
    handleMouseMove: (e: React.MouseEvent<HTMLCanvasElement>) => void;
    handleMouseUp: (e: React.MouseEvent<HTMLCanvasElement>) => void;
    handleMouseLeave: () => void;
}

const CLICK_DRAG_THRESHOLD_PX = 5;

export function useCanvasInteraction({
    originalImage,
    recognizedCards,
    selectedCardIndex,
    onSelectCard,
    onHoverCard,
    enableHover = false,
}: UseCanvasInteractionProps): UseCanvasInteractionReturn {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const pointerDownRef = useRef<{ x: number; y: number; active: boolean; moved: boolean }>({
        x: 0,
        y: 0,
        active: false,
        moved: false,
    });
    const lastHoveredIndexRef = useRef<number>(-1);
    const lastPointerSampleRef = useRef<{ x: number; y: number; t: number } | null>(null);

    const findCardAtEvent = useCallback(
        (e: React.MouseEvent): number => {
            const canvas = canvasRef.current;
            if (!canvas || !originalImage || recognizedCards.length === 0) return -1;
            const rect = canvas.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return -1;
            const x = ((e.clientX - rect.left) * canvas.width) / rect.width;
            const y = ((e.clientY - rect.top) * canvas.height) / rect.height;

            for (let i = recognizedCards.length - 1; i >= 0; i--) {
                const { box } = recognizedCards[i];
                if (box.x1 === 0 && box.y1 === 0 && box.x2 === 0 && box.y2 === 0) continue;
                if (x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2) {
                    return i;
                }
            }
            return -1;
        },
        [originalImage, recognizedCards]
    );

    const handleMouseDown = useCallback(
        (e: React.MouseEvent<HTMLCanvasElement>) => {
            if (!originalImage || recognizedCards.length === 0) return;
            if (enableHover) {
                if (e.button === 0) {
                    pointerDownRef.current = {
                        x: e.clientX,
                        y: e.clientY,
                        active: true,
                        moved: false,
                    };
                }
                return;
            }

            // 移动端/无悬浮模式保持原有按下即选卡逻辑
            const clickedIndex = findCardAtEvent(e);
            if (clickedIndex !== -1) {
                if (selectedCardIndex !== clickedIndex) {
                    onSelectCard(clickedIndex);
                }
            } else {
                onSelectCard(-1);
            }
        },
        [originalImage, recognizedCards.length, enableHover, findCardAtEvent, selectedCardIndex, onSelectCard]
    );

    const handleMouseMove = useCallback(
        (e: React.MouseEvent<HTMLCanvasElement>) => {
            if (!enableHover || !originalImage || recognizedCards.length === 0) return;

            const now = performance.now();
            let movingTowardSidebar = false;
            const prev = lastPointerSampleRef.current;
            if (prev) {
                const dt = Math.max(1, now - prev.t);
                const vx = (e.clientX - prev.x) / dt;
                const vy = (e.clientY - prev.y) / dt;
                // 向右上方/右下方斜滑前往右侧 Sidebar 的经典扇区（vx > 450px/s 且以向右分量为主）
                movingTowardSidebar = vx > 0.45 && vx > Math.abs(vy) * 0.85;
            }
            lastPointerSampleRef.current = { x: e.clientX, y: e.clientY, t: now };

            if (pointerDownRef.current.active) {
                const dist = Math.hypot(
                    e.clientX - pointerDownRef.current.x,
                    e.clientY - pointerDownRef.current.y
                );
                if (dist >= CLICK_DRAG_THRESHOLD_PX) {
                    pointerDownRef.current.moved = true;
                }
                // 按住拖拽画布期间暂停悬浮切卡
                if (pointerDownRef.current.moved) return;
            }

            const hoveredIdx = findCardAtEvent(e);
            if (hoveredIdx !== lastHoveredIndexRef.current) {
                lastHoveredIndexRef.current = hoveredIdx;
                onHoverCard?.(hoveredIdx, { movingTowardSidebar });
            }
        },
        [enableHover, originalImage, recognizedCards.length, findCardAtEvent, onHoverCard]
    );

    const handleMouseUp = useCallback(
        (e: React.MouseEvent<HTMLCanvasElement>) => {
            if (!enableHover) return;
            const wasClick =
                e.button === 0 &&
                pointerDownRef.current.active &&
                !pointerDownRef.current.moved;
            pointerDownRef.current.active = false;
            pointerDownRef.current.moved = false;

            if (!wasClick || !originalImage || recognizedCards.length === 0) return;
            const clickedIndex = findCardAtEvent(e);
            onSelectCard(clickedIndex);
        },
        [enableHover, originalImage, recognizedCards.length, findCardAtEvent, onSelectCard]
    );

    const handleMouseLeave = useCallback(() => {
        pointerDownRef.current.active = false;
        pointerDownRef.current.moved = false;
        lastPointerSampleRef.current = null;
        if (!enableHover) return;
        if (lastHoveredIndexRef.current !== -1) {
            lastHoveredIndexRef.current = -1;
        }
        onHoverCard?.(-1);
    }, [enableHover, onHoverCard]);

    return {
        canvasRef,
        containerRef,
        handleMouseDown,
        handleMouseMove,
        handleMouseUp,
        handleMouseLeave,
    };
}
