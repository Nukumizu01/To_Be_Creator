/**
 * 最小 16-bit PCM mono wav 写入。
 *
 * 为什么放在 apps/agent：
 * `packages/tts` 的 concatSegments 只返回 Int16Array，align 需要 wav 文件；
 * `packages/render/scripts/wav.ts` 不在可复用位置。这里先提供 Agent 侧最小实现，
 * 等 infra/assets 或 packages/tts 暴露统一 writeWav 后替换（已记录在 README）。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeWav(
  filePath: string,
  pcm: Int16Array,
  sampleRate: number,
  channels = 1,
): void {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`sampleRate 必须是正整数，实际 ${sampleRate}`);
  }
  if (channels !== 1) {
    throw new RangeError("Agent 侧 writeWav 目前只支持单声道");
  }
  if (!(pcm instanceof Int16Array)) {
    throw new TypeError("pcm 必须是 Int16Array");
  }

  const bytesPerSample = 2;
  const dataSize = pcm.length * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // fmt chunk size
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < pcm.length; i += 1) {
    buffer.writeInt16LE(pcm[i]!, 44 + i * bytesPerSample);
  }

  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, buffer);
}
