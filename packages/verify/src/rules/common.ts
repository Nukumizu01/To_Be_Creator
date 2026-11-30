/**
 * 8 条机检的公共输入/输出契约。
 *
 * 每条规则只读测量结果，不碰 ffmpeg、不写文件——这样规则能被单测钉死，
 * 也保证「一个字段只有一个写入者」：测量在 metrics/decode，判定在 rules。
 */

import type { AnalysisFrame } from "../metrics";
import type { AudioWindow } from "../decode";
import type { LoudnessMeasurement, SilenceSegment } from "../audio";
import type { DominantColor } from "../palette";
import type { CutPoint, IncrementEvent, InfoGap } from "../shots";
import type { Chapter, CheckOutcome, Severity, Shot, RuleId } from "../types";

export interface RawIssue {
  chapterId: string;
  shotId: string;
  timeMs: number;
  severity: Severity;
  rule: RuleId;
  suggestion: string;
  detail: string;
  confidence: number;
  /** 内部字段：复核窗口的结束时间（不写进 Issue，进 report 前会被剥掉） */
  endMs?: number;
}

export interface RuleContext {
  durationMs: number;
  sampleFps: number;
  frames: readonly AnalysisFrame[];
  shots: readonly Shot[];
  chapters: readonly Chapter[];
  cuts: readonly CutPoint[];
  increments: readonly IncrementEvent[];
  gaps: readonly InfoGap[];
  silences: readonly SilenceSegment[];
  audioWindows: readonly AudioWindow[];
  loudness: LoudnessMeasurement | null;
  palette: readonly DominantColor[];
  /** 底部字幕带出现比例 */
  captionRatio: number;
  /** 全片锐度中位数（可截图帧的下限参照） */
  medianSharpness: number;
  /** 每条规则最多列出的 issue 数（超出只计数） */
  maxIssues: number;
}

export interface RuleResult {
  outcome: CheckOutcome;
  issues: RawIssue[];
}

export const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

export function capIssues(issues: RawIssue[], maxIssues: number): RawIssue[] {
  if (issues.length <= maxIssues) return issues;
  return [...issues]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.timeMs - b.timeMs)
    .slice(0, maxIssues)
    .sort((a, b) => a.timeMs - b.timeMs);
}

export interface Interval {
  startMs: number;
  endMs: number;
}

/** 合并相邻区间（gapMs 内视为同一段），用于把逐帧判定压成「一次问题」。 */
export function mergeIntervals(intervals: readonly Interval[], gapMs = 0): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  const merged: Interval[] = [];
  let current: Interval | null = null;
  for (const interval of sorted) {
    if (!current) {
      current = { ...interval };
      continue;
    }
    if (interval.startMs - current.endMs <= gapMs) {
      current.endMs = Math.max(current.endMs, interval.endMs);
    } else {
      merged.push(current);
      current = { ...interval };
    }
  }
  if (current) merged.push(current);
  return merged;
}

export function ms(value: number): string {
  return `${(value / 1000).toFixed(2)}s`;
}

/** 把毫秒写成人能读的「12.40s」。 */
export function atLabel(timeMs: number): string {
  return `${(timeMs / 1000).toFixed(2)}s`;
}
