import assert from "node:assert/strict";
import test from "node:test";
import { SpecRepo } from "../src/db/repos/specs.js";
import { JobRepo, JobStateError } from "../src/db/repos/jobs.js";
import { UserRepo } from "../src/db/repos/users.js";
import { memoryDb, seedUser } from "./helpers.js";

test("specs：不可变 revision，版本自增，章节同事务落库", () => {
  const db = memoryDb();
  try {
    const { userId } = seedUser(db);
    const specs = new SpecRepo(db);

    const first = specs.append({
      userId,
      projectId: "p1",
      schemaVersion: "0.3.0",
      contentHash: "sha256:aaa",
      json: '{"v":1}',
      chapters: [
        { title: "第一章", durationSamples: 32_000, startFrame: 0, durationFrames: 30 },
        { title: "第二章", durationSamples: 64_000, startFrame: 30, durationFrames: 60 },
      ],
    });
    assert.equal(first.version, 0);

    const second = specs.append({
      userId,
      projectId: "p1",
      schemaVersion: "0.3.0",
      contentHash: "sha256:bbb",
      json: '{"v":2}',
    });
    assert.equal(second.version, 1);
    assert.equal(specs.latest("p1")!.id, second.id);
    assert.equal(specs.listRevisions("p1").length, 2);

    const chapters = specs.listChapters(first.id);
    assert.deepEqual(chapters.map((chapter) => chapter.idx), [0, 1]);
    assert.equal(chapters[1]!.duration_samples, 64_000);

    // spec 不可变：没有 update 入口；删 spec 时章节级联删除
    db.prepare("DELETE FROM specs WHERE id = ?").run(first.id);
    assert.equal(specs.listChapters(first.id).length, 0);
    assert.equal(specs.getById(second.id)!.version, 1);
  } finally {
    db.close();
  }
});

test("jobs：dedupeKey 幂等入队 + 状态机", () => {
  const db = memoryDb();
  try {
    const { userId } = seedUser(db);
    const jobs = new JobRepo(db);

    const a = jobs.enqueue({ userId, projectId: "p1", kind: "render", dedupeKey: "render:p1:spec-1" });
    const b = jobs.enqueue({ userId, projectId: "p1", kind: "render", dedupeKey: "render:p1:spec-1" });
    assert.equal(a.id, b.id);
    assert.equal(jobs.list({ userId }).length, 1);

    const running = jobs.markRunning(a.id);
    assert.equal(running.status, "running");
    assert.equal(running.attempt, 1);

    const succeeded = jobs.markSucceeded(a.id, { trace: { hello: "world" } });
    assert.equal(succeeded.status, "succeeded");
    assert.ok(succeeded.finished_at);

    assert.deepEqual(jobs.loadTrace(a.id), { hello: "world" });

    // 已成功不能再 fail
    assert.throws(() => jobs.markFailed(a.id, { code: "X" }), JobStateError);

    const canceled = jobs.enqueue({ userId, projectId: "p2", kind: "export", dedupeKey: "export:p2" });
    jobs.markCanceled(canceled.id);
    assert.throws(() => jobs.markSucceeded(canceled.id), JobStateError);

    assert.throws(() => jobs.saveTrace("missing-job", {}), JobStateError);
  } finally {
    db.close();
  }
});

test("users：邮箱/手机号唯一，账户与用户同事务创建", () => {
  const db = memoryDb();
  try {
    const users = new UserRepo(db);
    const user = users.create({ email: "x@y.co", phone: "+8613800138000" });
    const account = db.prepare("SELECT * FROM credits WHERE user_id = ?").get(user.id);
    assert.ok(account, "建档必须同时有积分账户");

    assert.throws(() => users.create({ email: "x@y.co" }), /已注册/);
    assert.throws(() => users.create({ phone: "+8613800138000" }), /已注册/);
    assert.equal(users.findByEmail("x@y.co")!.id, user.id);
    assert.equal(users.findByPhone("+8613800138000")!.id, user.id);
  } finally {
    db.close();
  }
});
