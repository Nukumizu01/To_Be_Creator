import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  RecordingPlanner,
  ScriptedPlanner,
  buildGoldenTask,
  createAgentDeps,
  createDirectorRuntime,
  loadGoldenTask,
  replayGoldenTask,
  saveGoldenTask,
} from "../src/index.js";
import { FakeChatModel } from "./helpers.js";
import { MockLedger } from "../src/ledger/ledger.js";

const PLAN = {
  expectedRevision: null,
  todos: [
    { id: "t01", title: "读需求", status: "pending", acceptance: "ok" },
    { id: "t02", title: "写稿", status: "pending", acceptance: "ok" },
    { id: "t03", title: "出片", status: "pending", acceptance: "ok" },
  ],
};

const STEPS = [
  { tool: "project.get_state", input: {} },
  { tool: "plan.update", input: PLAN },
  { tool: "finish", input: { verdict: "failed", summary: "golden smoke" } },
] as const;

function deps() {
  return createAgentDeps({
    model: new FakeChatModel({}),
    ledger: new MockLedger({ initialBalance: 1_000 }),
  });
}

test("golden task：录制一次脚本化 Director run，回放指纹一致", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-golden-"));
  try {
    const planner = new RecordingPlanner(new ScriptedPlanner([...STEPS]));
    const runtime = createDirectorRuntime({
      deps: deps(),
      storeRoot: path.join(root, "record"),
      planner,
      projectId: "p_golden",
      runId: "run_golden",
      now: () => 0,
    });
    const result = await runtime.run({ userInput: "做一个黄金任务" });
    assert.equal(planner.decisions.length, 3);
    const task = buildGoldenTask({
      id: "golden-smoke",
      description: "scripted smoke",
      userInput: "做一个黄金任务",
      decisions: planner.decisions,
      result,
      artifacts: await runtime.store.list(),
      projectId: "p_golden",
    });
    assert.equal(task.version, 1);
    assert.equal(task.runId, "run_golden");
    assert.equal(task.decisions.length, 3);
    assert.ok(task.expected.artifacts.some((artifact) => artifact.kind === "plan"));

    const replay = await replayGoldenTask(task, {
      deps: deps(),
      storeRoot: path.join(root, "replay"),
      now: () => 0,
    });
    assert.equal(replay.ok, true, replay.diffs.join("\n"));
    assert.equal(replay.result.stopReason, "unrecoverable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("golden task：指纹漂移给出具体 diff", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-golden-"));
  try {
    const planner = new RecordingPlanner(new ScriptedPlanner([...STEPS]));
    const runtime = createDirectorRuntime({
      deps: deps(),
      storeRoot: path.join(root, "record"),
      planner,
      projectId: "p_golden",
      runId: "run_drift",
      now: () => 0,
    });
    const result = await runtime.run({ userInput: "漂移测试" });
    const task = buildGoldenTask({
      id: "golden-drift",
      userInput: "漂移测试",
      decisions: planner.decisions,
      result,
      artifacts: await runtime.store.list(),
      projectId: "p_golden",
    });
    task.expected.trace[0]!.tool = "artifact.list";
    task.expected.stopReason = "completed";

    const replay = await replayGoldenTask(task, {
      deps: deps(),
      storeRoot: path.join(root, "replay"),
      now: () => 0,
    });
    assert.equal(replay.ok, false);
    assert.ok(replay.diffs.some((diff) => diff.startsWith("trace:")));
    assert.ok(replay.diffs.some((diff) => diff.startsWith("stopReason:")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("golden task：提交的 director-smoke 基线可回放", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-golden-fixture-"));
  try {
    const file = fileURLToPath(new URL("../fixtures/golden/director-smoke.json", import.meta.url));
    const task = loadGoldenTask(file);
    assert.equal(task.id, "director-smoke");
    assert.equal(task.decisions.length, 4);
    assert.deepEqual(
      task.decisions.map((decision) => decision.tool),
      ["skill.load", "project.get_state", "plan.update", "finish"],
    );
    assert.deepEqual(
      task.expected.artifacts.map((artifact) => artifact.kind),
      ["plan"],
      "volatile trace artifact 不进入指纹",
    );

    const replay = await replayGoldenTask(task, {
      deps: deps(),
      storeRoot: path.join(root, "replay"),
      now: () => 0,
    });
    assert.equal(replay.ok, true, replay.diffs.join("\n"));
    assert.equal(replay.actual.planRevision, 1);
    assert.equal(replay.result.stopReason, "unrecoverable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("golden task：JSON 落盘后原样加载", () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-golden-"));
  try {
    const task = {
      version: 1 as const,
      id: "golden-json",
      input: "x",
      runId: "run_json",
      decisions: [{ tool: "finish", input: { verdict: "failed", summary: "x" } }],
      expected: {
        status: "unrecoverable",
        stopReason: "unrecoverable",
        finalSummary: "x",
        planRevision: null,
        steps: 1,
        toolCalls: 1,
        llmCalls: 0,
        trace: [],
        artifacts: [],
      },
    };
    const file = path.join(root, "task.json");
    saveGoldenTask(file, task);
    assert.deepEqual(loadGoldenTask(file), task);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
