/**
 * 硬预算与前端半段的门槛（design §8.4 / §11）。
 *
 * 铁律：预算只能在这里和 routes.ts 里判断，节点里不许写 `if (turns > N)`。
 */

import { MAX_SEGMENT_CHARS } from "@video/spec";

/** 与 design §8.4 对齐（10 分钟口径）。前半段只会消耗 turns / llmCalls。 */
export const LIMITS = {
  maxChapters: 10,
  maxSegments: 400,
  maxShots: 240,
  maxRenders: 240,
  maxFixes: 3,
  maxSpecAttempts: 2,
  maxTurns: 40,
  maxTtsCalls: 1200,
  maxLlmCalls: 160,
} as const;

/** 前半段专用常量。全部是代码门槛，不许写进 prompt。 */
export const AGENT_LIMITS = {
  /** intake 一次最多问几个问题（design §3.1）。 */
  maxIntakeQuestions: 3,
  /** 大纲章节数（design §3.2）。 */
  minOutlineSections: 3,
  maxOutlineSections: 6,
  /** 结构化输出解析失败后的重试次数（不含第一次）。 */
  maxSchemaRetries: 2,
  /** 稿件生成的总尝试次数（含第一次）。规则不过时带反馈重写。 */
  maxScriptAttempts: 3,
  /** 稿件语速区间：汉字数 / 目标秒数（design §11）。 */
  scriptCharsPerSecMin: 3.9,
  scriptCharsPerSecMax: 6.0,
  /** 单句/单段汉字上限，直接复用 spec 的硬上限，避免两套数字漂移。 */
  maxClauseHanChars: MAX_SEGMENT_CHARS,
  /** 成片时长硬边界（design §11）。 */
  minDurationSec: 15,
  maxDurationSec: 600,
  /** 大纲时长缩放容差（design §3.2）。 */
  outlineDurationTolerance: 0.03,
} as const;

export interface BudgetState {
  renders: number;
  fixes: number;
  turns: number;
  ttsCalls: number;
  llmCalls: number;
}

export function initialBudget(): BudgetState {
  return { renders: 0, fixes: 0, turns: 0, ttsCalls: 0, llmCalls: 0 };
}

/** 一次节点执行内的 LLM 调用计数器；节点返回时把 used 写回 state.budget.llmCalls。 */
export interface LlmCallBudget {
  max: number;
  used: number;
}

export function makeLlmCallBudget(budget: BudgetState): LlmCallBudget {
  return { max: LIMITS.maxLlmCalls, used: budget.llmCalls };
}

export class BudgetExceededError extends Error {
  readonly kind: "turns" | "llmCalls" | "ttsCalls";

  constructor(kind: "turns" | "llmCalls" | "ttsCalls", message: string) {
    super(message);
    this.name = "BudgetExceededError";
    this.kind = kind;
  }
}

export function assertLlmCallAllowed(budget: LlmCallBudget): void {
  if (budget.used >= budget.max) {
    throw new BudgetExceededError("llmCalls", `LLM 调用预算已用完（${budget.used}/${budget.max}）`);
  }
}

export function assertTurnAllowed(turns: number): void {
  if (turns > LIMITS.maxTurns) {
    throw new BudgetExceededError("turns", `对话轮次预算已用完（${turns}/${LIMITS.maxTurns}）`);
  }
}

/** TTS 预算是段级的（design §8.4 maxTtsCalls）。 */
export function assertTtsCallsAllowed(current: number, additional: number): void {
  if (current + additional > LIMITS.maxTtsCalls) {
    throw new BudgetExceededError(
      "ttsCalls",
      `TTS 调用预算不足：已用 ${current}，本次 ${additional}，上限 ${LIMITS.maxTtsCalls}`,
    );
  }
}
