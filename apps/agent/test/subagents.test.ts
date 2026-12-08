import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BEATS_TOOL_NAMES,
  PHASE1_TOOL_NAMES,
  SUB_AGENTS,
  SUB_AGENT_IDS,
  SkillRegistry,
  SubAgentContractError,
  assertSubAgentContracts,
  createSubAgentTools,
  phase1ToolNames,
  subAgentForArtifact,
  validateSubAgents,
  type SubAgentSpec,
} from "../src/index.js";

const ALL_TOOLS = [...PHASE1_TOOL_NAMES, ...BEATS_TOOL_NAMES];

async function skills() {
  return new SkillRegistry();
}

test("subagent：四个子 Agent 契约与真实工具/Skill 一致", async () => {
  const registry = await skills();
  const skillNames = (await registry.list()).map((skill) => skill.name);
  const errors = validateSubAgents(Object.values(SUB_AGENTS), {
    tools: ALL_TOOLS,
    skills: skillNames,
  });
  assert.deepEqual(errors, []);
  assert.doesNotThrow(() =>
    assertSubAgentContracts(Object.values(SUB_AGENTS), {
      tools: ALL_TOOLS,
      skills: skillNames,
    }),
  );
  assert.deepEqual([...SUB_AGENT_IDS], ["writer", "storyboard", "critic", "fixer"]);
});

test("subagent：每个子 Agent 的 Skill 可加载且不超上下文预算", async () => {
  const registry = await skills();
  for (const agent of Object.values(SUB_AGENTS)) {
    const loaded = await registry.load(agent.skill);
    assert.equal(loaded.meta.name, agent.skill);
    assert.equal(loaded.meta.status, "active");
    assert.deepEqual(loaded.warnings, [], `${agent.skill} 不应超 maxContextTokens`);
    assert.match(loaded.content, /## 职责/u);
    assert.match(loaded.content, /## 硬规则/u);
  }
});

test("subagent：artifact 所有权唯一，一个 artifact 只有一个写者", () => {
  assert.equal(subAgentForArtifact("script"), "writer");
  assert.equal(subAgentForArtifact("beats"), "writer");
  assert.equal(subAgentForArtifact("scenePlan"), "storyboard");
  assert.equal(subAgentForArtifact("storyboard"), "storyboard");
  assert.equal(subAgentForArtifact("verifyStills"), "critic");
  assert.equal(subAgentForArtifact("specProposal"), "fixer");
  assert.equal(subAgentForArtifact("plan"), null);
  assert.equal(subAgentForArtifact("trace"), null);

  const seen = new Map<string, string>();
  for (const agent of Object.values(SUB_AGENTS)) {
    for (const artifact of agent.owns) {
      assert.equal(seen.has(artifact), false, `${artifact} 被多个子 Agent 声明`);
      seen.set(artifact, agent.id);
    }
  }
});

test("subagent：契约错误显式失败（重复写者 / 未知工具 / 缺 Skill）", () => {
  const base = Object.values(SUB_AGENTS).map((agent) => ({ ...agent, owns: [...agent.owns], tools: [...agent.tools] }));
  const duplicate: SubAgentSpec[] = base.map((agent) =>
    agent.id === "storyboard" ? { ...agent, owns: [...agent.owns, "script" as const] } : agent,
  );
  const errors = validateSubAgents(duplicate, {
    tools: ALL_TOOLS,
    skills: Object.values(SUB_AGENTS).map((agent) => agent.skill),
  });
  assert.ok(errors.some((error) => /script/u.test(error)), errors.join("; "));

  const unknownTool = base.map((agent) =>
    agent.id === "writer" ? { ...agent, tools: [...agent.tools, "nope.write"] } : agent,
  );
  assert.ok(
    validateSubAgents(unknownTool, { tools: ALL_TOOLS }).some((error) => /未知工具 nope\.write/u.test(error)),
  );

  assert.throws(
    () =>
      assertSubAgentContracts(base, {
        skills: Object.values(SUB_AGENTS).map((agent) => agent.skill).filter((name) => name !== "critic"),
      }),
    (error: unknown) =>
      error instanceof SubAgentContractError &&
      error.code === "SUBAGENT_CONTRACT_INVALID" &&
      error.errors.some((item) => /缺少 Skill critic/u.test(item)),
  );
});

test("subagent.list：返回职责、工具、Skill 可用性，可按 id 过滤", async () => {
  const [tool] = createSubAgentTools();
  assert.equal(tool?.name, "subagent.list");
  assert.equal(tool?.category, "read");

  const ctx = { skills: await skills() } as never;
  const all = (await tool!.execute({}, ctx)) as {
    data: { agents: Array<{ id: string; skillAvailable: boolean; owns: string[] }>; errors: string[] };
  };
  assert.equal(all.data.agents.length, 4);
  assert.ok(all.data.agents.every((agent) => agent.skillAvailable));
  assert.deepEqual(all.data.errors, []);
  assert.deepEqual(
    all.data.agents.find((agent) => agent.id === "writer")?.owns,
    ["outline", "script", "beats"],
  );

  const one = (await tool!.execute({ id: "critic" }, ctx)) as {
    data: { agents: Array<{ id: string; issues: string[] }> };
  };
  assert.equal(one.data.agents.length, 1);
  assert.equal(one.data.agents[0]?.id, "critic");
  assert.deepEqual(one.data.agents[0]?.issues, ["still", "video"]);
});

test("subagent.list：两套工具清单都注册该只读工具", () => {
  assert.ok(phase1ToolNames("legacy").includes("subagent.list"));
  assert.ok(phase1ToolNames("beats").includes("subagent.list"));
});
