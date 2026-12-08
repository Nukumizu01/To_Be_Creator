/**
 * 拼接记账：只做两件事——把 int16 采样按顺序摞起来，按停顿表补静音。
 *
 * 记账规则（design §6.1 / T2 §3.3）：
 * - `startSample` / `endSample` / `pauseSamples` 全部由**整数采样点**累加；
 * - 毫秒只看停顿表，且只在“毫秒 → 采样点”这一步用 `roundDiv`；
 * - 最后一段 `pauseSamples = 0`，否则片尾多一截静音；
 * - `Σ (endSample - startSample + pauseSamples) === durationSamples`，误差恒为 0。
 *
 * 不做合成、不做 trim、不做对齐：输入是已经合成（并可选裁剪）好的每段 PCM。
 */

import {
  LIMITS,
  roundDiv,
  type PauseKind,
  type Segment,
} from "@video/spec";

import {
  PAUSE_TABLE,
  isPauseKind,
  pauseMsFor,
  type PauseTable,
} from "./pause-table.js";

/** concat 的输入：spec 字段 + 这一段自己的 PCM。不往 Segment 里塞额外字段。 */
export type ConcatInput = Pick<Segment, "text" | "pauseKind"> & {
  readonly samples: Int16Array;
  /**
   * 显式覆盖段尾停顿毫秒；缺省按 `pauseKind` 查表。
   * 软切（>32 字在句内标点处断开）必须传 0，否则会把模型自带的句内停顿再加一遍。
   */
  readonly pauseAfterMs?: number;
};

export interface ConcatOptions {
  /** 必须与整章/整轨一致（spec 要求全片单一采样率）。 */
  readonly sampleRate: number;
  /** 覆盖停顿表只用于测试/新版本灰度；默认用带版本号的 PAUSE_TABLE。 */
  readonly pauseTable?: PauseTable;
  /** 段 id 起始编号，默认 1（s001）。 */
  readonly firstSegmentNo?: number;
}

export interface ConcatResult {
  /** 严格按 spec.Segment 的 7 个字段产出，可直接写进 spec。 */
  readonly segments: Segment[];
  readonly durationSamples: number;
  /** 已按段起点放好的整轨 PCM（静音区为零）。 */
  readonly pcm: Int16Array;
}

const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 192_000;
/** 段级下标仍在 int32 内，避免任何隐式 32 位回绕。 */
const MAX_TOTAL_SAMPLES = 2_147_483_647;

function assertSampleRate(sampleRate: number): void {
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < MIN_SAMPLE_RATE ||
    sampleRate > MAX_SAMPLE_RATE
  ) {
    throw new RangeError(
      `sampleRate 必须是 ${MIN_SAMPLE_RATE}–${MAX_SAMPLE_RATE} 的整数，实际 ${String(sampleRate)}`,
    );
  }
}

/** s001 / s400；只接受 1–9999，超出就说明调用方把多章混进了一条账本。 */
export function formatSegmentId(segmentNo: number): string {
  if (!Number.isInteger(segmentNo) || segmentNo < 1 || segmentNo > 9_999) {
    throw new RangeError(`段编号必须是 1–9999 的整数，实际 ${String(segmentNo)}`);
  }
  return `s${String(segmentNo).padStart(3, "0")}`;
}

function validateInput(input: ConcatInput, index: number): void {
  if (typeof input.text !== "string" || input.text.length === 0) {
    throw new RangeError(`第 ${index} 段的 text 不能为空（spec.Segment.text 要求 min 1）`);
  }
  if (!isPauseKind(input.pauseKind)) {
    throw new RangeError(`第 ${index} 段的 pauseKind 非法：${String(input.pauseKind)}`);
  }
  if (!(input.samples instanceof Int16Array)) {
    throw new TypeError(`第 ${index} 段的 samples 必须是 Int16Array`);
  }
  if (input.samples.length === 0) {
    throw new RangeError(`第 ${index} 段的音频为空（spec 要求 endSample > startSample）`);
  }
  if (input.pauseAfterMs !== undefined) {
    if (
      !Number.isInteger(input.pauseAfterMs) ||
      input.pauseAfterMs < 0 ||
      input.pauseAfterMs > 60_000
    ) {
      throw new RangeError(
        `第 ${index} 段的 pauseAfterMs 必须是 0–60000 的整数，实际 ${String(input.pauseAfterMs)}`,
      );
    }
  }
}

function pauseMsOf(input: ConcatInput, pauseTable: PauseTable): number {
  return input.pauseAfterMs ?? pauseMsFor(input.pauseKind, pauseTable);
}

function pauseSamplesOf(input: ConcatInput, sampleRate: number, pauseTable: PauseTable): number {
  return roundDiv(pauseMsOf(input, pauseTable) * sampleRate, 1000);
}

/**
 * 拼接并生成段级账本。
 *
 * 空数组返回空结果（Chapter 的 `script.segments` 至少 1 段，由调用方决定是否拒绝）。
 */
export function concatSegments(
  inputs: readonly ConcatInput[],
  options: ConcatOptions,
): ConcatResult {
  const { sampleRate, pauseTable = PAUSE_TABLE } = options;
  const firstSegmentNo = options.firstSegmentNo ?? 1;

  assertSampleRate(sampleRate);
  if (inputs.length > LIMITS.maxSegments) {
    throw new RangeError(`段数 ${inputs.length} 超过上限 ${LIMITS.maxSegments}`);
  }
  if (inputs.length > 0) formatSegmentId(firstSegmentNo);

  // 先算总长，再一次性分配；避免中途扩容导致采样点账本与数组长度不一致。
  let durationSamples = 0;
  for (const [index, input] of inputs.entries()) {
    validateInput(input, index);
    durationSamples += input.samples.length;
    if (index < inputs.length - 1) {
      durationSamples += pauseSamplesOf(input, sampleRate, pauseTable);
    }
    if (!Number.isSafeInteger(durationSamples) || durationSamples > MAX_TOTAL_SAMPLES) {
      throw new RangeError(`整轨采样点溢出：${durationSamples}`);
    }
  }

  const pcm = new Int16Array(durationSamples);
  const segments: Segment[] = [];

  let offset = 0;
  for (const [index, input] of inputs.entries()) {
    const startSample = offset;
    const endSample = startSample + input.samples.length;
    const isLast = index === inputs.length - 1;

    // 末段强制 0；其余优先用显式 pauseAfterMs，缺省按表。pauseAfterMs 是展示值，pauseSamples 才是真相。
    const pauseKind: PauseKind = input.pauseKind;
    const pauseAfterMs = isLast ? 0 : pauseMsOf(input, pauseTable);
    const pauseSamples = isLast ? 0 : pauseSamplesOf(input, sampleRate, pauseTable);
    const expectedPauseSamples = roundDiv(pauseAfterMs * sampleRate, 1000);

    if (pauseSamples !== expectedPauseSamples) {
      // 自检：两个派生值必须来自同一次取整，防止未来改表时漂移。
      throw new Error(
        `停顿派生不一致：${pauseSamples} ≠ round(${pauseAfterMs}ms × ${sampleRate} ÷ 1000)`,
      );
    }

    pcm.set(input.samples, startSample);

    segments.push({
      id: formatSegmentId(firstSegmentNo + index),
      text: input.text,
      pauseAfterMs,
      pauseKind,
      startSample,
      endSample,
      pauseSamples,
    });

    offset = endSample + pauseSamples;
  }

  // 账本闭合：offset 必须正好等于总长，否则说明漏了/重了样本。
  if (offset !== durationSamples) {
    throw new Error(`拼接账本不闭合：offset ${offset} ≠ durationSamples ${durationSamples}`);
  }

  return { segments, durationSamples, pcm };
}

/**
 * 独立复算账本（验收/测试用）。
 * 返回每个段的 `endSample - startSample + pauseSamples` 之和。
 */
export function sumSegmentSamples(segments: readonly Segment[]): number {
  let sum = 0;
  for (const segment of segments) {
    sum += segment.endSample - segment.startSample + segment.pauseSamples;
  }
  return sum;
}
