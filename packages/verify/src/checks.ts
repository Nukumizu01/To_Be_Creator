/**
 * 8 条机检的唯一入口。顺序固定 = design-v1.0 §10.1 的顺序，
 * 报告里按这个顺序展示，便于和文档对照。
 */

import type { RuleContext, RawIssue } from "./rules/common";
import type { CheckOutcome } from "./types";
import { shotDuration } from "./rules/shotDuration";
import { infoIncrement } from "./rules/infoIncrement";
import { captionOverflow } from "./rules/captionOverflow";
import { blackFrameSilence } from "./rules/blackFrameSilence";
import { loudness } from "./rules/loudness";
import { hookFirstFrame } from "./rules/hook";
import { endingFreeze } from "./rules/ending";
import { palette } from "./rules/palette";

export const RULE_RUNNERS = [
  shotDuration,
  infoIncrement,
  captionOverflow,
  blackFrameSilence,
  loudness,
  hookFirstFrame,
  endingFreeze,
  palette,
] as const;

export interface CheckRun {
  checks: CheckOutcome[];
  issues: RawIssue[];
}

export function runChecks(context: RuleContext): CheckRun {
  const checks: CheckOutcome[] = [];
  const issues: RawIssue[] = [];

  for (const runner of RULE_RUNNERS) {
    const result = runner(context);
    checks.push(result.outcome);
    issues.push(...result.issues);
  }

  issues.sort((a, b) => a.timeMs - b.timeMs);
  return { checks, issues };
}
