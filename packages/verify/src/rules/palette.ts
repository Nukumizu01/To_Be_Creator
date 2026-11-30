/**
 * 规则 8：主色 ≤3。
 *
 * 「主色」= 全片占比 ≥6% 且互相距离 >52（RGB 欧氏）的颜色簇。
 * 这是色彩纪律的代理指标：good-vido 里一致性强的片子都有明确的 2–3 色系统。
 */

import { shotAt } from "../chapters";
import type { RawIssue, RuleContext, RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const MAX_COLORS = 3;

export function palette(context: RuleContext): RuleResult {
  const colors = context.palette;
  const issues: RawIssue[] = [];
  const listed = colors.map((color) => `${color.hex} ${(color.share * 100).toFixed(0)}%`).join(" / ");

  if (colors.length > MAX_COLORS) {
    const shot = shotAt(context.shots, 0);
    issues.push({
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: 0,
      severity: "warn",
      rule: "palette",
      detail: `主色 ${colors.length} 个：${listed}（上限 ${MAX_COLORS}）`,
      suggestion: `压到 3 色以内：保留占比最高的两色 + 一个强调色（${colors[0]?.hex ?? ""}/${colors[1]?.hex ?? ""}），其余颜色降饱和或只在单个镜头里出现。`,
      confidence: 0.62,
    });
  }

  const outcome: CheckOutcome = {
    rule: "palette",
    label: "主色 ≤3",
    pass: issues.length === 0,
    detected: issues.length,
    listed: issues.length,
    detail: colors.length === 0 ? "没有稳定主色（画面过碎）" : `${colors.length} 个主色：${listed}`,
    measured: {
      dominantColors: colors.length,
      topShare: Number((colors[0]?.share ?? 0).toFixed(3)),
      summary: listed,
    },
  };

  return { outcome, issues };
}
