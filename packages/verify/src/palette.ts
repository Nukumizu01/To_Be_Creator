/**
 * 主色：5-bit 量化直方图（32768 桶）+ 贪心合并，完全确定性。
 * 「主色 ≤3」= 占比 ≥6% 且互不相似的色簇不超过 3 个（design §10.1 第 8 条）。
 *
 * 桶在 decode 阶段逐帧累加，评审不需要把整片像素留在内存里。
 */

export const BUCKET_COUNT = 1 << 15;

export interface DominantColor {
  hex: string;
  r: number;
  g: number;
  b: number;
  share: number;
}

export interface PaletteOptions {
  /** 两个颜色 RGB 欧氏距离小于它就算同一簇 */
  radius?: number;
  /** 占比低于它算噪声，不进出片的主色表 */
  minShare?: number;
  maxColors?: number;
}

export function newPaletteBins(): Int32Array {
  return new Int32Array(BUCKET_COUNT);
}

export function accumulatePalette(rgb: Uint8Array, bins: Int32Array): void {
  for (let offset = 0; offset + 2 < rgb.length; offset += 3) {
    const key = (((rgb[offset] ?? 0) >> 3) << 10) | (((rgb[offset + 1] ?? 0) >> 3) << 5) | ((rgb[offset + 2] ?? 0) >> 3);
    bins[key] = (bins[key] ?? 0) + 1;
  }
}

export function paletteTotal(bins: Int32Array): number {
  let total = 0;
  for (let i = 0; i < bins.length; i += 1) total += bins[i] ?? 0;
  return total;
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** 桶 → 颜色簇。桶中心取 (r|r+7) 的中值，保证同一桶落在正确位置。 */
export function dominantColorsFromBins(bins: Int32Array, options: PaletteOptions = {}): DominantColor[] {
  const radius = options.radius ?? 52;
  const minShare = options.minShare ?? 0.06;
  const maxColors = options.maxColors ?? 8;
  const total = paletteTotal(bins);
  if (total === 0) return [];

  const buckets: Array<{ count: number; r: number; g: number; b: number }> = [];
  for (let key = 0; key < bins.length; key += 1) {
    const count = bins[key] ?? 0;
    if (count === 0) continue;
    const r5 = (key >> 10) & 31;
    const g5 = (key >> 5) & 31;
    const b5 = key & 31;
    buckets.push({ count, r: r5 * 8 + 3.5, g: g5 * 8 + 3.5, b: b5 * 8 + 3.5 });
  }
  buckets.sort((a, b) => b.count - a.count);

  const clusters: Array<{ count: number; r: number; g: number; b: number }> = [];
  for (const bucket of buckets) {
    if (bucket.count / total < 0.0015) break;
    let assigned = false;
    for (const cluster of clusters) {
      if (Math.hypot(cluster.r - bucket.r, cluster.g - bucket.g, cluster.b - bucket.b) <= radius) {
        const nextCount = cluster.count + bucket.count;
        cluster.r = (cluster.r * cluster.count + bucket.r * bucket.count) / nextCount;
        cluster.g = (cluster.g * cluster.count + bucket.g * bucket.count) / nextCount;
        cluster.b = (cluster.b * cluster.count + bucket.b * bucket.count) / nextCount;
        cluster.count = nextCount;
        assigned = true;
        break;
      }
    }
    if (!assigned && clusters.length < maxColors) clusters.push({ ...bucket });
  }

  return clusters
    .map((cluster) => ({
      hex: toHex(cluster.r, cluster.g, cluster.b),
      r: Math.round(cluster.r),
      g: Math.round(cluster.g),
      b: Math.round(cluster.b),
      share: cluster.count / total,
    }))
    .filter((color) => color.share >= minShare)
    .sort((a, b) => b.share - a.share);
}

/** 测试/离线用：直接从若干帧算主色。 */
export function dominantColors(frames: readonly Uint8Array[], options: PaletteOptions = {}): DominantColor[] {
  const bins = newPaletteBins();
  for (const frame of frames) accumulatePalette(frame, bins);
  return dominantColorsFromBins(bins, options);
}
