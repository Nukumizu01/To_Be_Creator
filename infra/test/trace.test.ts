import assert from "node:assert/strict";
import test from "node:test";
import { Tracer } from "../src/trace/tracer.js";
import { TraceStore, assertTrace } from "../src/trace/store.js";
import { TraceError } from "../src/trace/types.js";
import { ComputeRepo } from "../src/trace/compute.js";
import { JobRepo } from "../src/db/repos/jobs.js";
import { SpecRepo } from "../src/db/repos/specs.js";
import { memoryDb, seedUser } from "./helpers.js";

test("trace：节点耗时 + token + 积分 + 帧数，一次任务一条并持久化", () => {
  const db = memoryDb();
  try {
    const { userId } = seedUser(db);
    const specs = new SpecRepo(db);
    const spec = specs.append({
      userId,
      projectId: "p1",
      schemaVersion: "0.3.0",
      contentHash: "sha256:ccc",
      json: "{}",
    });
    const jobs = new JobRepo(db);
    const job = jobs.enqueue({ userId, projectId: "p1", kind: "render", specId: spec.id, dedupeKey: "render:1" });

    let clock = 1_000_000;
    const tracer = new Tracer({
      jobId: job.id,
      userId,
      projectId: "p1",
      specId: spec.id,
      specVersion: spec.version,
      now: () => clock,
    });

    tracer.span("intake", () => {
      clock += 100;
    });
    tracer.span("script", () => {
      clock += 200;
    });
    tracer.addUsage({
      reason: "llm",
      node: "script",
      tokensIn: 100,
      tokensOut: 50,
      creditsMicro: -500,
      platformCostMicro: 0,
      providerCostMicroUsd: 2_000,
    });
    tracer.addUsage({
      reason: "platform",
      node: "script",
      tokensIn: 10,
      tokensOut: 5,
      creditsMicro: 0,
      platformCostMicro: 300,
      providerCostMicroUsd: 300_000,
    });
    tracer.addCompute({ kind: "render", node: "render:ch01", frames: 1_800, gpuMs: 4_000 });
    tracer.setRepairRounds(1);
    tracer.setIssues(2);

    const trace = tracer.finish("succeeded");
    assert.equal(trace.status, "succeeded");
    assert.equal(trace.specVersion, 0);
    assert.equal(trace.totals.tokensIn, 110);
    assert.equal(trace.totals.tokensOut, 55);
    assert.equal(trace.totals.creditsMicro, -500);
    assert.equal(trace.totals.platformCostMicro, 300);
    assert.equal(trace.totals.providerCostMicroUsd, 302_000, "trace 保留供应商原始微美元");
    assert.equal(trace.totals.llmCalls, 1);
    assert.equal(trace.totals.frames, 1_800);
    assert.equal(trace.totals.gpuMs, 4_000);
    assert.equal(trace.durationMs, 300);
    assert.equal(trace.repairRounds, 1);
    assert.equal(trace.issues, 2);

    const intake = trace.nodes.find((node) => node.key === "intake")!;
    assert.equal(intake.totalDurationMs, 100);
    const script = trace.nodes.find((node) => node.key === "script")!;
    assert.equal(script.totalDurationMs, 200);
    assert.equal(script.tokensIn, 110);
    assert.equal(script.providerCostMicroUsd, 302_000);
    const render = trace.nodes.find((node) => node.key === "render:ch01")!;
    assert.equal(render.frames, 1_800);

    // 落库 + 读回
    jobs.markRunning(job.id);
    const store = new TraceStore(jobs);
    store.save(trace);
    const loaded = store.load(job.id)!;
    assert.deepEqual(loaded.totals, trace.totals);
    assert.equal(TraceStore.summarise(loaded).includes("frames=1800"), true);

    const done = jobs.markSucceeded(job.id);
    assert.equal(done.status, "succeeded");
    assert.equal(jobs.loadTrace<typeof trace>(job.id)!.nodes.length, trace.nodes.length);
  } finally {
    db.close();
  }
});

test("trace：同名节点聚合（重试/循环），未闭合 span 也会收尾", () => {
  const db = memoryDb();
  try {
    const { userId } = seedUser(db);
    let clock = 0;
    const tracer = new Tracer({ jobId: "job-1", userId, now: () => clock });

    for (let i = 0; i < 3; i += 1) {
      tracer.span("llm", () => {
        clock += 50;
      });
    }
    const open = tracer.startSpan("render");
    clock += 75;
    // 故意不 endSpan：finish 必须收尾，不能漏节点
    const trace = tracer.finish("failed");
    assert.equal(trace.nodes.find((node) => node.key === "llm")!.count, 3);
    assert.equal(trace.nodes.find((node) => node.key === "llm")!.totalDurationMs, 150);
    assert.equal(trace.nodes.find((node) => node.key === "render")!.totalDurationMs, 75);
    assert.equal(open.key, "render");
    assert.equal(trace.status, "failed");
  } finally {
    db.close();
  }
});

test("trace：渲染节点必须带帧数；坏 trace 读回报错", () => {
  const { userId } = { userId: "u1" };
  const tracer = new Tracer({ jobId: "job-2", userId });
  assert.throws(() => tracer.addCompute({ kind: "render" }), TraceError);
  assert.throws(() => tracer.addCompute({ kind: "render", frames: 0 }), TraceError);

  const good = tracer.finish("succeeded");
  assert.doesNotThrow(() => assertTrace(good));

  const bad = {
    ...good,
    nodes: [
      {
        key: "x",
        label: "x",
        count: 1,
        totalDurationMs: -1,
        firstStartedAt: 0,
        lastEndedAt: 0,
        tokensIn: 0,
        tokensOut: 0,
        creditsMicro: 0,
        platformCostMicro: 0,
        providerCostMicroUsd: 0,
        calls: 0,
        frames: 0,
        gpuMs: 0,
      },
    ],
  };
  assert.throws(() => assertTrace(bad), TraceError);
  assert.throws(() => assertTrace({ ...good, version: 2 } as never), TraceError);
});

test("compute_events：TTS/渲染用量记账，渲染帧数是硬约束", () => {
  const db = memoryDb();
  try {
    const { userId } = seedUser(db);
    const jobs = new JobRepo(db);
    const job = jobs.enqueue({ userId, projectId: "p1", kind: "render" });
    const compute = new ComputeRepo(db);

    compute.record({ userId, projectId: "p1", jobId: job.id, kind: "tts", gpuMs: 12_000, durationMs: 12_500 });
    compute.record({ userId, projectId: "p1", jobId: job.id, kind: "render", frames: 900, gpuMs: 30_000, durationMs: 42_000 });
    compute.record({ userId, projectId: "p1", jobId: job.id, kind: "render", frames: 900, gpuMs: 31_000, durationMs: 40_000 });

    assert.equal(compute.listByJob(job.id).length, 3);
    const totals = compute.totalsByJob(job.id);
    assert.equal(totals.frames, 1_800);
    assert.equal(totals.gpuMs, 73_000);
    assert.equal(totals.events, 3);

    assert.throws(
      () => compute.record({ userId, projectId: "p1", jobId: job.id, kind: "render", frames: 0 }),
      /frames > 0/,
    );
    assert.throws(
      () => compute.record({ userId, projectId: "p1", jobId: job.id, kind: "tts", frames: 1.5 }),
      /非负整数/,
    );

    // 绕过仓储直接写也必须被 CHECK 拦下
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO compute_events (id, user_id, project_id, job_id, kind, gpu_ms, frames, duration_ms, created_at)
             VALUES ('e1', ?, 'p1', ?, 'render', 0, 0, 0, 0)`,
          )
          .run(userId, job.id),
      /CHECK constraint failed/,
    );
  } finally {
    db.close();
  }
});
