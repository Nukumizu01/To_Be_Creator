/**
 * 渲染接口（design §9）。
 *
 * 只入队，不等结果；等结果通过 `await_render` interrupt + worker callback 回来。
 * 前半段只定义契约 + fake，不启动 Remotion。
 */

import { createHash } from "node:crypto";
import type { VideoSpec } from "@video/spec";

export interface RenderEnqueueRequest {
  spec: VideoSpec;
  /** 预览用 0.5，正式 1。 */
  scale: number;
  /** worker 回调时定位会话。fake 可忽略。 */
  threadId?: string;
}

export interface RenderEnqueueResult {
  jobId: string;
  acceptedAt: number;
  /** 多章 Spec 的章节元数据（与 worker splitChapterSpecs 对齐）。 */
  chapterCount?: number;
  chapters?: Array<{ chapterId: string; index: number; dedupeKey: string }>;
}

export interface RenderTool {
  enqueue(request: RenderEnqueueRequest): Promise<RenderEnqueueResult>;
}

export class FakeRenderTool implements RenderTool {
  calls = 0;

  async enqueue(request: RenderEnqueueRequest): Promise<RenderEnqueueResult> {
    this.calls += 1;
    const hash = createHash("sha256")
      .update(
        JSON.stringify({
          specId: request.spec.id,
          revision: request.spec.revision,
          scale: request.scale,
        }),
      )
      .digest("hex")
      .slice(0, 16);
    return { jobId: `job_mock_${hash}`, acceptedAt: Date.now() };
  }
}
