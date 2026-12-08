import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MemoryError, MemoryStore } from "../src/memory/index.js";

function tempStore(now?: () => number): { dir: string; store: MemoryStore } {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-memory-"));
  return { dir, store: new MemoryStore({ dir: path.join(dir, "memory"), ...(now ? { now } : {}) }) };
}

test("memory：写入 r1，更新 r2，历史完整且 createdAt 不变", () => {
  let clock = 1_000;
  const { dir, store } = tempStore(() => (clock += 1));
  try {
    const first = store.put({ key: "tone", kind: "preference", value: "轻松", source: "user" });
    assert.equal(first.revision, 1);
    assert.equal(first.createdAt, 1_001);
    assert.equal(first.updatedAt, 1_001);

    const second = store.put({
      key: "tone",
      kind: "preference",
      value: "更轻松",
      expectRevision: 1,
      source: "user",
    });
    assert.equal(second.revision, 2);
    assert.equal(second.createdAt, first.createdAt);
    assert.equal(second.updatedAt, 1_002);
    assert.equal(store.get("tone")?.value, "更轻松");
    assert.deepEqual(
      store.history("tone").map((entry) => entry.revision),
      [1, 2],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory：expectRevision 冲突与 null 断言", () => {
  const { dir, store } = tempStore();
  try {
    store.put({ key: "style", kind: "style", value: "noir-cinema" });
    assert.throws(
      () => store.put({ key: "style", kind: "style", value: "parchment", expectRevision: 9 }),
      (error: unknown) =>
        error instanceof MemoryError &&
        error.code === "MEMORY_REVISION_CONFLICT" &&
        error.status === 409,
    );
    assert.throws(
      () => store.put({ key: "style", kind: "style", value: "x", expectRevision: null }),
      (error: unknown) => error instanceof MemoryError && error.code === "MEMORY_REVISION_CONFLICT",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory：项目作用域隔离，global 可回查", () => {
  const { dir, store } = tempStore();
  try {
    store.put({ key: "tone", kind: "preference", value: "专业", projectId: "p_a" });
    store.put({ key: "tone", kind: "preference", value: "活泼", projectId: "p_b" });
    store.put({ key: "brand", kind: "decision", value: "夜间金", projectId: "p_a" });

    assert.equal(store.get("tone", { projectId: "p_a" })?.value, "专业");
    assert.equal(store.get("tone", { projectId: "p_b" })?.value, "活泼");
    assert.equal(store.get("tone"), undefined, "未指定项目不能读到项目级记忆");

    assert.equal(store.list({ projectId: "p_a" }).length, 2);
    assert.equal(store.list({ projectId: "p_b" }).length, 1);
    assert.equal(store.list().length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory：按 kind / tags / query / limit 查询", () => {
  const { dir, store } = tempStore(() => 10);
  try {
    store.put({ key: "tone", kind: "preference", value: "轻松", tags: ["voice", "voice", "UX"] });
    store.put({ key: "hook", kind: "lesson", value: "前三秒给结论", tags: ["script"] });
    store.put({ key: "style", kind: "style", value: "parchment", tags: ["visual"] });

    assert.equal(store.list({ kind: "preference" }).length, 1);
    assert.equal(store.list({ tags: ["voice"] }).length, 1);
    assert.equal(store.list({ tags: ["voice", "ux"] }).length, 1);
    assert.equal(store.list({ query: "结论" }).length, 1);
    assert.equal(store.list({ limit: 2 }).length, 2);
    assert.deepEqual(store.get("tone")?.tags, ["voice", "UX"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory：listForProject 合并项目与 global，排除其他项目", () => {
  const { dir, store } = tempStore();
  try {
    store.put({ key: "tone", kind: "preference", value: "专业", projectId: "p_a" });
    store.put({ key: "platform", kind: "fact", value: "9:16" });
    store.put({ key: "tone", kind: "preference", value: "活泼", projectId: "p_b" });
    const keys = store.listForProject("p_a").map((entry) => entry.key).sort();
    assert.deepEqual(keys, ["platform", "tone"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory：重载后保留历史与最新值", () => {
  const { dir } = tempStore();
  try {
    const first = new MemoryStore({ dir: path.join(dir, "memory") });
    first.put({ key: "audience", kind: "fact", value: "新手" });
    first.put({ key: "audience", kind: "fact", value: "进阶", expectRevision: 1 });

    const reloaded = new MemoryStore({ dir: path.join(dir, "memory") });
    assert.equal(reloaded.get("audience")?.value, "进阶");
    assert.equal(reloaded.history("audience").length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory：非法 key / kind / value 被拒绝", () => {
  const { dir, store } = tempStore();
  try {
    assert.throws(
      () => store.put({ key: "", kind: "preference", value: "x" }),
      (error: unknown) => error instanceof MemoryError && error.code === "MEMORY_KEY_INVALID",
    );
    assert.throws(
      () => store.put({ key: "x", kind: "nope" as never, value: "x" }),
      (error: unknown) => error instanceof MemoryError && error.code === "MEMORY_KIND_INVALID",
    );
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    assert.throws(
      () => store.put({ key: "x", kind: "fact", value: circular }),
      (error: unknown) => error instanceof MemoryError && error.code === "MEMORY_VALUE_INVALID",
    );
    assert.throws(
      () => store.put({ key: "x", kind: "fact", value: undefined }),
      (error: unknown) => error instanceof MemoryError && error.code === "MEMORY_VALUE_INVALID",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
