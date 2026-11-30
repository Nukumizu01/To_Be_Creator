/**
 * 音频 fixture 的纯生成逻辑（无文件 I/O）。
 *
 * 为什么需要它：render demo 之前用 `scripts/wav.ts` 在运行时合成占位音频，
 * 导致 demo 验证的不是「读一条真实音轨」，而是「合成器 + mux」。
 * 这里把 15s 音轨固化成仓库里的 wav（32k / mono / 16bit / 480000 样本），
 * 由 `gen-audio-fixtures.ts` 落盘，测试再逐字节比对，保证可复现。
 *
 * 时间只按整数采样点生成；15s 对应 450 帧 @ 30fps，不做浮点秒累加。
 */

import type { VideoSpec } from "../src/index.js";

export const AUDIO_FIXTURE_SAMPLE_RATE = 32_000;
export const AUDIO_FIXTURE_FRAMES = 450;
export const AUDIO_FIXTURE_SAMPLES = 480_000; // 15s × 32000，精确值
export const VOICE_FIXTURE_PATH = "audio/demo-15s.wav";
export const BGM_FIXTURE_PATH = "audio/demo-bgm-15s.wav";

/** 16-bit PCM WAV（单声道 / 双声道都支持，fixture 只用单声道）。 */
export function encodePcm16Wav(
  samples: Int16Array,
  sampleRate: number,
  channels = 1,
): Buffer {
  if (channels < 1) throw new Error("channels 必须 ≥ 1");
  const frames = Math.floor(samples.length / channels);
  const dataSize = frames * channels * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < samples.length; i += 1) {
    buffer.writeInt16LE(samples[i]!, 44 + i * 2);
  }
  return buffer;
}

function toPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = Math.round(value * 32767);
  }
  return out;
}

/** 音高表：五声音阶，按字轮换，只为让 demo 听得出「每个字在响」。 */
const WORD_TONES = [174.61, 196.0, 220.0, 246.94, 261.63] as const;

/**
 * 按 fixture 的词流生成 15s 人声占位轨：每个字一段短音，字间留静音。
 * 频率 / 包络完全由字下标与整数采样点决定，同输入同字节。
 */
export function renderVoiceFixture(spec: VideoSpec): Int16Array {
  const chapter = spec.chapters[0];
  if (!chapter) throw new Error("fixture 至少需要一章");
  const { fps } = spec.size;
  const { sampleRate } = chapter.measurement.asset;
  if (sampleRate !== AUDIO_FIXTURE_SAMPLE_RATE) {
    throw new Error(`fixture 采样率必须是 ${AUDIO_FIXTURE_SAMPLE_RATE}，实际 ${sampleRate}`);
  }

  const limitFrame = AUDIO_FIXTURE_FRAMES;
  const totalSamples = Math.round((limitFrame * sampleRate) / fps);
  if (totalSamples !== AUDIO_FIXTURE_SAMPLES) {
    throw new Error(`15s 样本数应为 ${AUDIO_FIXTURE_SAMPLES}，实际 ${totalSamples}`);
  }

  const samples = new Float32Array(totalSamples);
  const attack = Math.max(1, Math.round(sampleRate * 0.006));
  const release = Math.max(1, Math.round(sampleRate * 0.012));

  let toneIndex = 0;
  for (const shot of chapter.shots) {
    if (shot.startFrame >= limitFrame) continue;
    for (let index = shot.fromWord; index <= shot.toWord; index += 1) {
      const word = chapter.measurement.words[index];
      if (!word) continue;
      const start = Math.max(0, Math.min(totalSamples, word.startSample));
      const end = Math.max(start, Math.min(totalSamples, word.endSample));
      if (end <= start) continue;

      const frequency = WORD_TONES[toneIndex % WORD_TONES.length]!;
      toneIndex += 1;
      for (let i = start; i < end; i += 1) {
        const offset = i - start;
        const remaining = end - i;
        const envelope = Math.min(1, offset / attack) * Math.min(1, remaining / release);
        const t = i / sampleRate;
        const value =
          Math.sin(2 * Math.PI * frequency * t) * 0.75 +
          Math.sin(2 * Math.PI * frequency * 2 * t) * 0.25;
        samples[i] = (samples[i] ?? 0) + value * 0.28 * envelope;
      }
    }
  }
  return toPcm16(samples);
}

/**
 * BGM 占位轨：三个整数周期正弦 + 慢 LFO，15s 循环点无爆音。
 * 频率选择保证 15s 内是整数个周期（110 × 15 = 1650）。
 */
export function renderBgmFixture(): Int16Array {
  const samples = new Float32Array(AUDIO_FIXTURE_SAMPLES);
  const base = 110;
  for (let i = 0; i < AUDIO_FIXTURE_SAMPLES; i += 1) {
    const t = i / AUDIO_FIXTURE_SAMPLE_RATE;
    const slow = 0.6 + 0.4 * Math.sin(2 * Math.PI * (1 / 3) * t);
    const value =
      Math.sin(2 * Math.PI * base * t) * 0.5 +
      Math.sin(2 * Math.PI * base * 1.5 * t) * 0.3 +
      Math.sin(2 * Math.PI * base * 2 * t) * 0.2;
    samples[i] = value * 0.08 * slow;
  }
  return toPcm16(samples);
}
