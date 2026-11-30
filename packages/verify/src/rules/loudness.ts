/**
 * 规则 5：音量 −14 LUFS。
 *
 * 用 loudnorm analysis 的 integrated loudness 判定；±1.5 LU 内算合格，
 * 超过 ±3 LU 升为 error。True peak > −1 dBTP 单独提示（会爆音）。
 */

import { shotAt } from "../chapters";
import { atLabel, type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const TARGET_LUFS = -14;
const TOLERANCE_LU = 1.5;
const ERROR_TOLERANCE_LU = 3;
const TRUE_PEAK_LIMIT = -1;

export function loudness(context: RuleContext): RuleResult {
  if (!context.loudness) {
    const shot = context.shots[0];
    const issue: RawIssue = {
      chapterId: shot?.chapterId ?? "ch01",
      shotId: shot?.id ?? "sh000",
      timeMs: 0,
      severity: "error",
      rule: "loudness",
      detail: context.audioWindows.length === 0 ? "没有音轨，无法量 LUFS" : "loudnorm 测量失败（音轨过短或损坏）",
      suggestion: "补一条 48kHz 立体声混音，终混再走 loudnorm -14 LUFS。",
      confidence: 0.7,
    };
    return {
      outcome: {
        rule: "loudness",
        label: "音量 −14 LUFS",
        pass: false,
        detected: 1,
        listed: 1,
        detail: issue.detail,
        measured: { measuredLufs: null, truePeakDb: null },
      },
      issues: [issue],
    };
  }

  const delta = context.loudness.integratedLufs - TARGET_LUFS;
  const issues: RawIssue[] = [];

  if (Math.abs(delta) > TOLERANCE_LU) {
    const shot = shotAt(context.shots, 0);
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: 0,
      severity: Math.abs(delta) > ERROR_TOLERANCE_LU ? "error" : "warn",
      rule: "loudness",
      detail: `整片 ${context.loudness.integratedLufs.toFixed(1)} LUFS @ 0.00s（目标 −14，偏差 ${delta > 0 ? "+" : ""}${delta.toFixed(1)} LU）`,
      suggestion:
        delta > 0
          ? "终混增益降到 −14 LUFS（别用限幅硬压，会丢瞬态）。"
          : "整体提升响度到 −14 LUFS，避免手机外放听不清。",
      confidence: 0.95,
    });
  }

  if (context.loudness.truePeakDb > TRUE_PEAK_LIMIT) {
    const shot = shotAt(context.shots, 0);
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: 0,
      severity: "warn",
      rule: "loudness",
      detail: `True peak ${context.loudness.truePeakDb.toFixed(1)} dBTP（上限 −1）`,
      suggestion: "在终混末端加 1–2dB 的峰值余量，或对鼓点做瞬态限幅。",
      confidence: 0.9,
    });
  }

  const outcome: CheckOutcome = {
    rule: "loudness",
    label: "音量 −14 LUFS",
    pass: issues.length === 0,
    detected: issues.length,
    listed: issues.length,
    detail:
      issues.length === 0
        ? `${context.loudness.integratedLufs.toFixed(1)} LUFS / 峰 ${context.loudness.truePeakDb.toFixed(1)} dBTP（合格）`
        : `${context.loudness.integratedLufs.toFixed(1)} LUFS（偏差 ${delta > 0 ? "+" : ""}${delta.toFixed(1)} LU）/ 峰 ${context.loudness.truePeakDb.toFixed(1)} dBTP @ ${atLabel(0)}`,
    measured: {
      measuredLufs: Number(context.loudness.integratedLufs.toFixed(2)),
      truePeakDb: Number(context.loudness.truePeakDb.toFixed(2)),
      lra: Number(context.loudness.lra.toFixed(2)),
    },
  };

  return { outcome, issues };
}
