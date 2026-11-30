/**
 * 规则 7：结尾 3s 有可截图帧。
 *
 * 两个失败模式：① 渐隐到黑场；② 最后 3s 没有一张「有细节、亮度正常」的帧
 * （纯字幕卡、感谢观看、空白）。判据用锐度相对全片中位数，避免不同画风互相比较。
 */

import { shotAt } from "../chapters";
import { atLabel, type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const ENDING_MS = 3000;
const FADE_MS = 500;
const SHARPNESS_RATIO = 0.5;

export function endingFreeze(context: RuleContext): RuleResult {
  const durationMs = context.durationMs;
  const windowStart = Math.max(0, durationMs - ENDING_MS);
  const endingFrames = context.frames.filter((frame) => frame.timeMs >= windowStart);
  const fadeFrames = context.frames.filter((frame) => frame.timeMs >= durationMs - FADE_MS);
  const shot = shotAt(context.shots, windowStart);

  const issues: RawIssue[] = [];

  const fadeLuma =
    fadeFrames.length > 0 ? fadeFrames.reduce((sum, frame) => sum + frame.luma, 0) / fadeFrames.length : 0;
  // 过亮（纯白卡/logo 底）与过暗都不算「可截图的主体帧」，但要分开描述：
  // 055 的结尾是白色 logo 卡，报「锐度 0」会让人以为是纯黑。
  const candidates = endingFrames.filter((frame) => frame.luma >= 25 && frame.luma <= 240);
  const endingSharpness = candidates.reduce((max, frame) => Math.max(max, frame.edge), 0);
  const endingLuma =
    endingFrames.length > 0 ? endingFrames.reduce((sum, frame) => sum + frame.luma, 0) / endingFrames.length : 0;

  if (fadeLuma < 25) {
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(durationMs - FADE_MS),
      severity: "error",
      rule: "ending-freeze",
      detail: `最后 ${(FADE_MS / 1000).toFixed(1)}s 平均亮度 ${fadeLuma.toFixed(0)}，是渐隐黑场（${atLabel(durationMs - FADE_MS)} → 结尾）`,
      suggestion: "结尾停在可截图的画面上（主体定格 + 一句可复述的话），不要渐隐到黑。",
      confidence: 0.88,
    });
  } else if (candidates.length === 0) {
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(windowStart),
      severity: "warn",
      rule: "ending-freeze",
      detail: `结尾 3s 平均亮度 ${endingLuma.toFixed(0)}，是纯色卡/logo 卡，没有可截图的主体帧`,
      suggestion: "最后 3s 停在人/物/标题的实体画面上；纯 logo 收尾对观众来说等于没有结尾。",
      confidence: 0.72,
    });
  } else if (endingSharpness < context.medianSharpness * SHARPNESS_RATIO) {
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(windowStart),
      severity: "warn",
      rule: "ending-freeze",
      detail: `结尾 3s 最高锐度 ${endingSharpness.toFixed(1)}，低于全片中位数 ${context.medianSharpness.toFixed(1)} 的一半`,
      suggestion: "最后 3s 留一个能当封面的定格帧（人物/关键物件/标题），不要停在字幕卡或空镜。",
      confidence: 0.66,
    });
  }

  const outcome: CheckOutcome = {
    rule: "ending-freeze",
    label: "结尾 3s 有可截图帧",
    pass: issues.length === 0,
    detected: issues.length,
    listed: issues.length,
    detail:
      issues.length === 0
        ? `结尾锐度 ${endingSharpness.toFixed(1)}（中位数 ${context.medianSharpness.toFixed(1)}），最后 0.5s 亮度 ${fadeLuma.toFixed(0)}`
        : issues[0]?.detail ?? "",
    measured: {
      endingSharpness: Number(endingSharpness.toFixed(2)),
      fadeLuma: Number(fadeLuma.toFixed(1)),
      medianSharpness: Number(context.medianSharpness.toFixed(2)),
    },
  };

  return { outcome, issues };
}
