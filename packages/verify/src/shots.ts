/**
 * 镜头切分与「信息增量」事件。
 *
 * 剪切判据沿用 good-vido 的量法：颜色直方图交集 < 0.55 视为换镜，
 * 并要求像素差也足够大（避免渐变/闪白被切成十几个镜头）。
 * 采样精度 = 1/sampleFps，所有时间都是整数采样点的派生量。
 */

import type { AnalysisFrame } from "./metrics";
import { histIntersection } from "./metrics";

export interface CutPoint {
  /** 新镜头第一个采样点下标 */
  index: number;
  timeMs: number;
  similarity: number;
  diff: number;
}

export interface CutOptions {
  similarityThreshold?: number;
  motionThreshold?: number;
  /** 结构突变阈值：同一套色卡下换镜，直方图几乎不变，靠像素差兜底 */
  structuralDiff?: number;
}

export function detectCuts(frames: readonly AnalysisFrame[], options: CutOptions = {}): CutPoint[] {
  const similarityThreshold = options.similarityThreshold ?? 0.55;
  const motionThreshold = options.motionThreshold ?? 0.1;
  const structuralDiff = options.structuralDiff ?? 0.22;
  const cuts: CutPoint[] = [];

  for (let i = 1; i < frames.length; i += 1) {
    const previous = frames[i - 1];
    const current = frames[i];
    if (!previous || !current) continue;
    const similarity = histIntersection(previous.hist, current.hist);
    const colorCut = similarity < similarityThreshold && current.diff > motionThreshold;
    const structuralCut = current.diff > structuralDiff;
    if (colorCut || structuralCut) {
      cuts.push({ index: i, timeMs: current.timeMs, similarity, diff: current.diff });
    }
  }

  // flash 转场会产生「进入闪白 / 离开闪白」两次相邻切点，结果被拆出一个
  // 100–200ms 的假镜头（shot-duration 误报）。保留后一个切点，把新镜头的
  // 起点落在闪白结束时；真正 <300ms 的快切本来也违反 0.8s 下限。
  const merged: CutPoint[] = [];
  for (const cut of cuts) {
    const last = merged.at(-1);
    if (last && cut.timeMs - last.timeMs < 300) {
      merged[merged.length - 1] = cut;
      continue;
    }
    merged.push(cut);
  }
  // 开场 flash 没有「前一个切点」可合并：保留它会把片头闪白算成 0.17s 镜头。
  if (merged[0] && merged[0].timeMs < 300) merged.shift();
  return merged;
}

export interface IncrementEvent {
  timeMs: number;
  kind: "cut" | "color" | "motion" | "caption" | "audio";
}

export interface IncrementOptions {
  audioWindowMs?: number;
  audioOnsetDb?: number;
  audioFloorDb?: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * 信息增量 = 新机位（剪切）/ 新色彩 / 新运动 / 新字幕 / 新声音落点，
 * 四者至少一个（design §10.1 第 2 条 + good-vido 维持层）。
 */
export function findIncrements(
  frames: readonly AnalysisFrame[],
  cuts: readonly CutPoint[],
  audioDbfs: readonly number[],
  options: IncrementOptions = {},
): IncrementEvent[] {
  const events: IncrementEvent[] = [];
  const cutIndices = new Set(cuts.map((cut) => cut.index));

  for (const cut of cuts) events.push({ timeMs: cut.timeMs, kind: "cut" });

  const diffs = frames.map((frame) => frame.diff).slice(1);
  const medianDiff = median(diffs);
  const motionThreshold = Math.max(0.075, medianDiff * 1.9);

  for (let i = 1; i < frames.length; i += 1) {
    const previous = frames[i - 1];
    const current = frames[i];
    if (!previous || !current) continue;
    if (cutIndices.has(i)) continue;

    const similarity = histIntersection(previous.hist, current.hist);
    if (similarity < 0.78 && current.diff > 0.06) {
      events.push({ timeMs: current.timeMs, kind: "color" });
      continue;
    }
    if (current.diff > motionThreshold) {
      events.push({ timeMs: current.timeMs, kind: "motion" });
      continue;
    }
    const before = previous.bottom.textBox;
    const after = current.bottom.textBox;
    const presenceChanged = Boolean(before) !== Boolean(after);
    const widthChanged =
      before && after ? Math.abs((after.x1 - after.x0) - (before.x1 - before.x0)) > 0.18 : false;
    if (presenceChanged || widthChanged) {
      events.push({ timeMs: current.timeMs, kind: "caption" });
    }
  }

  const audioWindowMs = options.audioWindowMs ?? 100;
  const onsetDb = options.audioOnsetDb ?? 4;
  const floorDb = options.audioFloorDb ?? -40;
  const windowPerSecond = Math.round(1000 / audioWindowMs);
  for (let i = 1; i < audioDbfs.length; i += 1) {
    const current = audioDbfs[i] ?? -120;
    if (current < floorDb) continue;
    const windowStart = Math.max(0, i - windowPerSecond * 3);
    let sum = 0;
    let count = 0;
    for (let j = windowStart; j < i; j += 1) {
      sum += audioDbfs[j] ?? -120;
      count += 1;
    }
    if (count === 0) continue;
    if (current - sum / count > onsetDb) {
      events.push({ timeMs: i * audioWindowMs, kind: "audio" });
    }
  }

  events.sort((a, b) => a.timeMs - b.timeMs);
  return events;
}

export interface InfoGap {
  startMs: number;
  endMs: number;
  durationMs: number;
}

/** 维持层里连续多久没有增量：> maxGapMs 视为「叙事空转」。 */
export function findInfoGaps(
  events: readonly IncrementEvent[],
  durationMs: number,
  options: { maxGapMs?: number; startMs?: number; endMs?: number } = {},
): InfoGap[] {
  const maxGapMs = options.maxGapMs ?? 3000;
  const startMs = options.startMs ?? 0;
  const endMs = options.endMs ?? durationMs;
  const times = [startMs, ...events.map((event) => event.timeMs).filter((time) => time > startMs && time < endMs), endMs];

  const gaps: InfoGap[] = [];
  for (let i = 1; i < times.length; i += 1) {
    const from = times[i - 1] ?? 0;
    const to = times[i] ?? 0;
    if (to - from > maxGapMs) {
      gaps.push({ startMs: from, endMs: to, durationMs: to - from });
    }
  }
  return gaps;
}
