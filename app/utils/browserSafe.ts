export function isAppleTouchDevice(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
}

export function isLikelyChinaClient(): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const lang = typeof navigator !== 'undefined' ? (navigator.language || '').toLowerCase() : '';
        if (lang.startsWith('zh')) return true;
        return new Date().getTimezoneOffset() === -480;
    } catch {
        return false;
    }
}

export function shouldSkipIdleWarmup(): boolean {
    if (typeof navigator === 'undefined') return false;
    const conn = (navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (!conn) return false;
    if (conn.saveData) return true;
    const eff = (conn.effectiveType || '').toLowerCase();
    return eff === 'slow-2g' || eff === '2g';
}

export function safeGetStorage(key: string): string | null {
    if (typeof window === 'undefined') return null;
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}

export function safeSetStorage(key: string, value: string): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(key, value);
    } catch {
        // Ignore SecurityError / QuotaExceededError in private browsing or restricted WebViews.
    }
}

export function createTimeoutSignal(ms: number): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController();
    const timer = setTimeout(() => {
        controller.abort(new Error(`Request timed out after ${ms}ms`));
    }, ms);
    return {
        signal: controller.signal,
        cleanup: () => clearTimeout(timer),
    };
}

export function isPageHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function waitUntilPageVisible(maxWaitMs = 60_000): Promise<void> {
    if (!isPageHidden() || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(fallbackTimer);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            resolve();
        };
        const onVisibilityChange = () => {
            if (!isPageHidden()) finish();
        };
        const fallbackTimer = setTimeout(finish, maxWaitMs);
        document.addEventListener('visibilitychange', onVisibilityChange);
    });
}

export function isTransientStreamError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { name?: string; message?: string };
    const name = err.name || '';
    const msg = err.message || '';
    if (name === 'AbortError' || name === 'TypeError') return true;
    return /aborted|BodyStreamBuffer|stalled|timed out|Failed to fetch|Load failed|network|incomplete|reset/i.test(msg);
}

export interface StreamTimeoutOptions {
    init?: RequestInit;
    connectTimeoutMs: number;
    stallTimeoutMs: number;
    onProgress?: (received: number, total: number) => void;
}

/**
 * Fetches bytes with separate connect (TTFB) and stream-stall (0 B/s idle) timeouts.
 * Never enforces a total-duration cap, so slow-but-flowing downloads always finish.
 */
export async function fetchBytesWithStallTimeout(
    url: string,
    options: StreamTimeoutOptions,
): Promise<Uint8Array> {
    const { init, connectTimeoutMs, stallTimeoutMs, onProgress } = options;
    const controller = new AbortController();

    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let phase: 'connect' | 'stream' | 'done' = 'connect';

    const clearConnectTimer = () => {
        if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
        }
    };

    const clearStallTimer = () => {
        if (stallTimer !== null) {
            clearTimeout(stallTimer);
            stallTimer = null;
        }
    };

    const armConnectTimer = () => {
        clearConnectTimer();
        if (isPageHidden()) return;
        connectTimer = setTimeout(() => {
            controller.abort(new Error(`Connect timed out after ${connectTimeoutMs}ms`));
        }, connectTimeoutMs);
    };

    const armStallTimer = () => {
        clearStallTimer();
        if (isPageHidden()) return;
        stallTimer = setTimeout(() => {
            controller.abort(new Error(`Download stalled for ${stallTimeoutMs}ms`));
        }, stallTimeoutMs);
    };

    const onVisibilityChange = () => {
        if (isPageHidden()) {
            clearConnectTimer();
            clearStallTimer();
        } else if (phase === 'connect') {
            armConnectTimer();
        } else if (phase === 'stream') {
            armStallTimer();
        }
    };

    const hasDocListener = typeof document !== 'undefined' && typeof document.addEventListener === 'function';
    if (hasDocListener) {
        document.addEventListener('visibilitychange', onVisibilityChange);
    }

    try {
        let response: Response;
        armConnectTimer();
        try {
            response = await fetch(url, { ...init, signal: controller.signal });
        } finally {
            clearConnectTimer();
        }

        if (!response.ok) {
            throw new Error(`HTTP ${response.status} for ${url}`);
        }

        phase = 'stream';
        const totalHeader = Number(response.headers.get('content-length'));
        const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

        if (!response.body) {
            armStallTimer();
            try {
                const buffer = await response.arrayBuffer();
                const bytes = new Uint8Array(buffer);
                onProgress?.(bytes.byteLength, total || bytes.byteLength);
                return bytes;
            } finally {
                clearStallTimer();
            }
        }

        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;

        try {
            while (true) {
                armStallTimer();
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                    chunks.push(value);
                    received += value.byteLength;
                    onProgress?.(received, total);
                }
            }
        } finally {
            clearStallTimer();
            reader.releaseLock();
        }

        const bytes = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return bytes;
    } finally {
        phase = 'done';
        clearConnectTimer();
        clearStallTimer();
        if (hasDocListener) {
            document.removeEventListener('visibilitychange', onVisibilityChange);
        }
    }
}

export async function fetchTextWithStallTimeout(
    url: string,
    options: Omit<StreamTimeoutOptions, 'onProgress'>,
): Promise<string> {
    const bytes = await fetchBytesWithStallTimeout(url, options);
    return new TextDecoder().decode(bytes);
}
