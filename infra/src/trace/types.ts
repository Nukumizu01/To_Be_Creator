/**
 * 任务 trace：一次任务一条，落在 jobs.trace_json。
 *
 * 必须能回答的问题（design §L6 DoD）：
 *   - 这一条用了哪个 spec 版本？
 *   - 每个节点花了多久？
 *   - token / 积分 / 平台成本多少？
 *   - 渲染了多少帧、修了几轮、有几个 issue？
 * 单位：时间 = epoch 毫秒 / 时长毫秒；积分 = 整数微积分；帧 = 整数。
 */

export type TraceStatus = "running" | "succeeded" | "failed" | "canceled";

export interface TraceNodeUsage {
  tokensIn: number;
  tokensOut: number;
  creditsMicro: number;
  platformCostMicro: number;
  /** 供应商成本（整数微美元，1 USD = 1_000_000）；trace 保留原始值，不按汇率折算 */
  providerCostMicroUsd: number;
  calls: number;
}

export interface TraceNode {
  key: string;
  label: string;
  /** 同名节点被调用几次（循环/重试） */
  count: number;
  totalDurationMs: number;
  firstStartedAt: number;
  lastEndedAt: number;
  tokensIn: number;
  tokensOut: number;
  creditsMicro: number;
  platformCostMicro: number;
  providerCostMicroUsd: number;
  calls: number;
  frames: number;
  gpuMs: number;
}

export interface TraceTotals {
  nodes: number;
  spans: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  creditsMicro: number;
  platformCostMicro: number;
  providerCostMicroUsd: number;
  llmCalls: number;
  frames: number;
  gpuMs: number;
}

export interface TaskTrace {
  version: 1;
  jobId: string;
  taskId: string;
  userId: string;
  projectId: string | null;
  specId: string | null;
  specVersion: number | null;
  status: TraceStatus;
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
  nodes: TraceNode[];
  totals: TraceTotals;
  repairRounds: number;
  issues: number;
  error: { code: string; message: string } | null;
  meta: Record<string, unknown>;
}

export interface UsageLike {
  reason: "llm" | "platform" | "refund" | "grant";
  node: string;
  tokensIn: number;
  tokensOut: number;
  /** llm 为负，refund/grant 为正，platform 为 0（与 usage_events 一致） */
  creditsMicro: number;
  platformCostMicro: number;
  /** 供应商原始成本（整数微美元）；不参与汇率折算 */
  providerCostMicroUsd?: number;
}

export class TraceError extends Error {
  override readonly name = "TraceError";
  readonly code = "BAD_TRACE";
}
