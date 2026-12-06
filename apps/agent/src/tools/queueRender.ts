/**
 * 真实 render tool：只写 job 表，不跑 Remotion。
 *
 * worker 从同一张 SQLite job 表 claim；dedupeKey = specId:revision:scale，
 * interrupt 重放不会重复入队/渲染。
 */

import { openJobStore, type JobStore } from "@video/worker/jobs";
import type { RenderEnqueueRequest, RenderEnqueueResult, RenderTool } from "./render.js";

export interface QueueRenderOptions {
  dbFile?: string;
  store?: JobStore;
  timeoutMs?: number;
}

export class QueueRenderTool implements RenderTool {
  private readonly store: JobStore;
  private readonly timeoutMs: number | undefined;

  constructor(options: QueueRenderOptions = {}) {
    this.store = options.store ?? openJobStore(options.dbFile ?? process.env["WORKER_DB"]);
    this.timeoutMs = options.timeoutMs;
  }

  async enqueue(request: RenderEnqueueRequest): Promise<RenderEnqueueResult> {
    if (!request.threadId) throw new Error("render.enqueue 需要 threadId（worker 回调定位会话）");
    const dedupeKey = `${request.spec.id}:${request.spec.revision}:${request.scale}`;
    const job = this.store.enqueue({
      threadId: request.threadId,
      spec: request.spec,
      dedupeKey,
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
    });
    return { jobId: job.id, acceptedAt: job.created_at };
  }
}
