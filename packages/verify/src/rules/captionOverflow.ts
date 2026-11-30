/**
 * 规则 3：字幕不溢出（机检部分）。
 *
 * 「不遮挡主体」需要语义判断，机检只输出测量值（字幕带最大高度占比），
 * 由 VLM 六维里的「设计排版」复核——这样不会用不可靠的启发式拉高误报率。
 *
 * 溢出判据：字幕带触到画面边缘（左/右 2%、下 1.5%）或顶破安全区。
 * 连续 ≥0.3s 才报一条，避免单帧噪点。
 */

import { shotAt } from "../chapters";
import { atLabel, capIssues, mergeIntervals, ms, type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const MARGIN_X = 0.02;
const MARGIN_BOTTOM = 0.985;
const MIN_SEGMENT_MS = 300;
const MIN_CAPTION_RATIO = 0.1;

export function captionOverflow(context: RuleContext): RuleResult {
  const sampleMs = 1000 / context.sampleFps;
  const overflowing: Array<{ startMs: number; endMs: number }> = [];
  let captionFrames = 0;
  let maxHeight = 0;
  let widest = 0;

  for (const frame of context.frames) {
    const box = frame.bottom.textBox;
    if (!box) continue;
    captionFrames += 1;
    const height = box.y1 - box.y0;
    const width = box.x1 - box.x0;
    maxHeight = Math.max(maxHeight, height);
    widest = Math.max(widest, width);
    if (box.x0 < MARGIN_X || box.x1 > 1 - MARGIN_X || box.y1 > MARGIN_BOTTOM) {
      overflowing.push({ startMs: frame.timeMs, endMs: frame.timeMs + sampleMs });
    }
  }

  // 字幕带出现比例太低 = 那是游戏 HUD / 水印 / 纹理，不是字幕系统，不做溢出判定。
  const looksLikeSubtitles = context.captionRatio >= MIN_CAPTION_RATIO;
  const segments = looksLikeSubtitles
    ? mergeIntervals(overflowing, sampleMs * 1.5).filter(
        (segment) => segment.endMs - segment.startMs >= MIN_SEGMENT_MS,
      )
    : [];
  const issues: RawIssue[] = segments.map((segment) => {
    const shot = shotAt(context.shots, segment.startMs);
    return {
      chapterId: shot.chapterId,
      shotId: shot.id,
      timeMs: Math.round(segment.startMs),
      severity: "warn",
      rule: "caption-overflow",
      detail: `字幕带贴边 ${ms(segment.endMs - segment.startMs)}（${atLabel(segment.startMs)} → ${atLabel(segment.endMs)}），最宽 ${(widest * 100).toFixed(0)}% 画宽`,
      suggestion: `给 ${shot.id} 的字幕加 5% 安全区（左右各 5%、底部留 8%），长句换行而不是缩字号。`,
      confidence: 0.58,
    };
  });

  const outcome: CheckOutcome = {
    rule: "caption-overflow",
    label: "字幕不溢出（遮挡主体交 VLM 复核）",
    pass: issues.length === 0,
    detected: issues.length,
    listed: 0,
    detail:
      issues.length === 0
        ? captionFrames === 0
          ? "未检出字幕带（无字幕或字幕不在底部安全区）"
          : !looksLikeSubtitles
            ? `字幕带只出现在 ${(context.captionRatio * 100).toFixed(1)}% 的帧，按 HUD/纹理处理，不做溢出判定`
            : `字幕带 ${(context.captionRatio * 100).toFixed(0)}% 帧出现，未贴边（最宽 ${(widest * 100).toFixed(0)}%，最高 ${(maxHeight * 100).toFixed(0)}%）`
        : `${issues.length} 段字幕贴边，累计 ${ms(segments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs), 0))}`,
    measured: {
      captionRatio: Number(context.captionRatio.toFixed(3)),
      maxBandHeight: Number(maxHeight.toFixed(3)),
      widestBand: Number(widest.toFixed(3)),
    },
  };

  const listed = capIssues(issues, context.maxIssues);
  outcome.listed = listed.length;
  return { outcome, issues: listed };
}
