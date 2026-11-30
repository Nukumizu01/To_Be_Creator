/**
 * 逐帧测量：亮度、锐度（Sobel 能量）、颜色直方图、底部字幕带。
 *
 * 全部是纯函数，输入是 RGB24 的原始帧，方便单测。
 * 帧尺寸固定为分析宽度（默认 160px），不参与任何「毫秒/帧」换算——
 * 采样点由 fps 过滤器统一给出，时间 = index / sampleFps（整数采样点思想）。
 */

export const HIST_BINS = 4;
export const HIST_SIZE = HIST_BINS * HIST_BINS * HIST_BINS;

export interface TextBox {
  /** 归一化到 0–1 的帧内坐标 */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RegionStats {
  edge: number;
  luma: number;
  textBox: TextBox | null;
}

export interface AnalysisFrame {
  index: number;
  timeMs: number;
  luma: number;
  lumaStd: number;
  /** Sobel 梯度均值（0–255），越高越「有细节」 */
  edge: number;
  /** RGB 4×4×4 归一化直方图 */
  hist: Float32Array;
  /** 与上一采样帧的平均像素差（0–1），首帧为 0 */
  diff: number;
  bottom: RegionStats;
  top: RegionStats;
}

export function buildHist(rgb: Uint8Array): Float32Array {
  const hist = new Float32Array(HIST_SIZE);
  const pixels = rgb.length / 3;
  for (let offset = 0; offset < rgb.length; offset += 3) {
    const r = (rgb[offset] ?? 0) >> 6;
    const g = (rgb[offset + 1] ?? 0) >> 6;
    const b = (rgb[offset + 2] ?? 0) >> 6;
    const key = (r << 4) | (g << 2) | b;
    hist[key] = (hist[key] ?? 0) + 1;
  }
  for (let i = 0; i < HIST_SIZE; i += 1) hist[i] = (hist[i] ?? 0) / pixels;
  return hist;
}

/** 直方图交集：1 = 完全相同，越低越可能是不同镜头（good-vido 用 <0.55 判剪切）。 */
export function histIntersection(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const size = Math.min(a.length, b.length);
  for (let i = 0; i < size; i += 1) sum += Math.min(a[i] ?? 0, b[i] ?? 0);
  return sum;
}

/** 平均像素差（0–1）。 */
export function pixelDiff(a: Uint8Array, b: Uint8Array): number {
  const size = Math.min(a.length, b.length);
  if (size === 0) return 0;
  let sum = 0;
  for (let i = 0; i < size; i += 1) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  return sum / size / 255;
}

export function lumaPlane(rgb: Uint8Array, width: number, height: number): Float32Array {
  const luma = new Float32Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 3;
    const r = rgb[offset] ?? 0;
    const g = rgb[offset + 1] ?? 0;
    const b = rgb[offset + 2] ?? 0;
    luma[pixel] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return luma;
}

export function meanStd(values: Float32Array): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i] ?? 0;
  const mean = sum / values.length;
  let variance = 0;
  for (let i = 0; i < values.length; i += 1) {
    const delta = (values[i] ?? 0) - mean;
    variance += delta * delta;
  }
  return { mean, std: Math.sqrt(variance / values.length) };
}

/** 3×3 Sobel 梯度幅值。边缘像素按 0 处理，避免边框伪影。 */
export function sobelMagnitude(luma: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const at = (dx: number, dy: number): number => luma[(y + dy) * width + (x + dx)] ?? 0;
      const gx =
        -at(-1, -1) - 2 * at(-1, 0) - at(-1, 1) + at(1, -1) + 2 * at(1, 0) + at(1, 1);
      const gy =
        -at(-1, -1) - 2 * at(0, -1) - at(1, -1) + at(-1, 1) + 2 * at(0, 1) + at(1, 1);
      out[y * width + x] = Math.sqrt(gx * gx + gy * gy) / 4;
    }
  }
  return out;
}

const EDGE_THRESHOLD = 34;

/**
 * 在一个横向条带里找「字幕带」：行方向边缘计数形成一条窄带，
 * 再取这条带的左右/上下边界。
 *
 * 只做保守判定：找不到清晰的窄带就返回 null（宁可漏报，不提高误报——
 * 验收要求误报率 ≤15%）。
 */
export function findTextBand(
  edge: Float32Array,
  width: number,
  height: number,
  y0: number,
  y1: number,
): TextBox | null {
  const rows = y1 - y0;
  if (rows < 3) return null;

  const rowCounts = new Int32Array(rows);
  for (let y = 0; y < rows; y += 1) {
    let count = 0;
    const rowOffset = (y0 + y) * width;
    for (let x = 0; x < width; x += 1) {
      if ((edge[rowOffset + x] ?? 0) > EDGE_THRESHOLD) count += 1;
    }
    rowCounts[y] = count;
  }

  const minRowCount = Math.max(2, Math.round(width * 0.02));
  let best: { start: number; end: number; total: number } | null = null;
  let currentStart = -1;
  let currentTotal = 0;
  const consider = (start: number, end: number, total: number) => {
    if (end - start < 2) return;
    // 密度优先：单行字幕的「每行边缘数」远高于整片纹理条带
    const density = total / (end - start);
    if (!best) {
      best = { start, end, total };
      return;
    }
    const bestDensity = best.total / (best.end - best.start);
    if (density > bestDensity) best = { start, end, total };
  };

  for (let y = 0; y <= rows; y += 1) {
    const count = y < rows ? (rowCounts[y] ?? 0) : 0;
    if (count >= minRowCount) {
      if (currentStart < 0) currentStart = y;
      currentTotal += count;
    } else if (currentStart >= 0) {
      consider(currentStart, y, currentTotal);
      currentStart = -1;
      currentTotal = 0;
    }
  }
  if (!best) return null;

  const band = best as { start: number; end: number; total: number };
  const bandHeight = band.end - band.start;
  // 太高 = 整片都很花，不是字幕；太薄 = 单像素噪点。
  if (bandHeight < 2 || bandHeight > rows * 0.5) return null;
  if (band.total < width * 0.12 * bandHeight) return null;
  // 条带贴着区域顶边 = 被区域边界截断的纹理，不是完整的字幕行。
  if (band.start <= 1) return null;

  let left = width;
  let right = -1;
  let columnPixels = 0;
  for (let y = band.start; y < band.end; y += 1) {
    const rowOffset = (y0 + y) * width;
    for (let x = 0; x < width; x += 1) {
      if ((edge[rowOffset + x] ?? 0) > EDGE_THRESHOLD) {
        if (x < left) left = x;
        if (x > right) right = x;
        columnPixels += 1;
      }
    }
  }
  if (right - left < width * 0.04) return null;
  // 横贯整幅的条带是纹理/水下/粒子，字幕不会铺满 90% 以上画宽。
  if (right - left + 1 > width * 0.9) return null;

  // 字幕带内部要有足够密度，否则只是画面纹理
  const density = columnPixels / ((right - left + 1) * bandHeight);
  if (density < 0.08) return null;

  return {
    x0: left / width,
    y0: (y0 + band.start) / height,
    x1: (right + 1) / width,
    y1: (y0 + band.end) / height,
  };
}

function regionStats(
  edge: Float32Array,
  luma: Float32Array,
  width: number,
  height: number,
  y0: number,
  y1: number,
): RegionStats {
  let edgeSum = 0;
  let lumaSum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      edgeSum += edge[index] ?? 0;
      lumaSum += luma[index] ?? 0;
      count += 1;
    }
  }
  return {
    edge: count > 0 ? edgeSum / count : 0,
    luma: count > 0 ? lumaSum / count : 0,
    textBox: findTextBand(edge, width, height, y0, y1),
  };
}

export function analyzeFrame(
  rgb: Uint8Array,
  width: number,
  height: number,
  index: number,
  timeMs: number,
  diff = 0,
): AnalysisFrame {
  const luma = lumaPlane(rgb, width, height);
  const { mean, std } = meanStd(luma);
  const edge = sobelMagnitude(luma, width, height);
  let edgeSum = 0;
  for (let i = 0; i < edge.length; i += 1) edgeSum += edge[i] ?? 0;

  const bottomStart = Math.floor(height * 0.68);
  const topEnd = Math.max(2, Math.floor(height * 0.14));

  return {
    index,
    timeMs,
    luma: mean,
    lumaStd: std,
    edge: edgeSum / edge.length,
    hist: buildHist(rgb),
    diff,
    bottom: regionStats(edge, luma, width, height, bottomStart, height),
    top: regionStats(edge, luma, width, height, 0, topEnd),
  };
}
