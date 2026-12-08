import assert from "node:assert/strict";
import { test } from "node:test";
import { runBatch, type BatchProgress } from "../src/lib/batch.js";

test("batch：顺序执行，进度 queued → running → completed", async () => {
  const order: string[] = [];
  const progress: BatchProgress[] = [];
  let clock = 0;
  const result = await runBatch(
    [{ input: "a" }, { id: "second", input: "b" }],
    async (item, ctx) => {
      order.push(item.input);
      ctx.reportStage("discuss");
      return { threadId: `th_${item.input}` };
    },
    { batchId: "b_test", now: () => (clock += 1), onProgress: (event) => progress.push(event) },
  );

  assert.deepEqual(order, ["a", "b"]);
  assert.equal(result.completed, 2);
  assert.equal(result.failed, 0);
  assert.deepEqual(
    progress.map((event) => `${event.itemId}:${event.status}${event.stage ? `:${event.stage}` : ""}`),
    [
      "item_01:queued",
      "second:queued",
      "item_01:running",
      "item_01:running:discuss",
      "item_01:completed",
      "second:running",
      "second:running:discuss",
      "second:completed",
    ],
  );
  assert.deepEqual(result.items[0]!.stages, ["discuss"]);
  assert.equal(result.items[1]!.itemId, "second");
  assert.equal(result.items[1]!.threadId, "th_b");
  assert.ok(result.items.every((item) => item.durationMs > 0));
});

test("batch：单项失败不阻断后续，错误进历史", async () => {
  const result = await runBatch(
    [{ input: "a" }, { input: "boom" }, { input: "c" }],
    async (item) => {
      if (item.input === "boom") throw new Error("模型超时");
      return { threadId: `th_${item.input}` };
    },
    { batchId: "b_fail" },
  );

  assert.equal(result.completed, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.items[1]!.status, "failed");
  assert.match(result.items[1]!.error ?? "", /模型超时/u);
  assert.equal(result.items[2]!.status, "completed");
});

test("batch：interrupted 单独计数，不当作失败", async () => {
  const result = await runBatch(
    [{ input: "a" }],
    async () => ({ threadId: "th_a", status: "interrupted", interrupt: { kind: "await_render" } }),
    { batchId: "b_int" },
  );
  assert.equal(result.interrupted, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(result.items[0]!.interrupt, { kind: "await_render" });
});

test("batch：空批返回零结果", async () => {
  const result = await runBatch([], async () => ({}), { batchId: "b_empty" });
  assert.equal(result.total, 0);
  assert.equal(result.completed, 0);
  assert.deepEqual(result.items, []);
});
