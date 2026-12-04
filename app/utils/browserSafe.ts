export function isAppleTouchDevice(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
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

    const armStallTimer = () => {
        clearStallTimer();
        stallTimer = setTimeout(() => {
            controller.abort(new Error(`Download stalled for ${stallTimeoutMs}ms`));
        }, stallTimeoutMs);
    };

    let response: Response;
    connectTimer = setTimeout(() => {
        controller.abort(new Error(`Connect timed out after ${connectTimeoutMs}ms`));
    }, connectTimeoutMs);

    try {
        response = await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearConnectTimer();
    }

    if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${url}`);
    }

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
}

export async function fetchTextWithStallTimeout(
    url: string,
    options: Omit<StreamTimeoutOptions, 'onProgress'>,
): Promise<string> {
    const bytes = await fetchBytesWithStallTimeout(url, options);
    return new TextDecoder().decode(bytes);
}
