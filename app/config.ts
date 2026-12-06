/**
 * 统一配置文件
 * 所有域名和外部服务地址都在这里管理
 */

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
  if (typeof window === 'undefined') return false;
  try {
    const lang = typeof navigator !== 'undefined' ? (navigator.language || '').toLowerCase() : '';
    if (lang.startsWith('zh')) return true;
    return new Date().getTimezoneOffset() === -480;
  } catch {
    return false;
  }
}

const EO_CIRCUIT_COOLDOWN_MS = 60_000;
let eoCircuitOpenUntil = 0;

export function resetApiCircuitForTests(): void {
  eoCircuitOpenUntil = 0;
}

/**
 * 智能分流 API 请求：
 * - 国内客户端优先请求 eo-api.get-deck.com（EdgeOne 亚太边缘函数 -> CF Workers），异常/熔断自动无缝回退 api.get-deck.com
 * - 海外客户端直接请求 api.get-deck.com
 */
export async function fetchApi(path: string, init?: RequestInit): Promise<Response> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const preferEo = isChinaNetworkClient() && Date.now() >= eoCircuitOpenUntil;

  if (preferEo) {
    try {
      const resp = await fetch(`${eoApiUrl}${normalizedPath}`, init);
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      const isGatewayHtmlError = !resp.ok && contentType.includes('text/html');
      const isUpstreamAppJsonError =
        (resp.status === 500 || resp.status === 503) && contentType.includes('application/json');
      if ((resp.status < 500 || isUpstreamAppJsonError) && resp.status !== 418 && !isGatewayHtmlError) {
        return resp;
      }
      eoCircuitOpenUntil = Date.now() + EO_CIRCUIT_COOLDOWN_MS;
    } catch {
      eoCircuitOpenUntil = Date.now() + EO_CIRCUIT_COOLDOWN_MS;
    }
  }

  return fetch(`${apiUrl}${normalizedPath}`, init);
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
