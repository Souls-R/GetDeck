'use client';

import { useEffect } from 'react';

/**
 * Prevents accidental mobile swipe-back from discarding active canvas work when there is no prior in-app history.
 * Only active when `enabled` is true, and preserves Next.js internal history.state fields.
 */
export function usePreventSwipeBack(enabled: boolean = true) {
    useEffect(() => {
        if (!enabled) return;

        const pushGuard = () => {
            const current =
                history.state && typeof history.state === 'object' ? history.state : {};
            if (!current.__guard) {
                history.pushState({ ...current, __guard: true }, '');
            }
        };

        pushGuard();

        const onPop = () => {
            const current =
                history.state && typeof history.state === 'object' ? history.state : {};
            if (!current.__guard) {
                history.pushState({ ...current, __guard: true }, '');
            }
        };

        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, [enabled]);
}
