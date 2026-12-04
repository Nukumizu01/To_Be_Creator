/**
 * 真实对齐 tool：POST services/align `/align`。
 *
 * 契约见 services/align/CONTRACT.md：payload 只传采样点；partial / segmentsComplete=false
 * 必须失败并保留 failedSegments，绝不把半份 words 写进 spec。
 */

import { WordSchema, type Word } from "@video/spec";
import type {
  AlignChecks,
  AlignRequest,
  AlignResult,
  AlignTool,
} from "./align.js";

interface AlignHttpResponse {
  ok?: boolean;
  sampleRate?: number;
  durationSamples?: number;
  durationMs?: number;
  partial?: boolean;
  words?: unknown[];
  checks?: Partial<AlignChecks> & { failedSegments?: string[] };
  warnings?: string[];
  errors?: string[];
}

export interface HttpAlignOptions {
  baseUrl?: string;
  timeoutMs?: number;
  language?: string;
  minScore?: number;
}

function parseWords(raw: unknown[] | undefined): Word[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw.map((item) => WordSchema.parse(item));
}

export class HttpAlignTool implements AlignTool {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly language: string;
  private readonly minScore: number;

  constructor(options: HttpAlignOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env["AGENT_ALIGN_BASE_URL"] ?? "http://127.0.0.1:8787").replace(
      /\/+$/u,
      "",
    );
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.language = options.language ?? "zh";
    this.minScore = options.minScore ?? 0.5;
  }

  async align(request: AlignRequest): Promise<AlignResult> {
    const response = await fetch(`${this.baseUrl}/align`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        wavPath: request.wavPath,
        sampleRate: request.sampleRate,
        language: request.language ?? this.language,
        minScore: request.minScore ?? this.minScore,
        ...(request.windowPadMs !== undefined ? { windowPadMs: request.windowPadMs } : {}),
        segments: request.segments.map((segment) => ({
          id: segment.id,
          text: segment.text,
          startSample: segment.startSample,
          endSample: segment.endSample,
        })),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await response.text();
    let payload: AlignHttpResponse;
    try {
      payload = JSON.parse(text) as AlignHttpResponse;
    } catch {
      throw new Error(`align 返回非 JSON（${response.status}）：${text.slice(0, 300)}`);
    }

    if (!response.ok || payload.ok === false) {
      const detail =
        (payload as { error?: { code?: string; message?: string } }).error ??
        (payload as { message?: string });
      const detailText =
        detail && typeof detail === "object"
          ? `${"code" in detail ? (detail.code ?? "") : ""} ${"message" in detail ? (detail.message ?? "") : ""}`
          : text.slice(0, 300);
      throw new Error(`align 失败（${response.status}）：${detailText}`);
    }

    const checks: AlignChecks = {
      segmentsComplete: payload.checks?.segmentsComplete ?? false,
      requestedSegments: payload.checks?.requestedSegments ?? request.segments.length,
      failedSegments: payload.checks?.failedSegments ?? [],
      ...(payload.checks?.wordsMonotonic !== undefined
        ? { wordsMonotonic: payload.checks.wordsMonotonic }
        : {}),
      ...(payload.checks?.coverageComplete !== undefined
        ? { coverageComplete: payload.checks.coverageComplete }
        : {}),
      ...(payload.checks?.expectedWords !== undefined
        ? { expectedWords: payload.checks.expectedWords }
        : {}),
      ...(payload.checks?.actualWords !== undefined
        ? { actualWords: payload.checks.actualWords }
        : {}),
      ...(payload.checks?.firstWordAtSegmentStart !== undefined
        ? { firstWordAtSegmentStart: payload.checks.firstWordAtSegmentStart }
        : {}),
      ...(payload.checks?.lastWordAtSegmentEnd !== undefined
        ? { lastWordAtSegmentEnd: payload.checks.lastWordAtSegmentEnd }
        : {}),
      ...(payload.checks?.globalAdjustments !== undefined
        ? { globalAdjustments: payload.checks.globalAdjustments }
        : {}),
    };

    const words = parseWords(payload.words);
    const partial = payload.partial === true;
    const ok = !partial && checks.segmentsComplete && words.length > 0;

    if (!ok) {
      const failed = new Set(checks.failedSegments);
      const failedDetail = request.segments
        .filter((segment) => failed.has(segment.id))
        .map((segment) => ({
          id: segment.id,
          text: segment.text,
          durationSamples: segment.endSample - segment.startSample,
        }));
      console.error(
        "[align] partial",
        JSON.stringify({
          failedSegments: checks.failedSegments,
          failedDetail,
          errors: payload.errors ?? [],
          warnings: payload.warnings ?? [],
        }),
      );
    }

    return {
      ok,
      partial,
      sampleRate: payload.sampleRate ?? request.sampleRate ?? 32_000,
      durationSamples: payload.durationSamples ?? 0,
      durationMs: payload.durationMs ?? 0,
      wavPath: request.wavPath,
      words,
      checks,
      warnings: payload.warnings ?? [],
      errors: payload.errors ?? [],
    };
  }
}
