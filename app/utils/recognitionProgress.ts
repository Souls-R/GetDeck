import type { ModelProgress } from './modelLoader';

// Fetch exposes decoded bytes. The mirror's Content-Length describes gzip bytes
// and Content-Encoding may be hidden by CORS. Pinned to ORT 1.23.2.
export const EXPECTED_ORT_WASM_BYTES = 11_905_541;

export function createRecognitionProgress(report: (progress: ModelProgress) => void) {
    let model: ModelProgress = { stage: 'cache', percent: null };
    let wasmReceived: number | null = null;
    let wasmReady = false;

    function update() {
        const downloadingWasm = wasmReceived !== null && !wasmReady;
        if (downloadingWasm || model.stage === 'download') {
            // Wait for both cache decisions before assigning weights to downloads.
            const pending = model.stage === 'cache' || (wasmReceived === null && !wasmReady);
            const unknown = model.stage === 'download' && (!model.total || (model.received ?? 0) > model.total);
            const received = (model.received ?? 0) + (wasmReceived ?? 0);
            const total = (model.total ?? 0) + (wasmReceived === null ? 0 : EXPECTED_ORT_WASM_BYTES);
            const percent = pending || unknown || !total ? null : Math.min(99, Math.floor(received * 100 / total));
            report({ stage: 'download', percent });
        } else if (model.stage === 'verify') {
            report({ stage: 'verify', percent: null });
        } else if (model.stage === 'initialize') {
            report({ stage: 'prepare', percent: null });
        } else {
            report({ stage: 'cache', percent: null });
        }
    }

    return {
        onModelProgress(value: ModelProgress) {
            model = value.stage === 'initialize' ? { ...model, ...value } : value;
            update();
        },
        onWasmProgress(received: number) {
            wasmReceived = received;
            update();
        },
        onWasmReady() {
            wasmReady = true;
            update();
        },
    };
}
