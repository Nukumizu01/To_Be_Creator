/**
 * 句首/句尾拖音裁剪 + 句内长静音压缩（design §7 的 trim 步骤）。
 *
 * GPT-SoVITS 会在句尾自带 100–300ms 的拖音/静音；整句合成时，
 * 逗号后也常出现 600–1000ms 的长静音。策略：
 * - 用**整数能量**（每帧平均绝对值）找第一/最后一个有效帧，再细化到样本；
 * - 只有静音段 ≥ `minSilenceMs` 才动刀，最多裁 `maxHeadTrimMs` / `maxTailTrimMs`；
 * - 留 `padMs` 个样本贴身，避免切掉起音瞬态；
 * - 句内静音 ≥ `minInternalPauseMs` 的，压到 `maxInternalPauseMs`，
 *   从中间删样本，保留两端的自然衰减/起音；
 * - 永远返回新数组，输入 PCM 一个字节都不改；
 * - 全程 `roundDiv` 做毫秒→采样点，没有浮点秒。
 *
 * 默认值是「100ms 起裁、300ms 封顶、10ms 保护垫」——正好覆盖文档里的拖音区间。
 * 句内压缩默认 300ms，专治整句合成时逗号后过长。
 */

import { roundDiv } from "@video/spec";

export const TRIM_POLICY_VERSION = "trim.v2";

/** 可部分覆盖的裁剪参数；不传的项用默认值。 */
export interface TrimPolicy {
  /** 能量分析的帧长（毫秒）。默认 10。 */
  readonly frameMs?: number;
  /** 相对峰值阈值（千分比）。默认 20 = 2%。 */
  readonly relativeThresholdPermille?: number;
  /** 绝对阈值（int16 幅值）。默认 120，约 -48.7 dBFS。 */
  readonly absoluteThreshold?: number;
  /** 静音短于该值就不裁（默认 100ms，滤掉自然换气）。 */
  readonly minSilenceMs?: number;
  /** 句首最多裁多少（默认 300ms）。 */
  readonly maxHeadTrimMs?: number;
  /** 句尾最多裁多少（默认 300ms）。 */
  readonly maxTailTrimMs?: number;
  /** 裁剪后保留的保护垫（默认 10ms）。 */
  readonly padMs?: number;
  /** 句内长静音压缩目标（默认 300ms；0 = 关闭）。 */
  readonly maxInternalPauseMs?: number;
  /** 句内静音短于该值不动（默认 350ms）。 */
  readonly minInternalPauseMs?: number;
}

/** 归一并补齐后的策略；缓存键只吃这个形状（稳定、无 undefined）。 */
export interface ResolvedTrimPolicy {
  readonly version: string;
  readonly frameMs: number;
  readonly relativeThresholdPermille: number;
  readonly absoluteThreshold: number;
  readonly minSilenceMs: number;
  readonly maxHeadTrimMs: number;
  readonly maxTailTrimMs: number;
  readonly padMs: number;
  readonly maxInternalPauseMs: number;
  readonly minInternalPauseMs: number;
}

export const DEFAULT_TRIM_POLICY: ResolvedTrimPolicy = Object.freeze({
  version: TRIM_POLICY_VERSION,
  frameMs: 10,
  relativeThresholdPermille: 20,
  absoluteThreshold: 120,
  minSilenceMs: 100,
  maxHeadTrimMs: 300,
  maxTailTrimMs: 300,
  padMs: 10,
  maxInternalPauseMs: 300,
  minInternalPauseMs: 350,
});

export interface TrimResult {
  /** 裁剪后的新数组（`slice`，与输入不共享内存）。 */
  readonly samples: Int16Array;
  readonly headTrimmedSamples: number;
  readonly tailTrimmedSamples: number;
  /** 句内长静音被压缩的段数。 */
  readonly internalPausesCompressed: number;
  /** 句内压缩一共删掉的样本数。 */
  readonly internalSamplesRemoved: number;
  /** 原数组中第一个有效样本（含）；没有有效声音时为 0。 */
  readonly speechStartSample: number;
  /** 原数组中有效声音的终点（不含）；没有有效声音时为 0。 */
  readonly speechEndSample: number;
}

function intIn(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} 必须是 ${min}–${max} 的整数，实际 ${String(value)}`);
  }
  return value;
}

/** 合并默认值并校验；传入已解析对象也安全（幂等）。 */
export function resolveTrimPolicy(
  policy: TrimPolicy | ResolvedTrimPolicy = {},
): ResolvedTrimPolicy {
  const frameMs = intIn("trim.frameMs", policy.frameMs ?? DEFAULT_TRIM_POLICY.frameMs, 1, 100);
  const relativeThresholdPermille = intIn(
    "trim.relativeThresholdPermille",
    policy.relativeThresholdPermille ?? DEFAULT_TRIM_POLICY.relativeThresholdPermille,
    0,
    1000,
  );
  const absoluteThreshold = intIn(
    "trim.absoluteThreshold",
    policy.absoluteThreshold ?? DEFAULT_TRIM_POLICY.absoluteThreshold,
    0,
    32_768,
  );
  const minSilenceMs = intIn(
    "trim.minSilenceMs",
    policy.minSilenceMs ?? DEFAULT_TRIM_POLICY.minSilenceMs,
    0,
    60_000,
  );
  const maxHeadTrimMs = intIn(
    "trim.maxHeadTrimMs",
    policy.maxHeadTrimMs ?? DEFAULT_TRIM_POLICY.maxHeadTrimMs,
    0,
    60_000,
  );
  const maxTailTrimMs = intIn(
    "trim.maxTailTrimMs",
    policy.maxTailTrimMs ?? DEFAULT_TRIM_POLICY.maxTailTrimMs,
    0,
    60_000,
  );
  const padMs = intIn("trim.padMs", policy.padMs ?? DEFAULT_TRIM_POLICY.padMs, 0, 60_000);
  const maxInternalPauseMs = intIn(
    "trim.maxInternalPauseMs",
    policy.maxInternalPauseMs ?? DEFAULT_TRIM_POLICY.maxInternalPauseMs,
    0,
    60_000,
  );
  const minInternalPauseMs = intIn(
    "trim.minInternalPauseMs",
    policy.minInternalPauseMs ?? DEFAULT_TRIM_POLICY.minInternalPauseMs,
    0,
    60_000,
  );

  return {
    version: TRIM_POLICY_VERSION,
    frameMs,
    relativeThresholdPermille,
    absoluteThreshold,
    minSilenceMs,
    maxHeadTrimMs,
    maxTailTrimMs,
    padMs,
    maxInternalPauseMs,
    minInternalPauseMs,
  };
}

function assertSampleRate(sampleRate: number): void {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError(`sampleRate 必须是 8000–192000 的整数，实际 ${String(sampleRate)}`);
  }
}

/** 句内长静音压缩：只动内部，不动首尾；从中间删样本，保留两端衰减/起音。 */
function compressInternalPauses(
  input: Int16Array,
  threshold: number,
  frameSamples: number,
  targetSamples: number,
  minSamples: number,
): { samples: Int16Array; compressedGaps: number; removedSamples: number } {
  const length = input.length;
  const copy = (): { samples: Int16Array; compressedGaps: number; removedSamples: number } => ({
    samples: input.slice(),
    compressedGaps: 0,
    removedSamples: 0,
  });
  if (length === 0 || targetSamples <= 0) return copy();

  const frameCount = roundDiv(length + frameSamples - 1, frameSamples);
  const silent = new Uint8Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameSamples;
    const end = Math.min(start + frameSamples, length);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += Math.abs(input[i]!);
    silent[frame] = sum < threshold * (end - start) ? 1 : 0;
  }

  const removals: Array<{ start: number; end: number }> = [];
  let frame = 0;
  while (frame < frameCount) {
    if (silent[frame] === 0) {
      frame += 1;
      continue;
    }
    const startFrame = frame;
    while (frame < frameCount && silent[frame] === 1) frame += 1;
    const endFrame = frame;
    // 只处理内部静音：首尾静音交给 head/tail trim。
    if (startFrame === 0 || endFrame === frameCount) continue;

    let runStart = startFrame * frameSamples;
    let runEnd = Math.min(endFrame * frameSamples, length);
    // 帧是“平均静音”，边缘可能还有起音/收音样本；把它们排除在删除区间外。
    while (runStart < runEnd && Math.abs(input[runStart]!) >= threshold) runStart += 1;
    while (runEnd > runStart && Math.abs(input[runEnd - 1]!) >= threshold) runEnd -= 1;

    const runSamples = runEnd - runStart;
    if (runSamples < minSamples || runSamples <= targetSamples) continue;

    // 目标静音平均分到两端，只删中间多出来的部分。
    const leftKeep = Math.floor(targetSamples / 2);
    const rightKeep = targetSamples - leftKeep;
    const removeStart = runStart + leftKeep;
    const removeEnd = runEnd - rightKeep;
    if (removeEnd > removeStart) removals.push({ start: removeStart, end: removeEnd });
  }

  if (removals.length === 0) return copy();

  let removedSamples = 0;
  for (const removal of removals) removedSamples += removal.end - removal.start;

  const out = new Int16Array(length - removedSamples);
  let source = 0;
  let target = 0;
  for (const removal of removals) {
    const count = removal.start - source;
    if (count > 0) {
      out.set(input.subarray(source, removal.start), target);
      target += count;
    }
    source = removal.end;
  }
  if (source < length) out.set(input.subarray(source, length), target);

  return { samples: out, compressedGaps: removals.length, removedSamples };
}

/**
 * 量一条已裁剪 PCM 两端的残余静音（采样点）。
 *
 * 用途：软切接缝要保证“总静音 ≥ 最小值”，但不能在模型已经停过的地方重复加。
 * 先量出前段尾静音 + 后段头静音，只补差额。
 */
export interface ResidualSilence {
  readonly headSamples: number;
  readonly tailSamples: number;
}

export function measureResidualSilence(
  input: Int16Array,
  sampleRate: number,
  policy: TrimPolicy | ResolvedTrimPolicy = {},
): ResidualSilence {
  if (!(input instanceof Int16Array)) {
    throw new TypeError("measureResidualSilence 只接受 Int16Array");
  }
  assertSampleRate(sampleRate);
  if (input.length === 0) return { headSamples: 0, tailSamples: 0 };

  const p = resolveTrimPolicy(policy);
  let peak = 0;
  for (let i = 0; i < input.length; i += 1) {
    const amplitude = Math.abs(input[i]!);
    if (amplitude > peak) peak = amplitude;
  }
  if (peak === 0) return { headSamples: input.length, tailSamples: 0 };

  const threshold = Math.max(
    p.absoluteThreshold,
    roundDiv(peak * p.relativeThresholdPermille, 1000),
  );

  let headSamples = 0;
  while (headSamples < input.length && Math.abs(input[headSamples]!) < threshold) {
    headSamples += 1;
  }
  let tailSamples = 0;
  while (
    tailSamples < input.length - headSamples &&
    Math.abs(input[input.length - 1 - tailSamples]!) < threshold
  ) {
    tailSamples += 1;
  }

  return { headSamples, tailSamples };
}

/**
 * 裁掉句首/句尾的静音或低能量拖音，并把句内长静音压到目标长度。
 *
 * 恒等式：`headTrimmedSamples + samples.length + tailTrimmedSamples + internalSamplesRemoved
 * === input.length`。
 * 输入不会被修改；没有检测到有效声音、或裁剪会掏空音频时，返回输入的无共享拷贝。
 */
export function trimSilence(
  input: Int16Array,
  sampleRate: number,
  policy: TrimPolicy | ResolvedTrimPolicy = {},
): TrimResult {
  if (!(input instanceof Int16Array)) {
    throw new TypeError("trimSilence 只接受 Int16Array");
  }
  assertSampleRate(sampleRate);
  const p = resolveTrimPolicy(policy);
  const length = input.length;

  const unchanged = (): TrimResult => ({
    samples: input.slice(),
    headTrimmedSamples: 0,
    tailTrimmedSamples: 0,
    internalPausesCompressed: 0,
    internalSamplesRemoved: 0,
    speechStartSample: 0,
    speechEndSample: 0,
  });

  if (length === 0) return unchanged();

  // 峰值用整数幅值；-32768 的绝对值是 32768。
  let peak = 0;
  for (let i = 0; i < length; i += 1) {
    const amplitude = Math.abs(input[i]!);
    if (amplitude > peak) peak = amplitude;
  }
  if (peak === 0) return unchanged();

  const threshold = Math.max(
    p.absoluteThreshold,
    roundDiv(peak * p.relativeThresholdPermille, 1000),
  );

  const frameSamples = Math.max(1, roundDiv(p.frameMs * sampleRate, 1000));
  const frameCount = roundDiv(length + frameSamples - 1, frameSamples);

  let firstFrame = -1;
  let lastFrame = -1;
  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameSamples;
    if (start >= length) break;
    const end = Math.min(start + frameSamples, length);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += Math.abs(input[i]!);
    // meanAbs >= threshold ⇔ sum >= threshold × count，避免除法。
    if (sum >= threshold * (end - start)) {
      if (firstFrame < 0) firstFrame = frame;
      lastFrame = frame;
    }
  }

  if (firstFrame < 0) return unchanged();

  // 在首个/末个有效帧内细化到样本，保证裁切点贴着起音/收音。
  let speechStart = firstFrame * frameSamples;
  const firstFrameEnd = Math.min(speechStart + frameSamples, length);
  while (speechStart < firstFrameEnd && Math.abs(input[speechStart]!) < threshold) {
    speechStart += 1;
  }

  let speechEnd = Math.min((lastFrame + 1) * frameSamples, length);
  const lastFrameStart = lastFrame * frameSamples;
  while (speechEnd > lastFrameStart && Math.abs(input[speechEnd - 1]!) < threshold) {
    speechEnd -= 1;
  }

  if (speechEnd <= speechStart) return unchanged();

  const headSilence = speechStart;
  const tailSilence = length - speechEnd;

  const minSilenceSamples = roundDiv(p.minSilenceMs * sampleRate, 1000);
  const padSamples = roundDiv(p.padMs * sampleRate, 1000);
  const maxHeadSamples = roundDiv(p.maxHeadTrimMs * sampleRate, 1000);
  const maxTailSamples = roundDiv(p.maxTailTrimMs * sampleRate, 1000);
  const maxInternalSamples = roundDiv(p.maxInternalPauseMs * sampleRate, 1000);
  const minInternalSamples = roundDiv(p.minInternalPauseMs * sampleRate, 1000);

  const clamp = (value: number, max: number): number => (value < 0 ? 0 : value > max ? max : value);

  const headTrim =
    headSilence >= minSilenceSamples ? clamp(headSilence - padSamples, maxHeadSamples) : 0;
  const tailTrim =
    tailSilence >= minSilenceSamples ? clamp(tailSilence - padSamples, maxTailSamples) : 0;

  // 极端参数下也不许把音频裁空。
  if (headTrim + tailTrim >= length) return unchanged();

  const base = input.slice(headTrim, length - tailTrim);
  const internal = compressInternalPauses(
    base,
    threshold,
    frameSamples,
    maxInternalSamples,
    minInternalSamples,
  );

  return {
    samples: internal.samples,
    headTrimmedSamples: headTrim,
    tailTrimmedSamples: tailTrim,
    internalPausesCompressed: internal.compressedGaps,
    internalSamplesRemoved: internal.removedSamples,
    speechStartSample: speechStart,
    speechEndSample: speechEnd,
  };
}
