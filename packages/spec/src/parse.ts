/**
 * 唯一解析入口（闸门 1）。
 *
 * 五处必须调用：API 收到 Agent 输出 / TTS 回写后 / 渲染入队前 / Verify 读取 / 前端拿预览。
 * 任何下游 `JSON.parse` 后直接用，都算 bug。
 */

import type { PathSegment, SpecIssue } from "./errors.js";
import { SpecValidationError, toJsonPath } from "./errors.js";
import { collectInvariantIssues } from "./invariants.js";
import { VideoSpecSchema, type SpecSummary, type VideoSpec } from "./spec.js";
import { roundDiv, videoDurationSamples, videoTotalFrames } from "./timing.js";

export type SafeParseResult =
  | { success: true; data: VideoSpec }
  | { success: false; error: SpecValidationError };

type StructuralIssue = {
  code: string;
  message: string;
  path: readonly PropertyKey[];
  keys?: readonly string[];
};

function fromStructuralIssues(issues: readonly StructuralIssue[]): SpecIssue[] {
  return issues.map((issue) => {
    const path = issue.path.filter(
      (key): key is string | number => typeof key === "string" || typeof key === "number",
    ) as PathSegment[];
    const unknown = issue.code === "unrecognized_keys" && issue.keys ? `（多余字段：${issue.keys.join(", ")}）` : "";
    return {
      code: `SCHEMA_${issue.code.toUpperCase()}`,
      message: `${issue.message}${unknown}`,
      path,
      jsonPath: toJsonPath(path),
    };
  });
}

/**
 * 结构校验（zod）→ 五条恒等式 + 校验器。全量收集，不 fail-fast。
 */
export function safeParseSpec(input: unknown): SafeParseResult {
  const parsed = VideoSpecSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: new SpecValidationError(fromStructuralIssues(parsed.error.issues), "schema") };
  }

  const issues = collectInvariantIssues(parsed.data);
  if (issues.length > 0) {
    return { success: false, error: new SpecValidationError(issues, "invariant") };
  }

  return { success: true, data: parsed.data };
}

/** 失败即抛 SpecValidationError（带 issues + jsonPath）。 */
export function parseSpec(input: unknown): VideoSpec {
  const result = safeParseSpec(input);
  if (!result.success) throw result.error;
  return result.data;
}

/** 只跑不变量（结构已可信时用，例如 resolve 之后自检）。 */
export function validateSpec(spec: VideoSpec): SpecIssue[] {
  return collectInvariantIssues(spec);
}

/** 成片摘要：给日志、成本和进度条用（不参与校验）。 */
export function summarizeSpec(spec: VideoSpec): SpecSummary {
  const durationSamples = videoDurationSamples(spec);
  const sampleRate = spec.chapters[0]!.measurement.asset.sampleRate;
  return {
    chapters: spec.chapters.length,
    segments: spec.chapters.reduce((sum, chapter) => sum + chapter.script.segments.length, 0),
    words: spec.chapters.reduce((sum, chapter) => sum + chapter.measurement.words.length, 0),
    shots: spec.chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0),
    durationSamples,
    durationMs: roundDiv(durationSamples * 1000, sampleRate),
    totalFrames: videoTotalFrames(spec),
  };
}
