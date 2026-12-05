import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ArtifactStore,
  DIRECTOR_SYSTEM_PROMPT,
  PHASE1_TOOL_NAMES,
  ScriptedPlanner,
  ToolRegistry,
  createAgentDeps,
  createDirectorRuntime,
  loadCheckpoint,
  runDirectorWithFallback,
  type DirectorLimits,
  type DirectorPorts,
  type PlannerDecision,
  type StoryboardManifest,
  type ToolError,
} from "../src/index.js";
import { FakeChatModel } from "./helpers.js";
import { SCENARIOS, scenarioHandlers } from "./fixtures/scenarios.js";
import { createFixtureAlignTool, makeTempAssetDir } from "./fixtures/spec-fixture.js";

const SCENARIO = SCENARIOS[0]!;

function makeFakePorts(): DirectorPorts {
  return {
    renderStoryboard: async ({ spec, stillsPerShot }) => {
      const manifest: StoryboardManifest = {
        specId: spec.id,
        specRevision: spec.revision,
        specHash: "sha256:fake-storyboard",
        fps: spec.size.fps,
        stillsPerShot,
        shots: spec.chapters.flatMap((chapter) =>
          chapter.shots.map((shot) => ({
            shotId: shot.id,
            fromWord: shot.fromWord,
            toWord: shot.toWord,
            startFrame: shot.startFrame,
            durationInFrames: shot.durationInFrames,
            stills: [0.2, 0.55, 0.85].slice(0, stillsPerShot).map((ratio) => ({
              frame: shot.startFrame + Math.min(shot.durationInFrames - 1, Math.floor(shot.durationInFrames * ratio)),
              path: `out/stills/${shot.id}-${ratio}.png`,
            })),
          })),
        ),
        createdAt: new Date(0).toISOString(),
      };
      return manifest;
    },
    renderVideo: async ({ spec, scale }) => ({
      specId: spec.id,
      specRevision: spec.revision,
      specHash: "sha256:fake-render",
      scale,
      status: "done",
      mp4: "out/final.mp4",
      frames: spec.chapters.reduce(
        (sum, chapter) =>
          sum + chapter.shots.reduce((chapterSum, shot) => chapterSum + shot.durationInFrames, 0),
        0,
      ),
      createdAt: new Date(0).toISOString(),
    }),
  };
}

function makeRuntime(
  steps: ConstructorParameters<typeof ScriptedPlanner>[0],
  options: {
    limits?: Partial<DirectorLimits>;
    ports?: DirectorPorts;
  } = {},
) {
  const model = new FakeChatModel(scenarioHandlers(SCENARIO));
  const deps = createAgentDeps({
    model,
    assetDir: makeTempAssetDir("director-assets-"),
    tools: { align: createFixtureAlignTool() },
  });
  const planner = new ScriptedPlanner(steps);
  const storeRoot = mkdtempSync(join(tmpdir(), "director-store-"));
  const runtime = createDirectorRuntime({
    deps,
    storeRoot,
    planner,
    projectId: "p_test",
    ...(options.ports ? { ports: options.ports } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  });
  return { runtime, planner, model, storeRoot, deps, registry: runtime.registry };
}

const PLAN = {
  expectedRevision: null,
  todos: [
    {
      id: "t01",
      title: "写 brief",
      status: "in_progress",
      acceptance: "brief artifact r1 存在",
      artifact: "brief",
    },
    {
      id: "t02",
      title: "出稿与配音",
      status: "pending",
      acceptance: "script/audio/words 存在",
      dependsOn: ["t01"],
    },
    {
      id: "t03",
      title: "分镜到成片",
      status: "pending",
      acceptance: "verify.video pass",
      dependsOn: ["t02"],
    },
  ],
};

function fullPipeline(): PlannerDecision[] {
  return [
    { tool: "skill.load", input: { name: "video-production" }, rationale: "开始视频任务" },
    { tool: "plan.update", input: PLAN, rationale: "3 步计划" },
    {
      tool: "brief.write",
      input: {
        topic: SCENARIO.brief.topic,
        durationSec: SCENARIO.brief.durationSec,
        tone: SCENARIO.brief.tone,
        audience: SCENARIO.brief.audience,
        expectedRevision: null,
      },
    },
    { tool: "outline.write", input: { expectedRevision: null } },
    { tool: "script.write", input: { expectedRevision: null } },
    { tool: "tts.synthesize", input: { expectedRevision: null } },
    { tool: "align.run", input: { expectedRevision: null } },
    { tool: "shots.plan", input: { expectedRevision: null } },
    { tool: "spec.resolve", input: { expectedRevision: null } },
    { tool: "spec.validate", input: { expectedRevision: null } },
    { tool: "render.storyboard", input: { expectedRevision: null } },
    { tool: "verify.stills", input: { expectedRevision: null } },
    { tool: "render.video", input: { expectedRevision: null } },
    { tool: "verify.video", input: { expectedRevision: null } },
    {
      tool: "finish",
      input: { verdict: "completed", summary: "静帧门与成片评审均通过", confirmedByUser: false },
    },
  ];
}

test("端到端 Director loop：skill → brief → script → tts → align → shots → spec → still → video → finish", async () => {
  const { runtime, planner } = makeRuntime(fullPipeline(), { ports: makeFakePorts() });
  const result = await runtime.run();

  assert.equal(result.status, "completed");
  assert.equal(result.stopReason, "completed");
  assert.equal(result.lastResult?.tool, "finish");
  assert.ok(result.trace.length >= 15, "每一步都有 trace");
  assert.ok(result.trace.every((event) => event.observeHash), "每步都记录 observeHash");
  assert.ok(result.budget.toolCalls >= 15);
  assert.ok(result.budget.llmCalls > 0, "outline/script/shots 消耗了 LLM 调用");
  assert.ok(existsSync(result.checkpointFile), "checkpoint 已保存");

  const artifacts = await runtime.store.list();
  const kinds = new Set(artifacts.map((artifact) => artifact.kind));
  for (const kind of [
    "brief",
    "outline",
    "script",
    "audio",
    "words",
    "shotPlan",
    "specProposal",
    "spec",
    "storyboard",
    "verifyStills",
    "render",
    "verifyVideo",
    "plan",
    "trace",
  ]) {
    assert.ok(kinds.has(kind), `缺少 artifact ${kind}`);
  }

  const stills = await runtime.store.latest("verifyStills");
  assert.equal((stills?.content as { pass?: boolean }).pass, true);
  const video = await runtime.store.latest("verifyVideo");
  assert.equal((video?.content as { pass?: boolean }).pass, true);
  assert.ok(planner.observations.length >= 15);
});

test("硬门：tts 需要 script；render.video 需要 verify.stills；finish 需要终验", async () => {
  const ttsRun = makeRuntime([
    { tool: "skill.load", input: { name: "video-production" } },
    { tool: "tts.synthesize", input: { expectedRevision: null } },
  ]);
  const ttsResult = await ttsRun.runtime.run();
  assert.equal(ttsResult.lastResult?.code, "PRECONDITION_FAILED");
  assert.match(ttsResult.lastResult?.summary ?? "", /script/);

  const alignRun = makeRuntime([
    { tool: "skill.load", input: { name: "video-production" } },
    { tool: "align.run", input: { expectedRevision: null } },
  ]);
  const alignResult = await alignRun.runtime.run();
  assert.equal(alignResult.lastResult?.code, "PRECONDITION_FAILED");
  assert.match(alignResult.lastResult?.summary ?? "", /audio/);

  const renderRun = makeRuntime(
    [
      { tool: "skill.load", input: { name: "video-production" } },
      { tool: "render.video", input: { expectedRevision: null } },
    ],
    { ports: makeFakePorts() },
  );
  // 直接种一个合法 spec，让 render.video 只卡在 still 门。
  const fixture = readSpecFixture();
  await renderRun.runtime.store.write("spec", fixture, {
    toolCallId: "seed",
    expectedRevision: null,
  });
  const renderResult = await renderRun.runtime.run();
  assert.equal(renderResult.lastResult?.code, "STILL_GATE_REQUIRED");

  const finishRun = makeRuntime([
    { tool: "skill.load", input: { name: "video-production" } },
    { tool: "finish", input: { verdict: "completed", summary: "想直接结束" } },
  ]);
  const finishResult = await finishRun.runtime.run();
  assert.equal(finishResult.lastResult?.code, "FINAL_GATE_REQUIRED");
});

test("未加载 video-production 时写工具被拒绝", async () => {
  const { runtime } = makeRuntime([
    {
      tool: "brief.write",
      input: {
        topic: "测试",
        durationSec: 60,
        tone: "清晰",
        audience: "普通观众",
        expectedRevision: null,
      },
    },
  ]);
  const result = await runtime.run();
  assert.equal(result.lastResult?.code, "PRECONDITION_FAILED");
  assert.match(result.lastResult?.summary ?? "", /video-production/);
  assert.equal(await runtime.store.exists("brief"), false);
});

test("预算不足停在下一个工具调用之前，并保存 checkpoint", async () => {
  const { runtime, storeRoot } = makeRuntime(
    [
      { tool: "skill.load", input: { name: "video-production" } },
      {
        tool: "brief.write",
        input: {
          topic: SCENARIO.brief.topic,
          durationSec: SCENARIO.brief.durationSec,
          tone: SCENARIO.brief.tone,
          audience: SCENARIO.brief.audience,
          expectedRevision: null,
        },
      },
      { tool: "outline.write", input: { expectedRevision: 1 } },
    ],
    { limits: { maxToolCalls: 2 } },
  );
  const result = await runtime.run();

  assert.equal(result.stopReason, "budget_exhausted");
  assert.equal(result.lastResult?.code, "BUDGET_EXCEEDED");
  assert.equal(result.budget.toolCalls, 2);
  assert.equal(await runtime.store.exists("outline"), false, "预算停止发生在 outline 执行前");

  const checkpoint = await loadCheckpoint(storeRoot, result.runId);
  assert.ok(checkpoint);
  assert.equal(checkpoint?.stopReason, "budget_exhausted");
  assert.ok(checkpoint?.artifactPointer.some((item) => item.kind === "brief"));
});

test("同一工具同一入参连续失败 2 次后，第 3 次不执行", async () => {
  let calls = 0;
  const registry = new ToolRegistry();
  registry.register({
    name: "test.fail",
    category: "compute",
    description: "故意失败",
    inputSchema: (await import("zod")).z.strictObject({}),
    outputSchema: (await import("zod")).z.unknown(),
    preconditions: [],
    sideEffects: { writes: [] },
    cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 0 },
    idempotency: { strategy: "content-hash", key: () => "fixed" },
    permissions: { roles: ["director"] },
    timeout: { softMs: 1_000, hardMs: 1_000 },
    execute: async () => {
      calls += 1;
      throw new Error("boom");
    },
  });

  const model = new FakeChatModel(scenarioHandlers(SCENARIO));
  const deps = createAgentDeps({
    model,
    assetDir: makeTempAssetDir("director-repeat-"),
    tools: { align: createFixtureAlignTool() },
  });
  const storeRoot = mkdtempSync(join(tmpdir(), "director-repeat-store-"));
  const planner = new ScriptedPlanner([
    { tool: "test.fail", input: {} },
    { tool: "test.fail", input: {} },
    { tool: "test.fail", input: {} },
    { tool: "test.fail", input: {} },
  ]);

  // 直接构造 loop，替换 phase1 registry（保留 snapshot 仅用于 project.get_state）。
  const { DirectorLoop } = await import("../src/director/loop.js");
  const { ArtifactStore: Store } = await import("../src/director/artifact-store.js");
  const { SkillRegistry } = await import("../src/director/skills.js");
  const loop = new DirectorLoop({
    store: new Store({ root: storeRoot, projectId: "p_repeat" }),
    registry,
    skills: new SkillRegistry(),
    deps,
    planner,
    projectId: "p_repeat",
  });
  const result = await loop.run();

  assert.equal(calls, 2, "只执行了前两次失败");
  assert.equal(result.stopReason, "unrecoverable");
  assert.ok(result.trace.some((event) => event.errorCode === "REPEATED_FAILURE"));
});

test("Artifact store：revision 不可变、expectedRevision 冲突可读", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-store-"));
  const store = new ArtifactStore({ root, projectId: "p_store" });
  const r1 = await store.write("brief", { topic: "a", durationSec: 60, tone: "t", audience: "u" }, {
    toolCallId: "tc1",
    expectedRevision: null,
  });
  assert.equal(r1.revision, 1);
  const file1 = store.revisionFile("brief", 1);
  const before = readFileSync(file1, "utf8");

  const r2 = await store.write("brief", { topic: "b", durationSec: 90, tone: "t", audience: "u" }, {
    toolCallId: "tc2",
    expectedRevision: 1,
  });
  assert.equal(r2.revision, 2);
  assert.equal(readFileSync(file1, "utf8"), before, "旧 revision 文件未被改写");
  assert.equal(r1.hash, (await store.get("brief", 1))?.ref.hash);

  await assert.rejects(
    () =>
      store.write("brief", { topic: "c", durationSec: 90, tone: "t", audience: "u" }, {
        toolCallId: "tc3",
        expectedRevision: 1,
      }),
    (error: unknown) => (error as ToolError).code === "REVISION_CONFLICT",
  );

  const sliced = await store.slice("brief", 2, undefined);
  assert.equal(sliced.revision, 2);
  assert.match(sliced.summary, /b/);
});

test("registry 契约：8 字段齐全、写路径唯一、task.run 未注册", async () => {
  const { registry, runtime } = makeRuntime([]);
  void runtime;
  const defs = registry.list();
  assert.equal(defs.length, PHASE1_TOOL_NAMES.length);
  for (const name of PHASE1_TOOL_NAMES) {
    assert.ok(registry.has(name), `缺少工具 ${name}`);
  }
  assert.equal(registry.has("task.run"), false);

  const writes = new Map<string, string>();
  for (const def of defs) {
    assert.ok(def.inputSchema, `${def.name} inputSchema`);
    assert.ok(def.outputSchema, `${def.name} outputSchema`);
    assert.ok(Array.isArray(def.preconditions), `${def.name} preconditions`);
    assert.ok(def.sideEffects, `${def.name} sideEffects`);
    assert.ok(def.cost, `${def.name} cost`);
    assert.ok(def.idempotency, `${def.name} idempotency`);
    assert.ok(def.permissions, `${def.name} permissions`);
    assert.ok(def.timeout, `${def.name} timeout`);
    for (const write of def.sideEffects.writes) {
      assert.equal(writes.get(write), undefined, `${write} 被多个工具写入`);
      writes.set(write, def.name);
    }
  }

  await assert.rejects(
    async () =>
      registry.register({
        name: "bad.tool",
        category: "read",
        description: "缺少 timeout",
        inputSchema: (await import("zod")).z.strictObject({}),
        outputSchema: (await import("zod")).z.unknown(),
        preconditions: [],
        sideEffects: { writes: [] },
        cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 0 },
        idempotency: { strategy: "none" },
        permissions: { roles: ["director"] },
        timeout: undefined as never,
        execute: async () => ({ summary: "x" }),
      }),
    (error: unknown) => (error as ToolError).code === "TOOL_CONTRACT_INVALID",
  );
});

test("系统提示要求先加载 video-production Skill；Skill 可 list/load/read", async () => {
  assert.match(DIRECTOR_SYSTEM_PROMPT, /video-production/);
  const { runtime } = makeRuntime([]);
  const skills = await runtime.skills.list();
  const names = skills.map((skill) => skill.name);
  for (const name of ["video-production", "motion-director", "motion-critic", "repair"]) {
    assert.ok(names.includes(name), `缺少 Skill ${name}`);
  }
  const loaded = await runtime.skills.load("video-production");
  assert.match(loaded.content, /## 决策表/);
  const section = await runtime.skills.read("video-production", "决策表");
  assert.match(section.content, /动作/);
});

test("新 loop 失败可回退旧图", async () => {
  const fallback = await runDirectorWithFallback({
    runDirector: async () => {
      throw new Error("director down");
    },
    runLegacy: async () => ({ status: "legacy-ok" }),
  });
  assert.equal(fallback.mode, "legacy");
  assert.deepEqual(fallback.result, { status: "legacy-ok" });
  assert.ok(fallback.error instanceof Error);
});

function readSpecFixture() {
  return JSON.parse(
    readFileSync(
      new URL("../../../packages/spec/fixtures/valid/spec-1ch-60s.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, unknown>;
}
