/**
 * 规则 1：镜头 0.8–8s（口播可 12s）。
 *
 * 口播判定用「底部字幕出现比例 ≥50%」——这批样本没有逐句稿，
 * 字幕带是唯一可靠的「口播型」证据；其余类型按 8s 卡。
 */

import { atLabel, capIssues, ms, type RawIssue, type RuleContext, type RuleResult } from "./common";
import type { CheckOutcome } from "../types";

const MIN_SHOT_MS = 800;
const MAX_SHOT_MS = 8000;
const MAX_TALK_SHOT_MS = 12_000;

export function shotDuration(context: RuleContext): RuleResult {
  const talk = context.captionRatio >= 0.5;
  const maxMs = talk ? MAX_TALK_SHOT_MS : MAX_SHOT_MS;
  const issues: RawIssue[] = [];

  for (const shot of context.shots) {
    if (shot.durationMs < MIN_SHOT_MS) {
      issues.push({
        chapterId: shot.chapterId,
        shotId: shot.id,
        timeMs: shot.startMs,
        endMs: shot.endMs,
        severity: "warn",
        rule: "shot-duration",
        detail: `镜头 ${ms(shot.durationMs)} @ ${atLabel(shot.startMs)}（下限 ${ms(MIN_SHOT_MS)}）`,
        suggestion: `把 ${shot.id} 与相邻镜头合并或补足到 0.8s 以上；若是有意的快切，至少保证前后镜头信息不重复。`,
        confidence: 0.9,
      });
    } else if (shot.durationMs > maxMs) {
      const ratio = shot.durationMs / maxMs;
      issues.push({
        chapterId: shot.chapterId,
        shotId: shot.id,
        timeMs: shot.startMs,
        endMs: shot.endMs,
        severity: ratio > 2 ? "error" : "warn",
        rule: "shot-duration",
        detail: `镜头 ${ms(shot.durationMs)} @ ${atLabel(shot.startMs)}（上限 ${ms(maxMs)}${talk ? "，口播豁免" : ""}）`,
        suggestion: `在 ${shot.id} 内插一个换镜（新景别/新机位），或在 ${atLabel(shot.startMs + maxMs)} 处切开。`,
        confidence: 0.85,
      });
    }
  }

  const durations = context.shots.map((shot) => shot.durationMs);
  const asl = durations.length > 0 ? durations.reduce((sum, value) => sum + value, 0) / durations.length : 0;
  const shortest = durations.length > 0 ? Math.min(...durations) : 0;
  const longest = durations.length > 0 ? Math.max(...durations) : 0;
  const over = issues.filter((issue) => issue.severity === "error").length;

  const outcome: CheckOutcome = {
    rule: "shot-duration",
    label: "镜头时长 0.8–8s（口播可 12s）",
    pass: issues.length === 0,
    detected: issues.length,
    listed: 0,
    detail:
      issues.length === 0
        ? `${context.shots.length} 个镜头全部在区间内（ASL ${ms(asl)}）`
        : `${issues.length} 个镜头越界（最短 ${ms(shortest)} / 最长 ${ms(longest)} / ASL ${ms(asl)}）${over > 0 ? `，其中 ${over} 个超上限 2 倍` : ""}`,
    measured: {
      shots: context.shots.length,
      aslMs: Math.round(asl),
      shortestMs: Math.round(shortest),
      longestMs: Math.round(longest),
      maxAllowedMs: maxMs,
      talkMode: talk ? "true" : "false",
    },
  };

  const listed = capIssues(issues, context.maxIssues);
  outcome.listed = listed.length;
  return { outcome, issues: listed };
}
