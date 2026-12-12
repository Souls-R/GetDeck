import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../app/utils/recognitionProgress.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { createRecognitionProgress, EXPECTED_ORT_WASM_BYTES } = await import(
    `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

function tracker() {
    const events = [];
    const progress = createRecognitionProgress(event => events.push(event));
    return { ...progress, last: () => events.at(-1) };
}

test('gzip wire length is not the decoded WASM total, even with a cached model', async () => {
    const wasm = await stat(new URL('../public/ort-wasm-simd-threaded.wasm', import.meta.url));
    assert.equal(EXPECTED_ORT_WASM_BYTES, wasm.size);
    const p = tracker();
    p.onWasmProgress(3_648_803, 3_648_803);
    assert.equal(p.last().percent, null);
    p.onModelProgress({ stage: 'initialize', percent: null });
    assert.deepEqual(p.last(), { stage: 'download', percent: 30 });
    p.onWasmProgress(wasm.size, 3_648_803);
    assert.equal(p.last().percent, 99);
    p.onWasmReady();
    assert.equal(p.last().stage, 'prepare');
});

test('combined totals include completed downloads, excluding cached assets', () => {
    const p = tracker();
    p.onModelProgress({ stage: 'download', received: 1_000_000, total: 2_000_000 });
    assert.equal(p.last().percent, null);
    p.onWasmProgress(3_648_803, 3_648_803);
    assert.equal(p.last().percent, 33);
    p.onModelProgress({ stage: 'verify', received: 2_000_000, total: 2_000_000 });
    p.onModelProgress({ stage: 'initialize', percent: null });
    assert.equal(p.last().percent, 40);
    p.onWasmProgress(0);
    assert.equal(p.last().percent, 14);
    p.onWasmProgress(EXPECTED_ORT_WASM_BYTES);
    p.onWasmReady();
    assert.equal(p.last().percent, null);
});

test('cached WASM, unknown lengths, verification and model retry', () => {
    const p = tracker();
    p.onWasmReady();
    p.onModelProgress({ stage: 'download', received: 300, total: 0 });
    assert.equal(p.last().percent, null);
    p.onModelProgress({ stage: 'download', received: 300, total: 200 });
    assert.equal(p.last().percent, null);
    p.onModelProgress({ stage: 'verify', received: 300, total: 300 });
    assert.deepEqual(p.last(), { stage: 'verify', percent: null });
    p.onModelProgress({ stage: 'download', received: 20, total: 100 });
    assert.equal(p.last().percent, 20);
});
