import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { JobStore, defaultJobDbFile } from "../src/jobs.ts";

test("默认 job 表路径锚定仓库根，不随 cwd 漂移", () => {
  const saved = process.env["WORKER_DB"];
  const originalCwd = process.cwd();
  delete process.env["WORKER_DB"];
  try {
    const before = defaultJobDbFile();
    assert.ok(isAbsolute(before), "默认路径必须是绝对路径");
    assert.equal(
      before,
      resolve(originalCwd, "..", "..", ".data/worker/jobs.db"),
      "默认落在仓库根 .data/worker/jobs.db",
    );

    process.chdir(tmpdir());
    assert.equal(defaultJobDbFile(), before, "换 cwd 不能换 job 表");
  } finally {
    process.chdir(originalCwd);
    if (saved === undefined) delete process.env["WORKER_DB"];
    else process.env["WORKER_DB"] = saved;
  }
});

test("enqueue 按 dedupeKey 去重", () => {
  const store = new JobStore(":memory:");
  const spec = { id: "sp_test" };
  const first = store.enqueue({ threadId: "t1", spec, dedupeKey: "sp_test:1:1", now: 1000 });
  const second = store.enqueue({ threadId: "t1", spec, dedupeKey: "sp_test:1:1", now: 2000 });
  assert.equal(first.id, second.id);
  assert.equal(store.list().length, 1);
  store.close();
});

test("claim 只取一条；失败按 2s/4s 退避，3 次后 failed", () => {
  const store = new JobStore(":memory:");
  const job = store.enqueue({ threadId: "t1", spec: {}, dedupeKey: "d1", maxAttempts: 3, now: 0 });
  const claimed = store.claimNext(0);
  assert.equal(claimed?.id, job.id);
  assert.equal(claimed?.attempt, 1);
  assert.equal(store.claimNext(0), null);

  let updated = store.fail(job.id, "boom", 0)!;
  assert.equal(updated.status, "queued");
  assert.equal(store.claimNext(1999), null);
  assert.equal(store.claimNext(2000)?.attempt, 2);

  updated = store.fail(job.id, "boom2", 2000)!;
  assert.equal(store.claimNext(5999), null);
  assert.equal(store.claimNext(6000)?.attempt, 3);

  updated = store.fail(job.id, "boom3", 6000)!;
  assert.equal(updated.status, "failed");
  assert.equal(updated.error, "boom3");
  store.close();
});

test("recoverInterrupted 把 rendering/encoding 放回 queued", () => {
  const store = new JobStore(":memory:");
  const job = store.enqueue({ threadId: "t1", spec: {}, dedupeKey: "d1", now: 0 });
  store.claimNext(0);
  store.setProgress(job.id, "encoding", 0.9, 10);
  assert.equal(store.recoverInterrupted(20), 1);
  assert.equal(store.get(job.id)?.status, "queued");
  store.close();
});
