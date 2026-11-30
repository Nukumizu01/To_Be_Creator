/**
 * demo 占位音频：按词流合成确定性 Float32，再交给 `@video/tts` 的 WAV 编码器。
 *
 * 为什么不用 ffmpeg 生成：fixture 只有 measurement（采样点账本），没有音频文件。
 * demo 需要一条与词流严格同步的确定性音轨，用它验证 mux / ducking / loudnorm。
 * **WAV 头只有一份**：`encodeWav` 来自 `@video/tts`，本文件不再手写 RIFF 头。
 * 正式管线里人声轨由 packages/tts 的合成管线产出，本文件不参与生产。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { encodeWav as encodePcmWav } from "@video/tts";

export interface WavSpec {
  sampleRate: number;
  channels: number;
  samples: Float32Array;
}

/** demo 专用：Float32 mono → int16，再调用唯一 WAV 编码器。 */
export function encodeWav(spec: WavSpec): Uint8Array {
  const { sampleRate, channels, samples } = spec;
  if (channels !== 1) {
    throw new RangeError(`demo 占位音频只支持单声道，实际 ${channels}`);
  }
  const frames = Math.floor(samples.length / channels);
  const pcm = new Int16Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]!));
    pcm[i] = Math.round(value * 32767);
  }
  return encodePcmWav(pcm, sampleRate);
}

export function writeWav(file: string, spec: WavSpec): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, encodeWav(spec));
}

/** 确定性伪随机（LCG），只为音色服务，不用于时间/布局。 */
export function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export interface ToneSpan {
  startSample: number;
  endSample: number;
  frequency: number;
  amplitude: number;
}

/**
 * 按字生成短音（每个字一个音高），带 6ms 软起落，避免爆音。
 * 6ms 是音频包络常数，不参与视频时间轴。
 */
export function synthSpans(totalSamples: number, spans: ToneSpan[], sampleRate: number): Float32Array {
  const samples = new Float32Array(totalSamples);
  const attack = Math.max(1, Math.round(sampleRate * 0.006));
  const release = Math.max(1, Math.round(sampleRate * 0.012));

  for (const span of spans) {
    const start = Math.max(0, Math.min(totalSamples, span.startSample));
    const end = Math.max(start, Math.min(totalSamples, span.endSample));
    for (let i = start; i < end; i += 1) {
      const offset = i - start;
      const remaining = end - i;
      const envelope =
        Math.min(1, offset / attack) * Math.min(1, remaining / release);
      const t = i / sampleRate;
      const value =
        Math.sin(2 * Math.PI * span.frequency * t) * 0.75 +
        Math.sin(2 * Math.PI * span.frequency * 2 * t) * 0.25;
      samples[i] = (samples[i] ?? 0) + value * span.amplitude * envelope;
    }
  }
  return samples;
}

/** 柔和铺底：三个正弦 + 慢 LFO，循环点用整数周期避免爆音。 */
export function synthPad(totalSamples: number, sampleRate: number): Float32Array {
  const samples = new Float32Array(totalSamples);
  const base = 110;
  const lfo = 0.35;
  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    const slow = 0.6 + 0.4 * Math.sin(2 * Math.PI * lfo * t);
    const value =
      Math.sin(2 * Math.PI * base * t) * 0.5 +
      Math.sin(2 * Math.PI * base * 1.5 * t) * 0.3 +
      Math.sin(2 * Math.PI * base * 2 * t) * 0.2;
    samples[i] = value * 0.08 * slow;
  }
  return samples;
}
