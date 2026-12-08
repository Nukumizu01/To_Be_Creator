import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SUB_AGENTS,
  createAgentDeps,
  replayGoldenTask,
  type GoldenTask,
} from "../src/index.js";
import { FakeChatModel } from "./helpers.js";

const CORPUS = fileURLToPath(new URL("../fixtures/golden/subagents.json", import.meta.url));

function corpus(): GoldenTask[] {
  return JSON.parse(readFileSync(CORPUS, "utf8")) as GoldenTask[];
}

function deps() {
  return createAgentDeps({ model: new FakeChatModel({}) });
}

test("golden.subagents：每个子 Agent 3 条基线，共 12 条", () => {
  const tasks = corpus();
  assert.equal(tasks.length, 12);
  assert.equal(new Set(tasks.map((task) => task.id)).size, 12);
  for (const agent of Object.values(SUB_AGENTS)) {
    const own = tasks.filter((task) => task.id.startsWith(`${agent.id}-`));
    assert.equal(own.length, 3, `${agent.id} 应有 3 条 golden task`);
    for (const task of own) {
      const load = task.decisions.find((decision) => decision.tool === "skill.load");
      assert.deepEqual(load?.input, { name: agent.skill });
    }
  }
});

test("golden.subagents：12 条基线全部可确定性回放", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-subagent-golden-replay-"));
  try {
    const tasks = corpus();
    for (const task of tasks) {
      const replay = await replayGoldenTask(task, {
        deps: deps(),
        storeRoot: path.join(root, task.id),
        now: () => 0,
      });
      assert.equal(replay.ok, true, `${task.id}:\n${replay.diffs.join("\n")}`);
      assert.equal(replay.result.stopReason, "unrecoverable");
      assert.deepEqual(task.expected.artifacts, [], "只读基线不产生 artifact");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("golden.subagents：rules/playbook 任务确实读取对应 section", () => {
  const tasks = corpus();
  for (const agent of Object.values(SUB_AGENTS)) {
    const rules = tasks.find((task) => task.id === `${agent.id}-rules`);
    const playbook = tasks.find((task) => task.id === `${agent.id}-playbook`);
    assert.deepEqual(rules?.decisions[1]?.input, { name: agent.skill, section: "硬规则" });
    assert.deepEqual(playbook?.decisions[1]?.input, { name: agent.skill, section: "失败 Playbook" });
  }
});
