/**
 * 批任务运行器（Phase 1-5）。
 *
 * 与具体 API / 模型解耦：调用方注入 `execute(item)`。
 * 规则：
 * - 顺序执行（M1 单 worker；不并发抢 GPU / TTS）；
 * - 每项都有 queued → running → completed / interrupted / failed 进度事件；
 * - 单项失败不阻断后续，失败原因进 history；
 * - 返回完整历史（时间、耗时、threadId、interrupt、error）。
 */

export interface BatchItem {
  /** 可选稳定 id；缺省 item_01 / item_02… */
  id?: string;
  input: string;
}

export type BatchItemStatus = "queued" | "running" | "completed" | "interrupted" | "failed";

export interface BatchProgress {
  batchId: string;
  index: number;
  total: number;
  itemId: string;
  status: BatchItemStatus;
  at: number;
  /** running 时的阶段名（discuss / brief / outline / await_render …）。 */
  stage?: string;
  threadId?: string;
  message?: string;
}

export interface BatchExecuteResult {
  threadId?: string;
  /** 缺省 completed；await_render 等需要后续处理的用 interrupted。 */
  status?: "completed" | "interrupted" | "failed";
  interrupt?: unknown;
}

export interface BatchItemResult {
  index: number;
  itemId: string;
  input: string;
  status: "completed" | "interrupted" | "failed";
  /** 执行过程中上报的阶段顺序。 */
  stages: string[];
  threadId?: string;
  interrupt?: unknown;
  error?: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
}

export interface BatchOptions {
  batchId?: string;
  now?: () => number;
  onProgress?: (event: BatchProgress) => void;
}

export interface BatchRunResult {
  batchId: string;
  total: number;
  completed: number;
  interrupted: number;
  failed: number;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  items: BatchItemResult[];
}

export interface BatchExecuteContext {
  index: number;
  total: number;
  itemId: string;
  batchId: string;
  /** 上报当前阶段（discuss / brief / outline / await_render…）；会写进 progress 与 history。 */
  reportStage: (stage: string) => void;
}

export async function runBatch(
  items: readonly BatchItem[],
  execute: (item: BatchItem, ctx: BatchExecuteContext) => Promise<BatchExecuteResult>,
  options: BatchOptions = {},
): Promise<BatchRunResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const batchId = options.batchId ?? `b_${startedAt}_${Math.random().toString(36).slice(2, 8)}`;
  const total = items.length;
  const itemIds = items.map(
    (item, index) => item.id ?? `item_${String(index + 1).padStart(2, "0")}`,
  );
  const emit = (
    event: Omit<BatchProgress, "batchId" | "total" | "at">,
  ): void => {
    options.onProgress?.({ batchId, total, at: now(), ...event });
  };

  items.forEach((_item, index) => {
    emit({ index, itemId: itemIds[index]!, status: "queued" });
  });

  const results: BatchItemResult[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const itemId = itemIds[index]!;
    const itemStart = now();
    const stages: string[] = [];
    emit({ index, itemId, status: "running" });
    const reportStage = (stage: string): void => {
      stages.push(stage);
      emit({ index, itemId, status: "running", stage });
    };
    try {
      const output = await execute(item, { index, total, itemId, batchId, reportStage });
      const status = output.status ?? "completed";
      const finishedAt = now();
      results.push({
        index,
        itemId,
        input: item.input,
        status,
        stages,
        ...(output.threadId === undefined ? {} : { threadId: output.threadId }),
        ...(output.interrupt === undefined ? {} : { interrupt: output.interrupt }),
        startedAt: itemStart,
        finishedAt,
        durationMs: finishedAt - itemStart,
      });
      emit({
        index,
        itemId,
        status,
        ...(output.threadId === undefined ? {} : { threadId: output.threadId }),
      });
    } catch (error) {
      const finishedAt = now();
      const message = error instanceof Error ? error.message : String(error);
      results.push({
        index,
        itemId,
        input: item.input,
        status: "failed",
        stages,
        error: message,
        startedAt: itemStart,
        finishedAt,
        durationMs: finishedAt - itemStart,
      });
      emit({ index, itemId, status: "failed", message });
    }
  }

  const finishedAt = now();
  return {
    batchId,
    total,
    completed: results.filter((item) => item.status === "completed").length,
    interrupted: results.filter((item) => item.status === "interrupted").length,
    failed: results.filter((item) => item.status === "failed").length,
    startedAt,
    finishedAt,
    durationMs: finishedAt - startedAt,
    items: results,
  };
}
