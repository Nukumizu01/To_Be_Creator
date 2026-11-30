import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { TtsRuntimeError, withGpuLock } from "../src/index.js";

test("GPU 锁：并发调用串行执行，结束后锁文件删除", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-lock-"));
  const lockPath = path.join(dir, "gpu.lock");
  const events: string[] = [];

  try {
    await Promise.all([
      withGpuLock({ lockPath, owner: "a", timeoutMs: 5_000, pollMs: 10 }, async () => {
        events.push("a-start");
        await new Promise((resolve) => setTimeout(resolve, 30));
        events.push("a-end");
      }),
      withGpuLock({ lockPath, owner: "b", timeoutMs: 5_000, pollMs: 10 }, async () => {
        events.push("b-start");
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push("b-end");
      }),
    ]);

    assert.deepEqual(events, ["a-start", "a-end", "b-start", "b-end"]);
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GPU 锁：活进程持锁时等锁超时，报 PIPELINE_LOCK_TIMEOUT", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-lock-"));
  const lockPath = path.join(dir, "gpu.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, owner: "other", acquiredAt: new Date().toISOString() }),
    "utf8",
  );

  try {
    await assert.rejects(
      () =>
        withGpuLock({ lockPath, owner: "me", timeoutMs: 60, pollMs: 20 }, async () => {
          throw new Error("不应该拿到锁");
        }),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.equal(error.code, "PIPELINE_LOCK_TIMEOUT");
        return true;
      },
    );
    assert.equal(existsSync(lockPath), true, "别人的锁不能被误删");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GPU 锁：进程已死的超龄锁会被清理", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-lock-"));
  const lockPath = path.join(dir, "gpu.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999_999_999, owner: "dead", acquiredAt: new Date(0).toISOString() }),
    "utf8",
  );
  const old = new Date(Date.now() - 7_200_001);
  utimesSync(lockPath, old, old);

  try {
    const value = await withGpuLock(
      { lockPath, owner: "me", timeoutMs: 500, pollMs: 20, staleMs: 1 },
      async () => 42,
    );
    assert.equal(value, 42);
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
