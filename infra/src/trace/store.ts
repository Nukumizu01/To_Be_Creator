/**
 * trace 持久化：jobs 行是唯一位点（一条任务一条 trace）。
 * 读取时做最小形状校验，坏数据明确报错而不是静默返回半个对象。
 */
import { JobRepo } from "../db/repos/jobs.js";
import type { TaskTrace } from "./types.js";
import { TraceError } from "./types.js";

export class TraceStore {
  readonly #jobs: JobRepo;

  constructor(jobs: JobRepo) {
    this.#jobs = jobs;
  }

  save(trace: TaskTrace): void {
    assertTrace(trace);
    this.#jobs.saveTrace(trace.jobId, trace);
  }

  load(jobId: string): TaskTrace | null {
    const trace = this.#jobs.loadTrace<TaskTrace>(jobId);
    if (trace === null) return null;
    assertTrace(trace);
    return trace;
  }

  /** 单行摘要，日志/CLI 用。 */
  static summarise(trace: TaskTrace): string {
    const totals = trace.totals;
    return [
      `job=${trace.jobId}`,
      `status=${trace.status}`,
      `duration=${totals.durationMs}ms`,
      `nodes=${totals.nodes}`,
      `tokens=${totals.tokensIn}+${totals.tokensOut}`,
      `credits=${totals.creditsMicro}micro`,
      `provider=$${(totals.providerCostMicroUsd / 1_000_000).toFixed(6)}`,
      `frames=${totals.frames}`,
      `issues=${trace.issues}`,
    ].join(" ");
  }
}

export function assertTrace(trace: TaskTrace): void {
  if (!trace || typeof trace !== "object") throw new TraceError("trace 不是对象");
  if (trace.version !== 1) throw new TraceError(`不支持的 trace 版本: ${String(trace.version)}`);
  if (!trace.jobId) throw new TraceError("trace 缺少 jobId");
  if (!Array.isArray(trace.nodes)) throw new TraceError("trace.nodes 必须是数组");
  if (!trace.totals || !Number.isInteger(trace.totals.frames)) {
    throw new TraceError("trace.totals 损坏");
  }
  if (
    !Number.isInteger(trace.totals.providerCostMicroUsd) ||
    trace.totals.providerCostMicroUsd < 0
  ) {
    throw new TraceError(`trace provider 成本非法: ${String(trace.totals.providerCostMicroUsd)}`);
  }
  for (const node of trace.nodes) {
    if (!Number.isInteger(node.totalDurationMs) || node.totalDurationMs < 0) {
      throw new TraceError(`trace 节点耗时非法: ${node.key}=${node.totalDurationMs}`);
    }
    if (!Number.isInteger(node.frames) || node.frames < 0) {
      throw new TraceError(`trace 节点帧数非法: ${node.key}=${node.frames}`);
    }
  }
}
