/**
 * 占位人声：按词流生成确定性正弦，用来验证 mux / loudnorm / 帧对齐。
 *
 * 不依赖 `packages/render/scripts/wav.ts`（demo 内部脚本），
 * 也不读任何 fixture —— 评测的音频必须由 case 自己的词流派生。
 */

import { writeFileSync } from "node:fs";
import type { Chapter } from "@video/spec";

const FREQUENCIES = [174, 196, 220, 247, 262];

export interface ToneSpan {
  startSample: number;
  endSample: number;
  frequency: number;
  amplitude: number;
}

/** 生成长度正好为 durationSamples 的单声道 int16 采样（含淡入淡出，避免爆音）。 */
export function synthVoice(chapter: Chapter, durationSamples: number, sampleRate: number): Int16Array {
  const out = new Int16Array(durationSamples);
  const spans: ToneSpan[] = [];

  chapter.measurement.words.forEach((word, index) => {
    if (word.startSample >= durationSamples) return;
    spans.push({
      startSample: word.startSample,
      endSample: Math.min(word.endSample, durationSamples),
      frequency: FREQUENCIES[index % FREQUENCIES.length]!,
      amplitude: 0.22,
    });
  });

  const ramp = Math.round(sampleRate * 0.004);
  for (const span of spans) {
    for (let i = span.startSample; i < span.endSample; i += 1) {
      const position = i - span.startSample;
      const remaining = span.endSample - i;
      const envelope = Math.min(1, position / ramp, remaining / ramp);
      const value = Math.sin((2 * Math.PI * span.frequency * i) / sampleRate) * span.amplitude * envelope;
      out[i] = Math.round(value * 32767);
    }
  }
  return out;
}

export function writeWav(file: string, samples: Int16Array, sampleRate: number): void {
  const dataBytes = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < samples.length; i += 1) {
    buffer.writeInt16LE(samples[i]!, 44 + i * 2);
  }
  writeFileSync(file, buffer);
}

export function writeLogo(file: string, accent: string): void {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">',
    `<rect width="120" height="120" rx="24" fill="${accent}"/>`,
    '<path d="M38 30h44v12H50v14h28v12H50v22H38z" fill="#0E1116"/>',
    "</svg>",
  ].join("");
  writeFileSync(file, svg, "utf8");
}
