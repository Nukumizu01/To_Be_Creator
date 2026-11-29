/**
 * 时间换算：全部走整数采样点。
 *
 * 铁律（AGENTS.md #1 / design §9.3 / T2 §3.3）：
 * - 采样点是唯一真相，毫秒与帧都是派生量
 * - 算术全程整数，没有 `sample / sampleRate` 这类浮点累加
 * - round 用「四舍五入（.5 进一）」的整数实现，与 design 的 Math.round 等价
 */

import type { Chapter } from "./chapter.js";
import type { VideoSpec } from "./spec.js";

/**
 * 整数版 round(a / b)，a 可为负，b 必须为正。
 * 用 2a+b 避免浮点：|2a+b| < 2^53 时结果精确。
 */
export function roundDiv(numerator: number, denominator: number): number {
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator)) {
    throw new TypeError(`roundDiv 只接受整数：${numerator} / ${denominator}`);
  }
  if (denominator <= 0) {
    throw new RangeError(`roundDiv 的除数必须为正：${denominator}`);
  }
  const negative = numerator < 0;
  const abs = Math.abs(numerator);
  const quotient = Math.floor((2 * abs + denominator) / (2 * denominator));
  return negative ? -quotient : quotient;
}

/** 采样点 → 帧号（投影层）。 */
export function sampleToFrame(sample: number, sampleRate: number, fps: number): number {
  return roundDiv(sample * fps, sampleRate);
}

/** 帧号 → 采样点。只用于校验/调试，业务侧永远从采样点推帧。 */
export function frameToSample(frame: number, sampleRate: number, fps: number): number {
  return roundDiv(frame * sampleRate, fps);
}

/** 采样点 → 毫秒（四舍五入），只用于展示与错误消息。 */
export function sampleToMs(sample: number, sampleRate: number): number {
  return roundDiv(sample * 1000, sampleRate);
}

/** 毫秒 → 帧号。给「已知毫秒」的边界场景（如停顿表）用，不参与累加。 */
export function msToFrame(ms: number, fps: number): number {
  return roundDiv(ms * fps, 1000);
}

/** 章节整轨样本数（真相）。 */
export function chapterDurationSamples(chapter: Chapter): number {
  return chapter.measurement.asset.durationSamples;
}

/** 章节整轨帧数 = round(总毫秒 × fps / 1000) 的整数等价式。 */
export function chapterTotalFrames(chapter: Chapter, fps: number): number {
  return sampleToFrame(chapterDurationSamples(chapter), chapter.measurement.asset.sampleRate, fps);
}

/**
 * 成片总帧数 = Σ 章节帧数。
 * 章节是渲染与拼接的单元（design §4.4 / §9.2），所以先按章闭合，再相加。
 */
export function videoTotalFrames(spec: Pick<VideoSpec, "chapters" | "size">): number {
  return spec.chapters.reduce((sum, chapter) => sum + chapterTotalFrames(chapter, spec.size.fps), 0);
}

export function videoDurationSamples(spec: Pick<VideoSpec, "chapters">): number {
  return spec.chapters.reduce((sum, chapter) => sum + chapterDurationSamples(chapter), 0);
}
