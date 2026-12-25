import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const browserSafeSrc = await readFile(new URL('../app/utils/browserSafe.ts', import.meta.url), 'utf8');
const browserSafeJs = ts.transpileModule(browserSafeSrc, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const browserSafeDataUrl = `data:text/javascript;base64,${Buffer.from(browserSafeJs).toString('base64')}`;

const configSrc = (await readFile(new URL('../app/config.ts', import.meta.url), 'utf8')).replace(
  "'./utils/browserSafe'",
  `'${browserSafeDataUrl}'`
);
const configJs = ts.transpileModule(configSrc, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const configDataUrl = `data:text/javascript;base64,${Buffer.from(configJs).toString('base64')}`;

const telemetrySrc = (await readFile(new URL('../app/utils/telemetry.ts', import.meta.url), 'utf8'))
  .replace("'../config'", `'${configDataUrl}'`)
  .replace("'./browserSafe'", `'${browserSafeDataUrl}'`);
const telemetryJs = ts.transpileModule(telemetrySrc, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const telemetryDataUrl = `data:text/javascript;base64,${Buffer.from(telemetryJs).toString('base64')}`;

const {
  configureTelemetryForTests,
  extractHumanCorrections,
  flushTelemetryNow,
  isOfficialTelemetryHost,
  isTelemetryEnabled,
  trackTelemetryEvent,
} = await import(telemetryDataUrl);

afterEach(() => {
  configureTelemetryForTests({ transport: null, enabled: null });
});

test('isOfficialTelemetryHost restricts telemetry to official domains and skips localhost / self-hosted forks', () => {
  assert.equal(isOfficialTelemetryHost('get-deck.com'), true);
  assert.equal(isOfficialTelemetryHost('www.get-deck.com'), true);
  assert.equal(isOfficialTelemetryHost('eo.get-deck.com'), true);
  assert.equal(isOfficialTelemetryHost('duellistbuild.top'), true);

  assert.equal(isOfficialTelemetryHost('localhost'), false);
  assert.equal(isOfficialTelemetryHost('127.0.0.1'), false);
  assert.equal(isOfficialTelemetryHost('my-fork.vercel.app'), false);
  assert.equal(isOfficialTelemetryHost('fakeget-deck.com'), false);
  // Node / SSR environment defaults to disabled
  assert.equal(isTelemetryEnabled(), false);
});

test('extractHumanCorrections captures only genuine human alt/replace fixes and deduplicates across exports', () => {
  const box = { x1: 0, y1: 0, x2: 10, y2: 10, conf: 0.9 };
  const cards = [
    // Untouched card
    {
      box,
      index: 0,
      initialCid: 14558,
      matches: [{ id: 14558, name: 'A', distance: 2, cardType: 'standard', dbHash: '' }],
      selectedMatchIndex: 0,
      hashStandard: '',
      hashPendulum: '',
    },
    // Fixed via alt match
    {
      box,
      index: 1,
      initialCid: 21443,
      matches: [
        { id: 21443, name: 'Wrong', distance: 9, cardType: 'standard', dbHash: '' },
        { id: 20500, name: 'Right', distance: 11, cardType: 'standard', dbHash: '' },
      ],
      selectedMatchIndex: 1,
      isEdited: true,
      correctionVia: 'alt',
      hashStandard: '',
      hashPendulum: '',
    },
    // Fixed via search replace
    {
      box,
      index: 2,
      initialCid: 9455,
      matches: [{ id: 12950, name: 'Replaced', distance: 0, cardType: 'standard', dbHash: '' }],
      selectedMatchIndex: 0,
      isEdited: true,
      correctionVia: 'replace',
      hashStandard: '',
      hashPendulum: '',
    },
    // Reverted back to original top-1 match -> must NOT count as misrecognition
    {
      box,
      index: 3,
      initialCid: 13631,
      matches: [{ id: 13631, name: 'Same', distance: 4, cardType: 'standard', dbHash: '' }],
      selectedMatchIndex: 0,
      isEdited: true,
      correctionVia: 'alt',
      hashStandard: '',
      hashPendulum: '',
    },
    // Newly added / duplicated card without initialCid -> must NOT count as misrecognition
    {
      box,
      index: 4,
      initialCid: undefined,
      matches: [{ id: 20764, name: 'Added', distance: 0, cardType: 'standard', dbHash: '' }],
      selectedMatchIndex: 0,
      isEdited: true,
      correctionVia: 'replace',
      hashStandard: '',
      hashPendulum: '',
    },
  ];

  const reported = new Set();
  const firstExport = extractHumanCorrections(cards, reported);
  assert.deepEqual(firstExport, [
    { fromCid: 21443, toCid: 20500, via: 'alt' },
    { fromCid: 9455, toCid: 12950, via: 'replace' },
  ]);

  // Second export in the same session must not double-report already-recorded corrections
  const secondExport = extractHumanCorrections(cards, reported);
  assert.deepEqual(secondExport, []);
});

test('trackTelemetryEvent batches events asynchronously and fails silently on network errors', async () => {
  const sentBatches = [];
  configureTelemetryForTests({
    enabled: true,
    transport: async (events) => {
      sentBatches.push(events);
    },
  });

  trackTelemetryEvent({
    type: 'recognize_done',
    durationMs: 380,
    isNonMd: false,
    isManualCrop: false,
    device: 'desktop',
    previewMode: 'floating',
    locale: 'zh',
  });
  trackTelemetryEvent({
    type: 'export_code',
    corrections: [{ fromCid: 21443, toCid: 20500, via: 'alt' }],
  });

  // Not yet flushed synchronously during user action
  assert.equal(sentBatches.length, 0);

  flushTelemetryNow();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentBatches.length, 1);
  assert.equal(sentBatches[0].length, 2);
  assert.equal(sentBatches[0][0].type, 'recognize_done');
  assert.equal(sentBatches[0][1].type, 'export_code');

  // Verify transport failure never throws or crashes
  configureTelemetryForTests({
    enabled: true,
    transport: async () => {
      throw new Error('Simulated offline / adblocker');
    },
  });
  trackTelemetryEvent({ type: 'export_ydk' });
  assert.doesNotThrow(() => flushTelemetryNow());
  await new Promise((r) => setTimeout(r, 10));
});
