/**
 * Open-Source Anonymous UX & Recognition Quality Telemetry
 *
 * Privacy & Performance Principles:
 * 1. Strictly Anonymous: Never collects user IDs, session IDs, cookies, IP addresses,
 *    device fingerprints, uploaded images, image hashes/filenames, or deck card lists.
 * 2. Respects Privacy Signals: Automatically disabled when `Do Not Track` (`navigator.doNotTrack === '1'`),
 *    `Global Privacy Control` (`navigator.globalPrivacyControl === true`), or local opt-out
 *    (`localStorage.getItem('getdeck-disable-telemetry') === '1'`) is set.
 * 3. Self-Host Friendly: Disabled automatically on `localhost` and third-party self-hosted domains
 *    unless explicitly opted in via `NEXT_PUBLIC_ENABLE_TELEMETRY=1`.
 * 4. Zero UX Impact: Events are buffered in memory and flushed lazily during browser idle time
 *    (`requestIdleCallback` + `keepalive: true`), failing silently on network errors or blockers.
 */

import { fetchApi } from '../config';
import type { RecognizedCard } from '../types';
import { safeGetStorage } from './browserSafe';

export const TELEMETRY_API_PATH = '/v2/telemetry';
export const TELEMETRY_OPT_OUT_KEY = 'getdeck-disable-telemetry';

export type TelemetryDevice = 'desktop' | 'mobile';
export type TelemetryPreviewMode = 'floating' | 'sidebar';
export type TelemetryLocale = 'zh' | 'ja' | 'en';
export type TelemetryEventType =
  | 'recognize_done'
  | 'ydk_import'
  | 'export_code'
  | 'export_ydk'
  | 'export_share'
  | 'corrections';

export interface TelemetryCorrection {
  fromCid: number;
  toCid: number;
  via: 'alt' | 'replace';
}

export interface TelemetryEvent {
  type: TelemetryEventType;
  durationMs?: number;
  isNonMd?: boolean;
  isManualCrop?: boolean;
  device?: TelemetryDevice;
  previewMode?: TelemetryPreviewMode;
  locale?: TelemetryLocale;
  corrections?: TelemetryCorrection[];
}

const OFFICIAL_TELEMETRY_DOMAINS = ['get-deck.com', 'get-deck.tech', 'duellistbuild.top'];
const MAX_PENDING_EVENTS = 12;
const MAX_CORRECTIONS_PER_FLUSH = 6;
const FLUSH_DEBOUNCE_MS = 2000;

type TelemetryTransport = (events: TelemetryEvent[]) => Promise<void>;

let customTransportForTests: TelemetryTransport | null = null;
let forceEnableForTests: boolean | null = null;
let pendingQueue: TelemetryEvent[] = [];
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let idleCallbackId: number | null = null;
let visibilityListenerAttached = false;

export function isOfficialTelemetryHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  return OFFICIAL_TELEMETRY_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function isTelemetryEnabled(): boolean {
  if (forceEnableForTests !== null) {
    return forceEnableForTests;
  }
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (nav.doNotTrack === '1' || nav.globalPrivacyControl === true) {
    return false;
  }
  if (safeGetStorage(TELEMETRY_OPT_OUT_KEY) === '1') {
    return false;
  }
  if (process.env.NEXT_PUBLIC_ENABLE_TELEMETRY === '1') {
    return true;
  }
  return isOfficialTelemetryHost(window.location?.hostname || '');
}

/**
 * Extracts human-verified misrecognition correction pairs (`initialCid -> selectedCid`)
 * that have not yet been reported in the current editing session.
 */
export function extractHumanCorrections(
  cards: readonly RecognizedCard[],
  reportedKeys?: Set<string>
): TelemetryCorrection[] {
  const corrections: TelemetryCorrection[] = [];
  for (const card of cards) {
    if (corrections.length >= MAX_CORRECTIONS_PER_FLUSH) break;
    const fromCid = card.initialCid;
    const toCid = card.matches[card.selectedMatchIndex]?.id;
    const via = card.correctionVia;
    if (
      typeof fromCid !== 'number' ||
      typeof toCid !== 'number' ||
      !Number.isInteger(fromCid) ||
      !Number.isInteger(toCid) ||
      fromCid <= 0 ||
      toCid <= 0 ||
      fromCid === toCid ||
      (via !== 'alt' && via !== 'replace')
    ) {
      continue;
    }
    const dedupKey = `${card.index}:${fromCid}:${toCid}:${via}`;
    if (reportedKeys?.has(dedupKey)) {
      continue;
    }
    reportedKeys?.add(dedupKey);
    corrections.push({ fromCid, toCid, via });
  }
  return corrections;
}

function clearScheduledFlush(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (idleCallbackId !== null && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
    window.cancelIdleCallback(idleCallbackId);
    idleCallbackId = null;
  }
}

export function flushTelemetryNow(): void {
  clearScheduledFlush();
  if (pendingQueue.length === 0) return;

  const batch = pendingQueue.splice(0, MAX_PENDING_EVENTS);
  const send: TelemetryTransport =
    customTransportForTests ??
    (async (events) => {
      await fetchApi(TELEMETRY_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events }),
        keepalive: true,
      });
    });

  void send(batch).catch(() => {
    // Silent fire-and-forget: telemetry failures must never surface to users or retry
  });
}

function ensureVisibilityFlushListener(): void {
  if (visibilityListenerAttached || typeof document === 'undefined') return;
  visibilityListenerAttached = true;
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') {
        flushTelemetryNow();
      }
    },
    { passive: true }
  );
}

function scheduleIdleFlush(): void {
  if (debounceTimer !== null || idleCallbackId !== null) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      idleCallbackId = window.requestIdleCallback(
        () => {
          idleCallbackId = null;
          flushTelemetryNow();
        },
        { timeout: 1500 }
      );
    } else {
      flushTelemetryNow();
    }
  }, FLUSH_DEBOUNCE_MS);
}

export function trackTelemetryEvent(event: TelemetryEvent): void {
  if (!isTelemetryEnabled()) return;
  ensureVisibilityFlushListener();
  if (pendingQueue.length >= MAX_PENDING_EVENTS) {
    pendingQueue.shift();
  }
  pendingQueue.push(event);
  scheduleIdleFlush();
}

export function configureTelemetryForTests(options: {
  transport?: TelemetryTransport | null;
  enabled?: boolean | null;
}): void {
  clearScheduledFlush();
  pendingQueue = [];
  customTransportForTests = options.transport ?? null;
  forceEnableForTests = options.enabled ?? null;
}
