/**
 * 真实 render tool：只写 job 表，不跑 Remotion。
 * worker 从同一张 SQLite job 表 claim；dedupeKey = specId:revision:scale。
 * interrupt 重放不会重复入队/渲染；多章 Spec 入队前做章节预算/元数据校验。
 */

import { openJobStore, type JobStore } from "@video/worker/jobs";
import type { DirectorLimits } from "../director/types.js";
import { planChapterEnqueue } from "../render/chapter-enqueue.js";
import type { RenderEnqueueRequest, RenderEnqueueResult, RenderTool } from "./render.js";

export interface QueueRenderOptions {
  dbFile?: string;
  store?: JobStore;
  timeoutMs?: number;
  /** 章节预算；提供时逐章校验渲染帧数。 */
  limits?: DirectorLimits;
  fps?: number;
}

export class QueueRenderTool implements RenderTool {
  private readonly store: JobStore;
  private readonly timeoutMs: number | undefined;
  private readonly limits: DirectorLimits | undefined;
  private readonly fps: number | undefined;

  constructor(options: QueueRenderOptions = {}) {
    this.store = options.store ?? openJobStore(options.dbFile ?? process.env["WORKER_DB"]);
    this.timeoutMs = options.timeoutMs;
    this.limits = options.limits;
    this.fps = options.fps;
  }

  async enqueue(request: RenderEnqueueRequest): Promise<RenderEnqueueResult> {
    if (!request.threadId) throw new Error("render.enqueue 需要 threadId（worker 回调定位会话）");
    const plan = planChapterEnqueue(request.spec, {
      scale: request.scale,
      ...(this.limits ? { limits: this.limits } : {}),
      ...(this.fps !== undefined ? { fps: this.fps } : {}),
    });
    const job = this.store.enqueue({
      threadId: request.threadId,
      spec: request.spec,
      dedupeKey: plan.baseDedupeKey,
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
    });
    return {
      jobId: job.id,
      acceptedAt: job.created_at,
      chapterCount: plan.chapterCount,
      chapters: plan.chapters.map((chapter) => ({
        chapterId: chapter.chapterId,
        index: chapter.index,
        dedupeKey: chapter.dedupeKey,
      })),
    };
  }
}
