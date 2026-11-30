/**
 * AlignTool：对齐器接口（services/align 的 C 线契约）。
 *
 * 输入：整轨 wavPath + concat 产出的 segments（id/text/startSample/endSample）。
 * 输出：whisperx 风格的 words[] + checks；partial / segmentsComplete=false 必须失败。
 * 本文件的 Fake 只用于测试，不调用 WhisperX。
 */

import { spokenText, type Word } from "@video/spec";

export interface AlignSegmentInput {
  id: string;
  text: string;
  startSample: number;
  endSample: number;
}

export interface AlignRequest {
  wavPath: string;
  segments: AlignSegmentInput[];
  /** fake 用于回显；HTTP 实现可以只读 wav 头。 */
  sampleRate?: number;
  language?: string;
  windowPadMs?: number;
  minScore?: number;
}

export interface AlignChecks {
  segmentsComplete: boolean;
  requestedSegments: number;
  failedSegments: string[];
  wordsMonotonic?: boolean;
  coverageComplete?: boolean;
  expectedWords?: number;
  actualWords?: number;
  firstWordAtSegmentStart?: boolean;
  lastWordAtSegmentEnd?: boolean;
  globalAdjustments?: number;
}

export interface AlignResult {
  ok: boolean;
  partial: boolean;
  sampleRate: number;
  durationSamples: number;
  durationMs: number;
  wavPath: string;
  words: Word[];
  checks: AlignChecks;
  warnings: string[];
  errors: string[];
}

export interface AlignTool {
  align(request: AlignRequest): Promise<AlignResult>;
}

export type FakeAlignMode = "ok" | "partial" | "segmentsIncomplete" | "badText";

export interface FakeAlignOptions {
  /** 用 1ch-60s fixture 的 measurement.words 作为时长/置信度模板。 */
  templateWords?: readonly Word[];
  mode?: FakeAlignMode;
  sampleRate?: number;
}

const DEFAULT_TEMPLATE: Word[] = [
  { t: "示", segId: "s001", startSample: 0, endSample: 8_000, score: 0.96, estimated: false },
  { t: "例", segId: "s001", startSample: 8_000, endSample: 15_000, score: 0.94, estimated: false },
  { t: "文", segId: "s001", startSample: 15_000, endSample: 23_000, score: 0.9, estimated: false },
  { t: "本", segId: "s001", startSample: 23_000, endSample: 32_000, score: 0.88, estimated: true },
];

function allocateExact(weights: number[], total: number): number[] {
  if (weights.length === 0) return [];
  if (total < weights.length) {
    throw new Error(`样本数 ${total} 少于字数 ${weights.length}，无法每字至少 1 样本`);
  }
  const safe = weights.map((weight) => (weight > 0 ? weight : 1));
  const sum = safe.reduce((acc, weight) => acc + weight, 0);
  const raw = safe.map((weight) => (weight / sum) * total);
  const floors = raw.map(Math.floor);
  let left = total - floors.reduce((acc, value) => acc + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const item of order) {
    if (left <= 0) break;
    floors[item.index] = (floors[item.index] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

/**
 * 假对齐：按 fixture 的每字时长比例，把每个段的采样窗口分给 spokenText 的每个字。
 * 这样返回的 words 总能覆盖 segment 的朗读文本，能过 spec 恒等式 2。
 */
export class FakeAlignTool implements AlignTool {
  calls = 0;
  readonly requests: AlignRequest[] = [];

  private readonly template: readonly Word[];
  private readonly mode: FakeAlignMode;
  private readonly sampleRate: number;

  constructor(options: FakeAlignOptions = {}) {
    this.template =
      options.templateWords && options.templateWords.length > 0
        ? options.templateWords
        : DEFAULT_TEMPLATE;
    this.mode = options.mode ?? "ok";
    this.sampleRate = options.sampleRate ?? 32_000;
  }

  async align(request: AlignRequest): Promise<AlignResult> {
    this.calls += 1;
    this.requests.push(request);

    const sampleRate = request.sampleRate ?? this.sampleRate;
    const lastEnd = request.segments.at(-1)?.endSample ?? 0;
    const base: Pick<AlignResult, "sampleRate" | "durationSamples" | "durationMs" | "wavPath"> = {
      sampleRate,
      durationSamples: lastEnd,
      durationMs: Math.round((lastEnd * 1000) / sampleRate),
      wavPath: request.wavPath,
    };

    if (this.mode === "partial") {
      return {
        ...base,
        ok: true,
        partial: true,
        words: [],
        checks: {
          segmentsComplete: false,
          requestedSegments: request.segments.length,
          failedSegments: request.segments.map((segment) => segment.id),
          coverageComplete: false,
        },
        warnings: ["fake align: partial=true"],
        errors: [],
      };
    }

    if (this.mode === "segmentsIncomplete") {
      return {
        ...base,
        ok: true,
        partial: false,
        words: [],
        checks: {
          segmentsComplete: false,
          requestedSegments: request.segments.length,
          failedSegments: request.segments.map((segment) => segment.id),
          coverageComplete: false,
        },
        warnings: ["fake align: segmentsComplete=false"],
        errors: [],
      };
    }

    const words: Word[] = [];
    const failedSegments: string[] = [];
    let templateOffset = 0;

    for (const segment of request.segments) {
      const spoken = Array.from(spokenText(segment.text));
      const total = segment.endSample - segment.startSample;
      if (spoken.length === 0 || total < spoken.length) {
        failedSegments.push(segment.id);
        continue;
      }

      const weights = spoken.map((_, index) => {
        const templateWord = this.template[(templateOffset + index) % this.template.length]!;
        return Math.max(1, templateWord.endSample - templateWord.startSample);
      });
      const lengths = allocateExact(weights, total);

      let cursor = segment.startSample;
      spoken.forEach((char, index) => {
        const length = lengths[index] ?? 1;
        const startSample = cursor;
        const endSample = startSample + length;
        cursor = endSample;
        const templateWord = this.template[(templateOffset + index) % this.template.length]!;
        words.push({
          t: this.mode === "badText" && words.length === 0 ? "错" : char,
          segId: segment.id,
          startSample,
          endSample,
          score: templateWord.score ?? 0.9,
          estimated: templateWord.estimated ?? false,
        });
      });
      templateOffset += spoken.length;
    }

    const ok = failedSegments.length === 0;
    return {
      ...base,
      ok,
      partial: !ok,
      words,
      checks: {
        segmentsComplete: ok,
        requestedSegments: request.segments.length,
        failedSegments,
        wordsMonotonic: true,
        coverageComplete: ok,
        expectedWords: words.length,
        actualWords: words.length,
        firstWordAtSegmentStart: words[0]?.startSample === 0,
        lastWordAtSegmentEnd: words.at(-1)?.endSample === lastEnd,
        globalAdjustments: 0,
      },
      warnings: [],
      errors: ok ? [] : failedSegments.map((id) => `${id}: fake align failed`),
    };
  }
}
