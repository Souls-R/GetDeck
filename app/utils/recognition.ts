import type * as ort from 'onnxruntime-web/wasm';
import { Box } from '../types';

export const INPUT_SIZE = 1280;
export const CONF_THRESHOLD = 0.7;
export const COARSE_CONF_THRESHOLD = 0.28;
export const IOU_THRESHOLD = 0.5;

export const STANDARD_CARD = { width: 130, height: 186, left: 16, top: 34, right: 114, bottom: 131 };
export const PENDULUM_CARD = { width: 405, height: 591, left: 26, top: 106, right: 379, bottom: 367 };

// 多采样偏移量：在多个位置采样以找到最佳匹配（解决 1-2 像素检测误差问题）
export const SAMPLE_OFFSETS = [
    { dx: 0, dy: 0 },   // 原始位置
    { dx: -1, dy: 0 },  // 左移 1 像素
    { dx: 1, dy: 0 },   // 右移 1 像素
    { dx: 0, dy: -1 },  // 上移 1 像素
    { dx: 0, dy: 1 },   // 下移 1 像素
];

// 性能优化：如果匹配距离小于此阈值，则认为匹配足够好，不再进行多采样
export const EARLY_EXIT_DISTANCE = 50;

// 标准裁剪距离 <= 32 bit (256-bit pHash 87.5%+ 吻合) 时必为非灵摆卡，可安全跳过灵摆二次裁剪与检索
export const PENDULUM_SKIP_DISTANCE = 32;

export interface ImageRect {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

const INV_255 = 1 / 255;
const LETTERBOX_GRAY_NORM = 128 * INV_255;
const PLANE_SIZE = INPUT_SIZE * INPUT_SIZE;

let sharedPreprocessCanvas: HTMLCanvasElement | null = null;
let sharedPreprocessCtx: CanvasRenderingContext2D | null = null;
let sharedPreprocessFloat32: Float32Array | null = null;

let sharedThumbCanvas: HTMLCanvasElement | null = null;
let sharedThumbCtx: CanvasRenderingContext2D | null = null;

function median(values: number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 在 <= 180px 缩略图像素空间内 (< 0.6ms) 快速剥离纯色黑边并定位高密度卡组网格窗口：
 * - 让 16:9 / 4:3 / 带左侧详情栏的 MD 全屏截图以及手机竖屏黑边截图在【单遍 YOLO 推理】内直接跑满 1280 分辨率，无需双倍推理耗时。
 */
export function locateFastPreRoiFromRgba(
    rgba: Uint8ClampedArray | Uint8Array,
    sw: number,
    sh: number,
    origW: number,
    origH: number
): ImageRect {
    if (sw < 16 || sh < 16 || origW < 32 || origH < 32) {
        return { x1: 0, y1: 0, x2: origW, y2: origH };
    }

    const lum = new Float32Array(sw * sh);
    const sat = new Float32Array(sw * sh);
    for (let i = 0, p = 0; i < sw * sh; i++, p += 4) {
        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];
        lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
        const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
        sat[i] = maxC - minC;
    }

    const isUniformRow = (y: number): boolean => {
        let sum = 0;
        let sum2 = 0;
        const off = y * sw;
        for (let x = 0; x < sw; x++) {
            const v = lum[off + x];
            sum += v;
            sum2 += v * v;
        }
        const mean = sum / sw;
        return Math.sqrt(Math.max(0, sum2 / sw - mean * mean)) < 6.5;
    };

    const isUniformCol = (x: number, y0: number, y1: number): boolean => {
        const cnt = Math.max(1, y1 - y0);
        let sum = 0;
        let sum2 = 0;
        for (let y = y0; y < y1; y++) {
            const v = lum[y * sw + x];
            sum += v;
            sum2 += v * v;
        }
        const mean = sum / cnt;
        return Math.sqrt(Math.max(0, sum2 / cnt - mean * mean)) < 6.5;
    };

    let ty0 = 0;
    let ty1 = sh;
    while (ty0 < sh * 0.42 && isUniformRow(ty0)) ty0++;
    while (ty1 > sh * 0.58 && isUniformRow(ty1 - 1)) ty1--;

    let tx0 = 0;
    let tx1 = sw;
    while (tx0 < sw * 0.42 && isUniformCol(tx0, ty0, ty1)) tx0++;
    while (tx1 > sw * 0.58 && isUniformCol(tx1 - 1, ty0, ty1)) tx1--;

    ty0 = Math.max(0, ty0 - 2);
    ty1 = Math.min(sh, ty1 + 2);
    tx0 = Math.max(0, tx0 - 1);
    tx1 = Math.min(sw, tx1 + 1);

    let wx0 = tx0;
    let wx1 = tx1;
    let wy0 = ty0;
    let wy1 = ty1;

    const remW = ((tx1 - tx0) / sw) * origW;
    const remH = ((ty1 - ty0) / sh) * origH;
    const aspect = remW / Math.max(1, remH);

    // 宽屏截图 (如 16:9 / 16:10 / 4:3 MD 全屏构筑界面)：
    // 将高度 [14%..86%] 划分为上/中/下三段，真实多行卡组列在至少两段内同时具备高边缘与色彩能量，
    // 而左侧详情栏仅顶部有一张预览图、中下段为纯灰白文字，能量自动归零；再按暗色面板间距切分出完整卡组列区间，绝不固定宽度裁切第 12 列
    if (aspect > 1.18) {
        const subH = ty1 - ty0;
        const subW = tx1 - tx0;
        const b0 = ty0 + Math.floor(subH * 0.14);
        const b1 = ty0 + Math.floor(subH * 0.38);
        const b2 = ty0 + Math.floor(subH * 0.62);
        const b3 = ty0 + Math.floor(subH * 0.86);

        const bandEnergy = (x: number, yA: number, yB: number): number => {
            const ya = Math.max(1, yA);
            const yb = Math.min(sh - 1, yB);
            if (yb <= ya) return 0;
            let s = 0;
            for (let y = ya; y < yb; y++) {
                const idx = y * sw + x;
                const gx = Math.abs(lum[idx + 1] - lum[idx - 1]);
                const gy = Math.abs(lum[idx + sw] - lum[idx - sw]);
                const monoContrast = lum[idx] > 105 ? Math.min(90, (gx + gy) * 0.85) : 0;
                const c = Math.max(sat[idx], monoContrast);
                s +=
                    (Math.min(80, gx) * 0.4 + Math.min(80, gy) * 0.25) *
                        (0.25 + Math.min(90, c) / 60) +
                    Math.min(90, c) * 0.75;
            }
            return s / (yb - ya);
        };

        const rawCol = new Float32Array(sw);
        for (let x = Math.max(1, tx0); x < Math.min(sw - 1, tx1); x++) {
            const e1 = bandEnergy(x, b0, b1);
            const e2 = bandEnergy(x, b1, b2);
            const e3 = bandEnergy(x, b2, b3);
            const maxBand = Math.max(e1, e2, e3);
            const midVal =
                e1 >= e2
                    ? e2 >= e3
                        ? e2
                        : e1 >= e3
                          ? e3
                          : e1
                    : e1 >= e3
                      ? e1
                      : e2 >= e3
                        ? e3
                        : e2;
            // 75% 中位数抑制左侧单卡详情栏，25% 峰值保留仅 1-2 行的未满编中心卡组信号
            rawCol[x] = midVal * 0.75 + maxBand * 0.25;
        }

        // 采用紧凑 3 点核 [0.25, 0.5, 0.25] 平滑，防止 5 点均值将 MD 三栏构筑界面的窄暗色分界槽（5-7px）抹平粘连
        const smooth = new Float32Array(sw);
        let maxScore = 0;
        for (let x = tx0; x < tx1; x++) {
            let acc = rawCol[x] * 0.5;
            let wsum = 0.5;
            if (x - 1 >= tx0) {
                acc += rawCol[x - 1] * 0.25;
                wsum += 0.25;
            }
            if (x + 1 < tx1) {
                acc += rawCol[x + 1] * 0.25;
                wsum += 0.25;
            }
            smooth[x] = acc / wsum;
            if (smooth[x] > maxScore) maxScore = smooth[x];
        }

        if (maxScore > 8) {
            const thresh = maxScore * 0.34;
            const maxGap = 1;
            const segs: [number, number][] = [];
            let curStart = -1;
            let gap = 0;
            for (let x = tx0; x < tx1; x++) {
                if (smooth[x] >= thresh) {
                    if (curStart === -1) curStart = x;
                    gap = 0;
                } else if (curStart !== -1) {
                    gap++;
                    if (gap > maxGap) {
                        segs.push([curStart, x - gap + 1]);
                        curStart = -1;
                        gap = 0;
                    }
                }
            }
            if (curStart !== -1) segs.push([curStart, tx1 - gap]);

            const minPanelW = Math.max(4, Math.floor(subW * 0.08));
            const panelSegs = segs.filter(([s0, s1]) => s1 - s0 >= minPanelW);

            let bestIdx = -1;
            let bestRank = -1;
            for (let i = 0; i < panelSegs.length; i++) {
                const [s0, s1] = panelSegs[i];
                const segW = s1 - s0;
                let sum = 0;
                for (let x = s0; x < s1; x++) sum += smooth[x];
                const avgE = sum / Math.max(1, segW);
                // 宽度主导评分：10-12 列主卡组区（占宽 ~40-60%）始终优于左侧详情栏（~21-31%）与右侧卡片列表（~27%）
                const rank = Math.pow(segW, 1.35) * Math.sqrt(Math.max(0, avgE));
                if (rank > bestRank) {
                    bestRank = rank;
                    bestIdx = i;
                }
            }

            if (bestIdx !== -1) {
                const [s0, s1] = panelSegs[bestIdx];
                if (s1 - s0 >= subH * 0.42) {
                    const padCols = Math.ceil(subH * 0.07);
                    let leftLim = tx0;
                    let rightLim = tx1;

                    // 若左右紧邻其他 UI 面板（如左侧卡片详情栏、右侧「卡片列表」卡库栏），外扩边界严格停在两面板之间的暗色波谷中心，绝不越界切入邻栏产生半张残卡
                    if (bestIdx > 0) {
                        const prevEnd = panelSegs[bestIdx - 1][1];
                        let vLeft = prevEnd;
                        let minV = Infinity;
                        for (let x = prevEnd; x <= s0; x++) {
                            if (smooth[x] < minV) {
                                minV = smooth[x];
                                vLeft = x;
                            }
                        }
                        leftLim = Math.max(leftLim, vLeft);
                    }
                    if (bestIdx + 1 < panelSegs.length) {
                        const nextStart = panelSegs[bestIdx + 1][0];
                        let vRight = s1;
                        let minV = Infinity;
                        for (let x = s1; x <= nextStart; x++) {
                            if (smooth[x] < minV) {
                                minV = smooth[x];
                                vRight = x;
                            }
                        }
                        rightLim = Math.min(rightLim, vRight);
                    }

                    wx0 = Math.max(leftLim, s0 - padCols);
                    wx1 = Math.min(rightLim, s1 + padCols);
                }
            }
        }
    } else if (aspect < 0.72) {
        // 细长竖屏图 (aspect < 0.72)：同时兼容「顶底含聊天/评论区的手机全屏截图」与「Neuron/竖向预裁剪长卡组图」
        // 采用色彩饱和度加权边缘能量做无固定高度上限的连续行段聚合（自动跨越主/额外分界栏，绝不截断竖向预裁剪卡组）
        const subW = tx1 - tx0;
        const subH = ty1 - ty0;
        const xStart = Math.max(1, tx0 + Math.floor(subW * 0.05));
        const xEnd = Math.min(sw - 1, tx1 - Math.floor(subW * 0.05));

        if (xEnd > xStart && subH > 12) {
            const rawRow = new Float32Array(sh);
            const spanW = xEnd - xStart;
            for (let y = Math.max(1, ty0); y < Math.min(sh - 1, ty1); y++) {
                let s = 0;
                for (let x = xStart; x < xEnd; x++) {
                    const idx = y * sw + x;
                    const gx = Math.abs(lum[idx + 1] - lum[idx - 1]);
                    const gy = Math.abs(lum[idx + sw] - lum[idx - sw]);
                    const c = sat[idx];
                    s +=
                        (Math.min(80, gx) * 0.4 + Math.min(80, gy) * 0.25) *
                            (0.25 + Math.min(90, c) / 60) +
                        Math.min(90, c) * 0.75;
                }
                rawRow[y] = s / spanW;
            }

            const smoothRadius = subH >= 120 ? 2 : 1;
            const smooth = new Float32Array(sh);
            let maxScore = 0;
            for (let y = ty0; y < ty1; y++) {
                let acc = 0;
                let cnt = 0;
                for (let k = -smoothRadius; k <= smoothRadius; k++) {
                    const ny = y + k;
                    if (ny >= ty0 && ny < ty1) {
                        acc += rawRow[ny];
                        cnt++;
                    }
                }
                smooth[y] = acc / Math.max(1, cnt);
                if (smooth[y] > maxScore) maxScore = smooth[y];
            }

            if (maxScore > 8) {
                const thresh = maxScore * 0.22;
                const maxGap = Math.max(4, Math.round(subW * 0.3));
                const segs: [number, number, number][] = [];
                let curStart = -1;
                let gap = 0;
                for (let y = ty0; y < ty1; y++) {
                    if (smooth[y] >= thresh) {
                        if (curStart === -1) curStart = y;
                        gap = 0;
                    } else if (curStart !== -1) {
                        gap++;
                        if (gap > maxGap) {
                            const sEnd = y - gap + 1;
                            let sum = 0;
                            for (let r = curStart; r < sEnd; r++) sum += smooth[r];
                            segs.push([curStart, sEnd, sum]);
                            curStart = -1;
                            gap = 0;
                        }
                    }
                }
                if (curStart !== -1) {
                    const sEnd = ty1 - gap;
                    let sum = 0;
                    for (let r = curStart; r < sEnd; r++) sum += smooth[r];
                    segs.push([curStart, sEnd, sum]);
                }

                let bestIdx = -1;
                let bestEnergy = -1;
                for (let i = 0; i < segs.length; i++) {
                    if (segs[i][2] > bestEnergy) {
                        bestEnergy = segs[i][2];
                        bestIdx = i;
                    }
                }

                if (bestIdx !== -1) {
                    let m0 = segs[bestIdx][0];
                    let m1 = segs[bestIdx][1];
                    const minSubLen = Math.max(3, Math.round(subW * 0.1));
                    const mergeDist = Math.max(6, Math.round(subW * 0.4));
                    for (let i = 0; i < segs.length; i++) {
                        if (i === bestIdx) continue;
                        const [s0, s1, sSum] = segs[i];
                        const sLen = s1 - s0;
                        if (
                            sLen >= minSubLen &&
                            sSum / Math.max(1, sLen) >= maxScore * 0.3 &&
                            (Math.abs(m0 - s1) <= mergeDist || Math.abs(s0 - m1) <= mergeDist)
                        ) {
                            m0 = Math.min(m0, s0);
                            m1 = Math.max(m1, s1);
                        }
                    }

                    if (m1 - m0 >= subW * 0.45) {
                        const padRows = Math.ceil(subW * 0.08);
                        wy0 = Math.max(ty0, m0 - padRows);
                        wy1 = Math.min(ty1, m1 + padRows);
                    }
                }
            }
        }
    }

    let rx1 = Math.max(0, Math.round((wx0 / sw) * origW));
    let ry1 = Math.max(0, Math.round((wy0 / sh) * origH));
    let rx2 = Math.min(origW, Math.round((wx1 / sw) * origW));
    let ry2 = Math.min(origH, Math.round((wy1 / sh) * origH));

    // 若边缘裁剪幅度不足 3.5%（即用户已提前紧贴卡组边缘裁剪好），直接吸附回原图边界，避免削掉最外圈卡框像素
    if (rx1 <= origW * 0.035) rx1 = 0;
    if (ry1 <= origH * 0.035) ry1 = 0;
    if (rx2 >= origW * 0.965) rx2 = origW;
    if (ry2 >= origH * 0.965) ry2 = origH;

    return { x1: rx1, y1: ry1, x2: rx2, y2: ry2 };
}

export function locateFastPreRoi(image: HTMLImageElement | HTMLCanvasElement): ImageRect {
    const origW = image.width;
    const origH = image.height;
    const maxDim = 220;
    const ds = Math.min(1, maxDim / Math.max(1, origW, origH));
    const sw = Math.max(16, Math.round(origW * ds));
    const sh = Math.max(16, Math.round(origH * ds));

    if (!sharedThumbCanvas || !sharedThumbCtx) {
        sharedThumbCanvas = document.createElement('canvas');
        sharedThumbCtx = sharedThumbCanvas.getContext('2d', { willReadFrequently: true })!;
    }
    sharedThumbCanvas.width = sw;
    sharedThumbCanvas.height = sh;
    sharedThumbCtx.drawImage(image, 0, 0, sw, sh);
    const imgData = sharedThumbCtx.getImageData(0, 0, sw, sh);
    return locateFastPreRoiFromRgba(imgData.data, sw, sh, origW, origH);
}

/**
 * 复用 1280x1280 预分配画布与 Float32Array（消除每次 26MB 堆内存分配与 GC 卡顿），支持原图任意子区域直绘
 */
export function preprocessImageRegion(
    image: HTMLImageElement | HTMLCanvasElement,
    region?: ImageRect
): {
    float32Data: Float32Array;
    dims: [1, 3, number, number];
    scale: number;
    padX: number;
    padY: number;
    region: ImageRect;
} {
    const rx1 = region ? region.x1 : 0;
    const ry1 = region ? region.y1 : 0;
    const rx2 = region ? region.x2 : image.width;
    const ry2 = region ? region.y2 : image.height;
    const rw = Math.max(1, rx2 - rx1);
    const rh = Math.max(1, ry2 - ry1);

    if (!sharedPreprocessCanvas || !sharedPreprocessCtx) {
        sharedPreprocessCanvas = document.createElement('canvas');
        sharedPreprocessCanvas.width = INPUT_SIZE;
        sharedPreprocessCanvas.height = INPUT_SIZE;
        sharedPreprocessCtx = sharedPreprocessCanvas.getContext('2d', {
            willReadFrequently: true,
        })!;
    }
    if (!sharedPreprocessFloat32) {
        sharedPreprocessFloat32 = new Float32Array(3 * PLANE_SIZE);
    }

    const scale = Math.min(INPUT_SIZE / rw, INPUT_SIZE / rh);
    const newW = Math.max(1, Math.min(INPUT_SIZE, Math.round(rw * scale)));
    const newH = Math.max(1, Math.min(INPUT_SIZE, Math.round(rh * scale)));
    const padX = Math.floor((INPUT_SIZE - newW) / 2);
    const padY = Math.floor((INPUT_SIZE - newH) / 2);

    const ctx = sharedPreprocessCtx;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
    ctx.drawImage(image, rx1, ry1, rw, rh, padX, padY, newW, newH);

    const data = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
    const float32Data = sharedPreprocessFloat32;

    if (newW < INPUT_SIZE || newH < INPUT_SIZE) {
        float32Data.fill(LETTERBOX_GRAY_NORM);
    }

    const gOffset = PLANE_SIZE;
    const bOffset = PLANE_SIZE * 2;
    const yEnd = padY + newH;
    const xEnd = padX + newW;

    for (let y = padY; y < yEnd; y++) {
        let pixIdx = y * INPUT_SIZE + padX;
        let rgbaIdx = pixIdx * 4;
        const rowEnd = y * INPUT_SIZE + xEnd;
        for (; pixIdx < rowEnd; pixIdx++, rgbaIdx += 4) {
            float32Data[pixIdx] = data[rgbaIdx] * INV_255;
            float32Data[gOffset + pixIdx] = data[rgbaIdx + 1] * INV_255;
            float32Data[bOffset + pixIdx] = data[rgbaIdx + 2] * INV_255;
        }
    }

    return {
        float32Data,
        dims: [1, 3, INPUT_SIZE, INPUT_SIZE],
        scale,
        padX,
        padY,
        region: { x1: rx1, y1: ry1, x2: rx2, y2: ry2 },
    };
}

export function preprocessImage(image: HTMLImageElement | HTMLCanvasElement): {
    float32Data: Float32Array;
    dims: [1, 3, number, number];
    scale: number;
    padX: number;
    padY: number;
} {
    const { float32Data, dims, scale, padX, padY } = preprocessImageRegion(image);
    return { float32Data, dims, scale, padX, padY };
}

export function postprocessYOLORegion(
    output: ort.Tensor,
    scale: number,
    padX: number,
    padY: number,
    origW: number,
    origH: number,
    regionOffset: { x1: number; y1: number } = { x1: 0, y1: 0 }
): { strictBoxes: Box[]; coarseBoxes: Box[] } {
    const data = output.data as Float32Array;
    const numBoxes = output.dims[2];
    const strictRaw: Box[] = [];
    const coarseRaw: Box[] = [];
    const ox = regionOffset.x1;
    const oy = regionOffset.y1;

    for (let i = 0; i < numBoxes; i++) {
        const conf = data[4 * numBoxes + i];
        if (conf < COARSE_CONF_THRESHOLD) continue;

        const cx = data[0 * numBoxes + i];
        const cy = data[1 * numBoxes + i];
        const w = data[2 * numBoxes + i];
        const h = data[3 * numBoxes + i];

        const x1 = Math.max(0, Math.min(origW, ox + (cx - w / 2 - padX) / scale));
        const y1 = Math.max(0, Math.min(origH, oy + (cy - h / 2 - padY) / scale));
        const x2 = Math.max(0, Math.min(origW, ox + (cx + w / 2 - padX) / scale));
        const y2 = Math.max(0, Math.min(origH, oy + (cy + h / 2 - padY) / scale));

        const box: Box = { x1, y1, x2, y2, conf };
        coarseRaw.push(box);
        if (conf >= CONF_THRESHOLD) {
            strictRaw.push(box);
        }
    }

    return {
        strictBoxes: nms(strictRaw, IOU_THRESHOLD),
        coarseBoxes: nms(coarseRaw, IOU_THRESHOLD),
    };
}

export function postprocessYOLO(
    output: ort.Tensor,
    scale: number,
    padX: number,
    padY: number,
    origW: number,
    origH: number
): Box[] {
    return postprocessYOLORegion(output, scale, padX, padY, origW, origH).strictBoxes;
}

/**
 * 提取符合卡牌长宽比、中位数面积且空间聚类的卡组网格内点（自动剔除左侧 3x 面积的预览大图与孤立场外小图标）
 */
export function filterGridInliers(boxes: Box[]): Box[] {
    const aspectOk = boxes.filter((b) => {
        const w = b.x2 - b.x1;
        const h = b.y2 - b.y1;
        return w > 6 && h > 8 && w / h >= 0.48 && w / h <= 0.92;
    });
    if (aspectOk.length < 6) return aspectOk;

    const medArea = median(aspectOk.map((b) => (b.x2 - b.x1) * (b.y2 - b.y1)));
    const sizeOk = aspectOk.filter((b) => {
        const area = (b.x2 - b.x1) * (b.y2 - b.y1);
        return area >= medArea * 0.48 && area <= medArea * 1.85;
    });
    if (sizeOk.length < 6) return sizeOk;

    const medH = median(sizeOk.map((b) => b.y2 - b.y1));
    const maxNeighborDist = medH * 3.2;
    return sizeOk.filter((b, i) => {
        const cx = (b.x1 + b.x2) / 2;
        const cy = (b.y1 + b.y2) / 2;
        for (let j = 0; j < sizeOk.length; j++) {
            if (i === j) continue;
            const ox = (sizeOk[j].x1 + sizeOk[j].x2) / 2;
            const oy = (sizeOk[j].y1 + sizeOk[j].y2) / 2;
            if (Math.hypot(cx - ox, cy - oy) <= maxNeighborDist) return true;
        }
        return false;
    });
}

/**
 * 剔除全屏截图中误混入结果集的左侧巨大卡片预览框、边缘裁切半张残框与微型场外 UI 图标
 */
export function stripGiantPreviewBoxes(boxes: Box[]): Box[] {
    if (boxes.length < 10) return boxes;
    const valid = boxes.filter((b) => b.x2 - b.x1 > 4 && b.y2 - b.y1 > 6);
    if (valid.length < 10) return valid;
    const medW = median(valid.map((b) => b.x2 - b.x1));
    const medH = median(valid.map((b) => b.y2 - b.y1));
    const medArea = median(valid.map((b) => (b.x2 - b.x1) * (b.y2 - b.y1)));
    if (medArea <= 0 || medW <= 0 || medH <= 0) return valid;
    return valid.filter((b) => {
        const w = b.x2 - b.x1;
        const h = b.y2 - b.y1;
        const area = w * h;
        const aspect = w / Math.max(1, h);
        return (
            area >= medArea * 0.42 &&
            area <= medArea * 2.05 &&
            w >= medW * 0.55 &&
            h >= medH * 0.55 &&
            aspect >= 0.42 &&
            aspect <= 0.98
        );
    });
}

/**
 * 判断首遍推理后是否仍存在低置信度漏检需要二阶段聚焦放大（兜底超大多显示器/画中画小卡组截图）
 */
export function computeStage2ZoomRoi(
    strictBoxes: Box[],
    coarseBoxes: Box[],
    activeRegion: ImageRect,
    origW: number,
    origH: number
): ImageRect | null {
    const inliers = filterGridInliers(coarseBoxes);
    if (inliers.length < 8) return null;
    const strictInliers = filterGridInliers(strictBoxes);

    const medW = median(inliers.map((b) => b.x2 - b.x1));
    const medH = median(inliers.map((b) => b.y2 - b.y1));

    const rx1 = Math.max(0, Math.round(Math.min(...inliers.map((b) => b.x1)) - medW * 1.35));
    const ry1 = Math.max(0, Math.round(Math.min(...inliers.map((b) => b.y1)) - medH * 0.95));
    const rx2 = Math.min(origW, Math.round(Math.max(...inliers.map((b) => b.x2)) + medW * 1.35));
    const ry2 = Math.min(origH, Math.round(Math.max(...inliers.map((b) => b.y2)) + medH * 1.8));

    const prevScale = Math.min(
        INPUT_SIZE / Math.max(1, activeRegion.x2 - activeRegion.x1),
        INPUT_SIZE / Math.max(1, activeRegion.y2 - activeRegion.y1)
    );
    const nextScale = Math.min(
        INPUT_SIZE / Math.max(1, rx2 - rx1),
        INPUT_SIZE / Math.max(1, ry2 - ry1)
    );
    const scaleGain = nextScale / Math.max(1e-6, prevScale);

    // 仅当粗检比严检多发现 >= 3 张网格卡且放大收益 >= 1.15x，或放大收益 >= 1.35x 时才跑第二遍，平时零额外开销
    if (
        (inliers.length >= strictInliers.length + 3 && scaleGain >= 1.15) ||
        scaleGain >= 1.35
    ) {
        return { x1: rx1, y1: ry1, x2: rx2, y2: ry2 };
    }
    return null;
}

/**
 * 基于最终检出卡框计算画布自动聚焦可视区域（裁除左侧预览栏与周围黑边，同时保留主牌组顶部标题栏）
 */
export function computeAutoViewCrop(
    boxes: Box[],
    origW: number,
    origH: number
): ImageRect | null {
    const clean = filterGridInliers(boxes);
    if (clean.length < 10) return null;

    const medW = median(clean.map((b) => b.x2 - b.x1));
    const medH = median(clean.map((b) => b.y2 - b.y1));

    const x1 = Math.max(0, Math.floor(Math.min(...clean.map((b) => b.x1)) - medW * 0.45));
    const y1 = Math.max(0, Math.floor(Math.min(...clean.map((b) => b.y1)) - medH * 1.05));
    const x2 = Math.min(origW, Math.ceil(Math.max(...clean.map((b) => b.x2)) + medW * 0.45));
    const y2 = Math.min(origH, Math.ceil(Math.max(...clean.map((b) => b.y2)) + medH * 0.42));

    const cropArea = Math.max(1, x2 - x1) * Math.max(1, y2 - y1);
    const fullArea = Math.max(1, origW * origH);

    // 至少裁掉 20% 以上的无效边缘/左侧栏时才切换聚焦画布，避免对已裁好截图做无意义的微裁
    if (cropArea / fullArea > 0.80) {
        return null;
    }
    return { x1, y1, x2, y2 };
}

function nms(boxes: Box[], iouThreshold: number): Box[] {
    boxes.sort((a, b) => b.conf - a.conf);
    const result: Box[] = [];

    while (boxes.length > 0) {
        const best = boxes.shift()!;
        result.push(best);
        for (let i = 0; i < boxes.length; i++) {
            if (iou(best, boxes[i]) >= iouThreshold) {
                boxes.splice(i, 1);
                i--;
            }
        }
    }
    return result;
}

function iou(a: Box, b: Box): number {
    const interX1 = Math.max(a.x1, b.x1);
    const interY1 = Math.max(a.y1, b.y1);
    const interX2 = Math.min(a.x2, b.x2);
    const interY2 = Math.min(a.y2, b.y2);

    const interArea = Math.max(0, interX2 - interX1) * Math.max(0, interY2 - interY1);
    const areaA = (a.x2 - a.x1) * (a.y2 - a.y1);
    const areaB = (b.x2 - b.x1) * (b.y2 - b.y1);

    return interArea / (areaA + areaB - interArea);
}

export function sortBoxesByRow(boxes: Box[]): Box[] {
    if (boxes.length === 0) return boxes;

    const avgHeight = boxes.reduce((sum, b) => sum + (b.y2 - b.y1), 0) / boxes.length;
    const rowThreshold = avgHeight * 0.3;

    boxes.sort((a, b) => a.y1 - b.y1);

    const rows: Box[][] = [];
    let currentRow: Box[] = [boxes[0]];

    for (let i = 1; i < boxes.length; i++) {
        if (Math.abs(boxes[i].y1 - currentRow[0].y1) < rowThreshold) {
            currentRow.push(boxes[i]);
        } else {
            currentRow.sort((a, b) => a.x1 - b.x1);
            rows.push(currentRow);
            currentRow = [boxes[i]];
        }
    }
    currentRow.sort((a, b) => a.x1 - b.x1);
    rows.push(currentRow);

    return rows.flat();
}

let sharedArtworkPreviewCanvas: HTMLCanvasElement | null = null;

/**
 * 直接从原图通过 9 参数 drawImage 裁剪卡图区域，避免每次选卡/微调分配整张 1080p/4K 临时 Canvas
 */
export function extractArtworkDataUrlFromImage(
    image: HTMLImageElement,
    box: Box,
    cardType: { width: number; height: number; left: number; top: number; right: number; bottom: number }
): string {
    const imgW = Math.max(1, image.naturalWidth || image.width);
    const imgH = Math.max(1, image.naturalHeight || image.height);
    const cardW = box.x2 - box.x1;
    const cardH = box.y2 - box.y1;

    const rawLeft = box.x1 + cardW * (cardType.left / cardType.width);
    const rawTop = box.y1 + cardH * (cardType.top / cardType.height);
    const rawRight = box.x1 + cardW * (cardType.right / cardType.width);
    const rawBottom = box.y1 + cardH * (cardType.bottom / cardType.height);

    const sx = Math.max(0, Math.min(imgW - 1, Math.round(rawLeft)));
    const sy = Math.max(0, Math.min(imgH - 1, Math.round(rawTop)));
    const sw = Math.max(1, Math.min(imgW - sx, Math.round(rawRight - rawLeft)));
    const sh = Math.max(1, Math.min(imgH - sy, Math.round(rawBottom - rawTop)));

    if (!sharedArtworkPreviewCanvas) {
        sharedArtworkPreviewCanvas = document.createElement('canvas');
    }
    sharedArtworkPreviewCanvas.width = sw;
    sharedArtworkPreviewCanvas.height = sh;
    const ctx = sharedArtworkPreviewCanvas.getContext('2d')!;
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
    return sharedArtworkPreviewCanvas.toDataURL();
}

/**
 * 优化的图像处理器，用于减少 Canvas 创建和上下文切换开销
 * 复用内部 canvas 进行裁剪和缩放
 */
export class ImageProcessor {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private targetSize: number;

    constructor(targetSize: number = 128) {
        this.targetSize = targetSize;
        this.canvas = document.createElement('canvas');
        this.canvas.width = targetSize;
        this.canvas.height = targetSize;
        this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
        this.ctx.imageSmoothingEnabled = true;
        this.ctx.imageSmoothingQuality = 'high';
    }

    public process(
        sourceCtx: CanvasRenderingContext2D,
        box: Box,
        cardType: { width: number; height: number; left: number; top: number; right: number; bottom: number }
    ): Uint8Array {
        const cardW = box.x2 - box.x1;
        const cardH = box.y2 - box.y1;

        const left = box.x1 + cardW * (cardType.left / cardType.width);
        const top = box.y1 + cardH * (cardType.top / cardType.height);
        const right = box.x1 + cardW * (cardType.right / cardType.width);
        const bottom = box.y1 + cardH * (cardType.bottom / cardType.height);

        const width = Math.max(1, right - left);
        const height = Math.max(1, bottom - top);

        this.ctx.drawImage(
            sourceCtx.canvas,
            left, top, width, height,
            0, 0, this.targetSize, this.targetSize
        );

        const imageData = this.ctx.getImageData(0, 0, this.targetSize, this.targetSize);
        return new Uint8Array(imageData.data.buffer);
    }
}
