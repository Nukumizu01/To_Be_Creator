import type { VideoSpec } from "@video/spec";

import type { Issue } from "../types";
import type { StillGateResult } from "./types";

/**
 * critic.stills → fixer → 再验 的闭环（不关心 still 怎么渲染）。
 *
 * 调用方注入两件事：
 * - evaluate(spec)：render.storyboard + verifyStills，返回 still gate；
 * - fix(spec, errors, round)：只改 Issue 指向的最小单元，返回新 Spec 或 null。
 *
 * 规则：
 * - 第 0 轮先评估；失败后最多再修 maxFixRounds 轮（默认 2）；
 * - fix 返回 null 表示无法确定性修复，立即停，不再浪费渲染；
 * - 每轮都重新评估，不复用上一轮结论。
 */
export interface StillLoopStep {
  round: number;
  errors: number;
  pass: boolean;
  applied: boolean;
}

export interface StillLoopOptions {
  /** 失败后最多修几轮，默认 2。 */
  maxFixRounds?: number;
  evaluate: (spec: VideoSpec) => StillGateResult | Promise<StillGateResult>;
  fix: (
    spec: VideoSpec,
    errors: readonly Issue[],
    round: number,
  ) => VideoSpec | null | Promise<VideoSpec | null>;
}

export interface StillLoopResult {
  spec: VideoSpec;
  gate: StillGateResult;
  passed: boolean;
  /** evaluate 调用的次数（含第 0 轮）。 */
  evaluations: number;
  /** 实际应用修复的轮数。 */
  fixRounds: number;
  steps: StillLoopStep[];
}

export async function runStillGateLoop(
  spec: VideoSpec,
  options: StillLoopOptions,
): Promise<StillLoopResult> {
  const maxFixRounds = Math.max(0, options.maxFixRounds ?? 2);
  let current = spec;
  let gate = await options.evaluate(current);
  const steps: StillLoopStep[] = [
    { round: 0, errors: gate.errors.length, pass: gate.pass, applied: false },
  ];
  let evaluations = 1;
  let fixRounds = 0;

  for (let round = 1; !gate.pass && round <= maxFixRounds; round += 1) {
    const next = await options.fix(current, gate.errors, round);
    if (!next) {
      steps.push({ round, errors: gate.errors.length, pass: gate.pass, applied: false });
      break;
    }
    current = next;
    fixRounds += 1;
    gate = await options.evaluate(current);
    evaluations += 1;
    steps.push({ round, errors: gate.errors.length, pass: gate.pass, applied: true });
  }

  return {
    spec: current,
    gate,
    passed: gate.pass,
    evaluations,
    fixRounds,
    steps,
  };
}
