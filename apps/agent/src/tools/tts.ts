/**
 * TTS 接口（design §7 / §8.2）。
 *
 * 前半段只定义契约 + fake；真实现由 `packages/tts` 接入，Agent 节点不直接碰音频。
 */

import { createHash } from "node:crypto";
import { countHan, splitSpeechClauses } from "../lib/text.js";
import type { Script } from "../schemas.js";

export interface VoiceProfileRef {
  profileId: string;
  version: string;
  seed: number;
}

export interface TtsClauseLedger {
  text: string;
  startSample: number;
  endSample: number;
  pauseSamples: number;
}

export interface TtsSynthesizeRequest {
  script: Script;
  voice: VoiceProfileRef;
}

export interface TtsSynthesizeResult {
  assetId: string;
  sampleRate: number;
  durationSamples: number;
  clauses: TtsClauseLedger[];
}

export interface TtsTool {
  synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

const FAKE_SAMPLE_RATE = 32_000;
const FAKE_CHARS_PER_SECOND = 4.8;

function allocateSamples(weights: number[], total: number): number[] {
  const safeWeights = weights.map((w) => (w > 0 ? w : 1));
  const totalWeight = safeWeights.reduce((sum, w) => sum + w, 0);
  const raw = safeWeights.map((w) => (w / totalWeight) * total);
  const floors = raw.map(Math.floor);
  let leftover = total - floors.reduce((sum, n) => sum + n, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const item of order) {
    if (leftover <= 0) break;
    floors[item.index] = (floors[item.index] ?? 0) + 1;
    leftover -= 1;
  }
  return floors;
}

/**
 * 假 TTS：不生成音频、不写盘。
 * 只按稿件汉字数估一个确定性的采样点账本，保证 Σ(段 + 停顿) == 总样本。
 */
export class FakeTtsTool implements TtsTool {
  calls = 0;

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    this.calls += 1;
    const clauses = splitSpeechClauses(request.script.text);
    const totalHan = request.script.text.match(/\p{Script=Han}/gu)?.length ?? 0;
    const durationSamples = Math.max(
      clauses.length,
      Math.round((totalHan / FAKE_CHARS_PER_SECOND) * FAKE_SAMPLE_RATE),
    );
    const samples = allocateSamples(clauses.map((clause) => countHan(clause)), durationSamples);

    let cursor = 0;
    const ledger: TtsClauseLedger[] = clauses.map((text, index) => {
      const length = samples[index] ?? 0;
      const startSample = cursor;
      const endSample = startSample + length;
      cursor = endSample;
      return { text, startSample, endSample, pauseSamples: 0 };
    });

    const hash = createHash("sha256")
      .update(JSON.stringify({ text: request.script.text, voice: request.voice }))
      .digest("hex");

    return {
      assetId: `sha256:${hash}`,
      sampleRate: FAKE_SAMPLE_RATE,
      durationSamples: cursor,
      clauses: ledger,
    };
  }
}
