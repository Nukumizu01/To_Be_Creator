/**
 * 规则 6：首 1.5s 出主题。
 *
 * 机检能判的是「第一帧值不值得截图」：足够亮、有对比、有细节（锐度 ≥ 全片中位数的一半），
 * 且不是黑场/纯色卡。语义上的「主题」交给 VLM 的选题/创意两维。
 */

import { shotAt } from "../chapters";
import { type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const HOOK_MS = 1500;
const MIN_LUMA = 25;
const MIN_STD = 10;
const SHARPNESS_RATIO = 0.5;

export function hookFirstFrame(context: RuleContext): RuleResult {
  const hookFrames = context.frames.filter((frame) => frame.timeMs < HOOK_MS);
  const issues: RawIssue[] = [];

  const maxEdge = hookFrames.reduce((max, frame) => Math.max(max, frame.edge), 0);
  const darkRatio =
    hookFrames.length > 0
      ? hookFrames.filter((frame) => frame.luma < 18).length / hookFrames.length
      : 0;
  const first = hookFrames[0];
  const shot = shotAt(context.shots, 0);

  if (hookFrames.length === 0) {
    return {
      outcome: {
        rule: "hook-first-frame",
        label: "首 1.5s 出主题",
        pass: true,
        detected: 0,
        listed: 0,
        detail: "片长不足 1.5s，跳过",
      },
      issues: [],
    };
  }

  if (darkRatio > 0.5) {
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: 0,
      severity: "error",
      rule: "hook-first-frame",
      detail: `前 1.5s 有 ${(darkRatio * 100).toFixed(0)}% 采样帧接近黑场（首帧亮度 ${(first?.luma ?? 0).toFixed(0)}）`,
      suggestion: "把 0–1.5s 换成全片最强的一帧（主体+反差），黑场/logo/渐显往后挪或删掉。",
      confidence: 0.9,
    });
  } else if (maxEdge < context.medianSharpness * SHARPNESS_RATIO) {
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: 0,
      severity: "warn",
      rule: "hook-first-frame",
      detail: `前 1.5s 最高锐度 ${maxEdge.toFixed(1)}，低于全片中位数 ${context.medianSharpness.toFixed(1)} 的一半`,
      suggestion: "首 1.5s 用有明确主体、有细节的一帧；纯色卡/糊画面/远景空镜都撑不起钩子。",
      confidence: 0.7,
    });
  }

  const outcome: CheckOutcome = {
    rule: "hook-first-frame",
    label: "首 1.5s 出主题",
    pass: issues.length === 0,
    detected: issues.length,
    listed: issues.length,
    detail:
      issues.length === 0
        ? `首帧亮度 ${(first?.luma ?? 0).toFixed(0)}、锐度 ${maxEdge.toFixed(1)}（中位数 ${context.medianSharpness.toFixed(1)}）`
        : issues[0]?.detail ?? "",
    measured: {
      firstLuma: Number((first?.luma ?? 0).toFixed(1)),
      hookMaxEdge: Number(maxEdge.toFixed(2)),
      medianSharpness: Number(context.medianSharpness.toFixed(2)),
      darkRatio: Number(darkRatio.toFixed(3)),
    },
  };

  return { outcome, issues };
}
