/**
 * 规则 4：无黑帧、无静音 >0.5s。
 *
 * 黑帧 / 静音都按「连续 ≥ 阈值」报，单采样点的闪黑（转场效果）不算问题。
 * 黑帧来自采样帧（亮度 <20 且标准差 <10），静音来自 100ms 音频窗口。
 */

import { shotAt } from "../chapters";
import { atLabel, capIssues, mergeIntervals, ms, type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const BLACK_LUMA = 20;
const BLACK_STD = 10;
const MIN_BLACK_MS = 200;
const MIN_SILENCE_MS = 500;

export function blackFrameSilence(context: RuleContext): RuleResult {
  const sampleMs = 1000 / context.sampleFps;

  const blackIntervals = context.frames
    .filter((frame) => frame.luma < BLACK_LUMA && frame.lumaStd < BLACK_STD)
    .map((frame) => ({ startMs: frame.timeMs, endMs: frame.timeMs + sampleMs }));
  const blackSegments = mergeIntervals(blackIntervals, sampleMs * 1.2).filter(
    (segment) => segment.endMs - segment.startMs >= MIN_BLACK_MS,
  );

  const silenceSegments = context.silences.filter((segment) => segment.durationMs >= MIN_SILENCE_MS);

  const issues: RawIssue[] = [];
  for (const segment of blackSegments) {
    const shot = shotAt(context.shots, segment.startMs);
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(segment.startMs),
      severity: "error",
      rule: "black-frame-silence",
      detail: `黑帧 ${ms(segment.endMs - segment.startMs)}（${atLabel(segment.startMs)} → ${atLabel(segment.endMs)}）`,
      suggestion: `删掉 ${shot.id} 里的这段黑场，或改成有信息的转场（色块/遮挡/闪白）。`,
      confidence: 0.88,
    });
  }
  for (const segment of silenceSegments) {
    const shot = shotAt(context.shots, segment.startMs);
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(segment.startMs),
      severity: "warn",
      rule: "black-frame-silence",
      detail: `静音 ${ms(segment.durationMs)}（${atLabel(segment.startMs)} → ${atLabel(segment.endMs)}）`,
      suggestion: `给 ${shot.id} 补环境声/音效/垫乐，或把这段静音剪到 0.5s 以内。`,
      confidence: 0.75,
    });
  }

  const blackTotal = blackSegments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs), 0);
  const silenceTotal = silenceSegments.reduce((sum, segment) => sum + segment.durationMs, 0);

  const outcome: CheckOutcome = {
    rule: "black-frame-silence",
    label: "无黑帧、无静音 >0.5s",
    pass: issues.length === 0,
    detected: issues.length,
    listed: 0,
    detail:
      issues.length === 0
        ? `无黑帧；最长静音 ${ms(context.silences.reduce((max, segment) => Math.max(max, segment.durationMs), 0))}`
        : `黑帧 ${blackSegments.length} 处（${ms(blackTotal)}）、静音 ${silenceSegments.length} 处（${ms(silenceTotal)}）`,
    measured: {
      blackSegments: blackSegments.length,
      blackMs: Math.round(blackTotal),
      silenceSegments: silenceSegments.length,
      silenceMs: Math.round(silenceTotal),
      longestSilenceMs: Math.round(context.silences.reduce((max, segment) => Math.max(max, segment.durationMs), 0)),
    },
  };

  const listed = capIssues(issues, context.maxIssues);
  outcome.listed = listed.length;
  return { outcome, issues: listed };
}
