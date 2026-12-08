/**
 * 看一条 WAV 的静音分布，用来调「句内停顿压缩」。
 *
 * 用法：
 *   pnpm --filter @video/tts pause:report D:\cache\vibe-video\tts\chapters\...\xxx.wav
 *
 * 只读：不改音频。阈值与 trimSilence 默认口径一致（2% 峰值 / 绝对 120）。
 */

import { readFileSync } from "node:fs";

import { roundDiv } from "@video/spec";

import { parseWav } from "../src/index.js";

const file = process.argv[2];
if (file === undefined || file.length === 0) {
  console.error("用法：pnpm --filter @video/tts pause:report <wav>");
  process.exit(2);
}

const wav = parseWav(readFileSync(file));
const sampleRate = wav.sampleRate;
const frameMs = 10;
const frameSamples = Math.max(1, roundDiv(frameMs * sampleRate, 1000));
const frameCount = roundDiv(wav.pcm.length + frameSamples - 1, frameSamples);

let peak = 0;
for (const sample of wav.pcm) {
  const amplitude = Math.abs(sample);
  if (amplitude > peak) peak = amplitude;
}
const threshold = Math.max(120, roundDiv(peak * 20, 1000));

const silent = new Uint8Array(frameCount);
for (let frame = 0; frame < frameCount; frame += 1) {
  const start = frame * frameSamples;
  const end = Math.min(start + frameSamples, wav.pcm.length);
  let sum = 0;
  for (let i = start; i < end; i += 1) sum += Math.abs(wav.pcm[i]!);
  silent[frame] = sum < threshold * (end - start) ? 1 : 0;
}

interface Pause {
  readonly startMs: number;
  readonly durationMs: number;
  readonly position: "head" | "internal" | "tail";
}

const pauses: Pause[] = [];
let frame = 0;
while (frame < frameCount) {
  if (silent[frame] === 0) {
    frame += 1;
    continue;
  }
  const startFrame = frame;
  while (frame < frameCount && silent[frame] === 1) frame += 1;
  const endFrame = frame;
  const startSample = startFrame * frameSamples;
  const endSample = Math.min(endFrame * frameSamples, wav.pcm.length);
  const durationSamples = endSample - startSample;
  if (durationSamples < roundDiv(80 * sampleRate, 1000)) continue;
  pauses.push({
    startMs: roundDiv(startSample * 1000, sampleRate),
    durationMs: roundDiv(durationSamples * 1000, sampleRate),
    position:
      startFrame === 0
        ? "head"
        : endFrame === frameCount
          ? "tail"
          : "internal",
  });
}

console.log(
  JSON.stringify(
    {
      file,
      sampleRate,
      durationMs: roundDiv(wav.pcm.length * 1000, sampleRate),
      peak,
      threshold,
      pauses,
    },
    null,
    2,
  ),
);
