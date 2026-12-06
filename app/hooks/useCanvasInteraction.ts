import { useRef, useCallback } from 'react';
import { RecognizedCard } from '../types';

interface UseCanvasInteractionProps {
    originalImage: HTMLImageElement | null;
    recognizedCards: RecognizedCard[];
    selectedCardIndex: number;
    onSelectCard: (index: number) => void;
}

export interface UseCanvasInteractionReturn {
    canvasRef: React.RefObject<HTMLCanvasElement | null>;
    containerRef: React.RefObject<HTMLDivElement | null>;
    handleMouseDown: (e: React.MouseEvent<HTMLCanvasElement>) => void;
}

export function useCanvasInteraction({
    originalImage,
    recognizedCards,
    selectedCardIndex,
    onSelectCard,
}: UseCanvasInteractionProps): UseCanvasInteractionReturn {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);

    const getMousePos = useCallback((e: React.MouseEvent) => {
        const canvas = canvasRef.current;
        if (!canvas) return { x: 0, y: 0 };
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        return {
            x: (e.clientX - rect.left) * scaleX,
            y: (e.clientY - rect.top) * scaleY,
        };
    }, []);

    const handleMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!originalImage || recognizedCards.length === 0) return;
        const { x, y } = getMousePos(e);

        let clickedIndex = -1;
        for (let i = recognizedCards.length - 1; i >= 0; i--) {
            const card = recognizedCards[i];
            if (x >= card.box.x1 && x <= card.box.x2 && y >= card.box.y1 && y <= card.box.y2) {
                clickedIndex = i;
                break;
            }
        }

        if (clickedIndex !== -1) {
            if (selectedCardIndex !== clickedIndex) {
                onSelectCard(clickedIndex);
            }
        } else {
            onSelectCard(-1);
        }
    }, [originalImage, recognizedCards, selectedCardIndex, getMousePos, onSelectCard]);

    return {
        canvasRef,
        containerRef,
        handleMouseDown,
    };
}
