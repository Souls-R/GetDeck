/**
 * 统一配置文件
 * 所有域名和外部服务地址都在这里管理
 */

import { isLikelyChinaClient } from './utils/browserSafe';

const isDev = process.env.NODE_ENV === 'development';

export const config = {
  // 主站域名
  siteUrl: isDev ? 'http://localhost:3000' : 'https://get-deck.com',

  // API 域名（Cloudflare 主源 / 海外与回退通道）
  apiUrl: 'https://api.get-deck.com',

  // 国内加速 API 域名（EdgeOne 边缘函数独立子域名）
  eoApiUrl: 'https://eo-api.get-deck.com',

  // CDN 域名
  cdnUrl: 'https://api.get-deck.com',
} as const;

// 便捷导出
export const { siteUrl, apiUrl, eoApiUrl, cdnUrl } = config;

// 卡组码生成与详情读取接口路径（已切至 Neuron v2 双请求极速链路）
export const DECK_CODE_API_PATH = '/v2/deck-code';
export const getDeckDetailApiPath = (code: string) => `/v2/deck/${encodeURIComponent(code)}`;

export function isChinaNetworkClient(): boolean {
  return isLikelyChinaClient();
}

const CHANNEL_CIRCUIT_COOLDOWN_MS = 60_000;
const CHANNEL_STICKY_TTL_MS = 10 * 60_000;

type ApiChannel = 'cf' | 'eo';

let preferredChannel: ApiChannel | null = null;
let preferredChannelUntil = 0;
const channelCircuitOpenUntil: Record<ApiChannel, number> = {
  cf: 0,
  eo: 0,
};

export function resetApiCircuitForTests(): void {
  preferredChannel = null;
  preferredChannelUntil = 0;
  channelCircuitOpenUntil.cf = 0;
  channelCircuitOpenUntil.eo = 0;
}

function getChannelBaseUrl(channel: ApiChannel): string {
  return channel === 'eo' ? eoApiUrl : apiUrl;
}

function isHealthyApiResponse(resp: Response): boolean {
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const isGatewayHtmlError = !resp.ok && contentType.includes('text/html');
  const isUpstreamAppJsonError =
    (resp.status === 500 || resp.status === 503) && contentType.includes('application/json');
  return (resp.status < 500 || isUpstreamAppJsonError) && resp.status !== 418 && !isGatewayHtmlError;
}

/**
 * 仅对轻量、幂等且不触发 Konami 请求的只读接口允许首请求并发竞速探路；
 * 生成卡组码（POST /v2/deck-code）与实时查卡组码（GET /v2/deck/:code）绝不并发双发。
 */
function isRaceSafeProbeRequest(normalizedPath: string, init?: RequestInit): boolean {
  const method = (init?.method || 'GET').toUpperCase();
  if (normalizedPath === '/stats' && method === 'GET') return true;
  if (normalizedPath === '/discover' && method === 'GET') return true;
  if (normalizedPath.startsWith('/cards/query') && (method === 'GET' || method === 'POST')) return true;
  return false;
}

function createLinkedAbortController(parentSignal?: AbortSignal | null): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  if (!parentSignal) {
    return { controller, cleanup: () => {} };
  }
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return { controller, cleanup: () => {} };
  }
  const onParentAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  return {
    controller,
    cleanup: () => parentSignal.removeEventListener('abort', onParentAbort),
  };
}

/**
 * 智能分流 API 请求：
 * - 海外客户端：直接请求 api.get-deck.com
 * - 国内客户端：
 *   1. 首屏轻量请求（/stats 或 /cards/query）自动并发竞速 api.get-deck.com 与 eo-api.get-deck.com，
 *      谁先健康返回就锁定为当前会话主通道（10 分钟有效）并立即取消慢侧请求；
 *   2. 写接口 / Konami 查询接口始终单路发送（未测速前默认走 eo-api 防墙保底），绝不双发；
 *   3. 任意已锁定主通道若后续出现网络阻断或网关 5xx/HTML 错误，自动开启 60s 熔断并无缝切换至备选通道重试。
 */
export async function fetchApi(path: string, init?: RequestInit): Promise<Response> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!isChinaNetworkClient()) {
    return fetch(`${apiUrl}${normalizedPath}`, init);
  }

  const now = Date.now();
  const cfHealthy = now >= channelCircuitOpenUntil.cf;
  const eoHealthy = now >= channelCircuitOpenUntil.eo;
  const hasLockedWinner =
    preferredChannel !== null &&
    now < preferredChannelUntil &&
    now >= channelCircuitOpenUntil[preferredChannel];

  // 1. 尚未锁定最快通道、两端均未熔断且当前请求可安全竞速时：并发竞速选最快源
  if (!hasLockedWinner && cfHealthy && eoHealthy && isRaceSafeProbeRequest(normalizedPath, init)) {
    const cfLink = createLinkedAbortController(init?.signal);
    const eoLink = createLinkedAbortController(init?.signal);
    let lastBadResp: Response | null = null;

    const runLeg = async (
      channel: ApiChannel,
      own: AbortController,
      other: AbortController
    ): Promise<Response> => {
      try {
        const resp = await fetch(`${getChannelBaseUrl(channel)}${normalizedPath}`, {
          ...init,
          signal: own.signal,
        });
        if (own.signal.aborted) {
          throw new Error('Aborted after peer won race');
        }
        if (!isHealthyApiResponse(resp)) {
          if (!own.signal.aborted) {
            channelCircuitOpenUntil[channel] = Date.now() + CHANNEL_CIRCUIT_COOLDOWN_MS;
          }
          lastBadResp = resp;
          throw new Error(`Unhealthy gateway response (${resp.status}) from ${channel}`);
        }
        preferredChannel = channel;
        preferredChannelUntil = Date.now() + CHANNEL_STICKY_TTL_MS;
        other.abort();
        return resp;
      } catch (err) {
        if (!own.signal.aborted && !(init?.signal?.aborted)) {
          channelCircuitOpenUntil[channel] = Date.now() + CHANNEL_CIRCUIT_COOLDOWN_MS;
        }
        throw err;
      }
    };

    try {
      return await Promise.any([
        runLeg('cf', cfLink.controller, eoLink.controller),
        runLeg('eo', eoLink.controller, cfLink.controller),
      ]);
    } catch (err) {
      if (init?.signal?.aborted) {
        throw err;
      }
      if (lastBadResp) {
        return lastBadResp;
      }
      throw err;
    } finally {
      cfLink.cleanup();
      eoLink.cleanup();
    }
  }

  // 2. 单路执行 + 双向故障转移（写操作、Konami 查询或已锁定最优通道后）
  let primary: ApiChannel;
  if (hasLockedWinner && preferredChannel) {
    primary = preferredChannel;
  } else if (eoHealthy && !cfHealthy) {
    primary = 'eo';
  } else if (cfHealthy && !eoHealthy) {
    primary = 'cf';
  } else {
    // 尚未测速且当前请求不可并发双发（如直接打开 /deck/?code=... 或首次直接 POST /v2/deck-code）：优先走防墙通道 eo
    primary = 'eo';
  }
  const backup: ApiChannel = primary === 'eo' ? 'cf' : 'eo';

  try {
    const resp = await fetch(`${getChannelBaseUrl(primary)}${normalizedPath}`, init);
    if (isHealthyApiResponse(resp)) {
      return resp;
    }
    channelCircuitOpenUntil[primary] = Date.now() + CHANNEL_CIRCUIT_COOLDOWN_MS;
    if (preferredChannel === primary) {
      preferredChannel = backup;
      preferredChannelUntil = Date.now() + CHANNEL_STICKY_TTL_MS;
    }
  } catch (err) {
    if (init?.signal?.aborted) {
      throw err;
    }
    channelCircuitOpenUntil[primary] = Date.now() + CHANNEL_CIRCUIT_COOLDOWN_MS;
    if (preferredChannel === primary) {
      preferredChannel = backup;
      preferredChannelUntil = Date.now() + CHANNEL_STICKY_TTL_MS;
    }
  }

  const backupResp = await fetch(`${getChannelBaseUrl(backup)}${normalizedPath}`, init);
  if (isHealthyApiResponse(backupResp)) {
    preferredChannel = backup;
    preferredChannelUntil = Date.now() + CHANNEL_STICKY_TTL_MS;
  }
  return backupResp;
}

// 卡图多语言 URL
type CardImageLang = 'zh' | 'ja' | 'en';
const CARD_IMAGE_LANG_FALLBACK: Record<string, CardImageLang> = { zh: 'zh', ja: 'ja', en: 'en' };

/**
 * 带 CORS 响应头的卡图地址（用于 ShareModal Canvas 导出分享长图、海外客户端、英文卡图及异常回退）
 */
export const getCorsCardImageUrl = (id: number, locale: string) =>
  `https://img.get-deck.com/${CARD_IMAGE_LANG_FALLBACK[locale] ?? 'zh'}/${id}`;

/**
 * 日常展示卡图地址：
 * - 国内客户端浏览中文(zh) / 日文(ja)卡图直接走百鸽又拍云大陆 CDN（省内节点 0.1s 级）
 * - 海外客户端或英文(en)卡图走 img.get-deck.com
 */
export const getCardImageUrl = (id: number, locale: string) => {
  const lang = CARD_IMAGE_LANG_FALLBACK[locale] ?? 'zh';
  if (lang !== 'en' && isChinaNetworkClient()) {
    const upyunDir = lang === 'ja' ? 'jp' : 'sc';
    return `https://cdn.233.momobako.com/ygoimg/${upyunDir}/${id}.webp`;
  }
  return `https://img.get-deck.com/${lang}/${id}`;
};

/**
 * 缩略图展示地址：
 * - 国内客户端优先使用又拍云服务端 Lanczos 预缩放规格（!half = 200x290 约 12KB，!thumb2 = 82x120 约 3.5KB），
 *   既避免原图 680x986 在浏览器大幅缩小产生高频采样噪点，也将整套卡组加载体积缩减 90%+
 * - 海外客户端或英文卡图回退 img.get-deck.com
 */
export const getCardThumbnailUrl = (
  id: number,
  locale: string,
  size: 'half' | 'mini' = 'half'
) => {
  const lang = CARD_IMAGE_LANG_FALLBACK[locale] ?? 'zh';
  if (lang !== 'en' && isChinaNetworkClient()) {
    const upyunDir = lang === 'ja' ? 'jp' : 'sc';
    const suffix = size === 'mini' ? '!thumb2' : '!half';
    return `https://cdn.233.momobako.com/ygoimg/${upyunDir}/${id}.webp${suffix}`;
  }
  return `https://img.get-deck.com/${lang}/${id}`;
};

/**
 * 从又拍云 URL 推导 img.get-deck.com 兜底 URL（若百鸽尚未收录极新卡返回 404 时自动回退）
 */
export function resolveFallbackCardImageUrl(currentSrc: string): string | null {
  const m = currentSrc.match(
    /^https:\/\/cdn\.233\.momobako\.com\/ygoimg\/(sc|jp)\/(\d+)\.webp(?:!(?:half|thumb2|thumb))?$/
  );
  if (!m) return null;
  const lang = m[1] === 'jp' ? 'ja' : 'zh';
  return `https://img.get-deck.com/${lang}/${m[2]}`;
}
