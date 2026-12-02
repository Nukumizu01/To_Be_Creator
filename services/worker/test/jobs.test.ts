import assert from "node:assert/strict";
import test from "node:test";
import { JobStore } from "../src/jobs.ts";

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
