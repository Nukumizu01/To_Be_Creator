/**
 * 规则 2：每 1.5–3s 一个信息增量。
 *
 * 增量来自 shots.ts 的事件流（剪切 / 色彩突变 / 运动突变 / 字幕换行 / 声音落点）。
 * 只惩罚「连续 >3s 一个增量都没有」的窗口——1.5s 是理想值，不作为硬阈值，
 * 否则慢节奏片（073/120）会被整片误报。
 */

import { shotAt } from "../chapters";
import { atLabel, capIssues, ms, type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const MAX_GAP_MS = 3000;

export function infoIncrement(context: RuleContext): RuleResult {
  const gaps = context.gaps.filter((gap) => gap.durationMs > MAX_GAP_MS);
  const issues: RawIssue[] = [];

  for (const gap of gaps) {
    const shot = shotAt(context.shots, gap.startMs);
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(gap.startMs),
      endMs: Math.round(gap.endMs),
      severity: gap.durationMs > 6000 ? "error" : "warn",
      rule: "info-increment",
      detail: `${ms(gap.durationMs)} 无增量（${atLabel(gap.startMs)} → ${atLabel(gap.endMs)}）`,
      suggestion: `在 ${atLabel(gap.startMs + MAX_GAP_MS)} 前给一个新信息（换景别/新事实字幕/新增音效）；若这一段是留白，明确留白到 1.5s 就够。`,
      confidence: 0.62,
    });
  }

  const totalGapMs = gaps.reduce((sum, gap) => sum + gap.durationMs, 0);
  const longest = gaps.reduce((max, gap) => Math.max(max, gap.durationMs), 0);
  const outcome: CheckOutcome = {
    rule: "info-increment",
    label: "每 1.5–3s 一个信息增量",
    pass: gaps.length === 0,
    detected: gaps.length,
    listed: 0,
    detail:
      gaps.length === 0
        ? `最大空档 ${ms(longest)}，未超过 3s（共 ${context.increments.length} 个增量）`
        : `${gaps.length} 段空档 >3s，累计 ${ms(totalGapMs)}，最长 ${ms(longest)}`,
    measured: {
      increments: context.increments.length,
      gaps: gaps.length,
      totalGapMs: Math.round(totalGapMs),
      longestGapMs: Math.round(longest),
    },
  };

  const listed = capIssues(issues, context.maxIssues);
  outcome.listed = listed.length;
  return { outcome, issues: listed };
}
