import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import {
  BEATS_TOOL_NAMES,
  DEFAULT_DIRECTOR_LIMITS,
  PHASE1_TOOL_NAMES,
  SUB_AGENTS,
  SUB_AGENT_IDS,
  ArtifactStore,
  SkillRegistry,
  SubAgentContractError,
  ToolRegistry,
  assertSubAgentContracts,
  attributeIssuesToFixer,
  buildProjectSnapshot,
  checkToolOwnership,
  createSubAgentTools,
  phase1ToolNames,
  subAgentForArtifact,
  validateSubAgents,
  type SubAgentSpec,
} from "../src/index.js";
import type { DirectorRunState } from "../src/director/types.js";

const ALL_TOOLS = [...PHASE1_TOOL_NAMES, ...BEATS_TOOL_NAMES];

async function skills() {
  return new SkillRegistry();
}

test("subagentï¼šå››ä¸ªå­ Agent å¥‘çº¦ä¸ŽçœŸå®žå·¥å…·/Skill ä¸€è‡´", async () => {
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

test("subagentï¼šæ¯ä¸ªå­ Agent çš„ Skill å¯åŠ è½½ä¸”ä¸è¶…ä¸Šä¸‹æ–‡é¢„ç®—", async () => {
  const registry = await skills();
  for (const agent of Object.values(SUB_AGENTS)) {
    const loaded = await registry.load(agent.skill);
    assert.equal(loaded.meta.name, agent.skill);
    assert.equal(loaded.meta.status, "active");
    assert.deepEqual(loaded.warnings, [], `${agent.skill} ä¸åº”è¶… maxContextTokens`);
    assert.match(loaded.content, /## èŒè´£/u);
    assert.match(loaded.content, /## ç¡¬è§„åˆ™/u);
  }
});

test("subagentï¼šartifact æ‰€æœ‰æƒå”¯ä¸€ï¼Œä¸€ä¸ª artifact åªæœ‰ä¸€ä¸ªå†™è€…", () => {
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
      assert.equal(seen.has(artifact), false, `${artifact} è¢«å¤šä¸ªå­ Agent å£°æ˜Ž`);
      seen.set(artifact, agent.id);
    }
  }
});

test("subagentï¼šå¥‘çº¦é”™è¯¯æ˜¾å¼å¤±è´¥ï¼ˆé‡å¤å†™è€… / æœªçŸ¥å·¥å…· / ç¼º Skillï¼‰", () => {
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
    validateSubAgents(unknownTool, { tools: ALL_TOOLS }).some((error) => /æœªçŸ¥å·¥å…· nope\.write/u.test(error)),
  );

  assert.throws(
    () =>
      assertSubAgentContracts(base, {
        skills: Object.values(SUB_AGENTS).map((agent) => agent.skill).filter((name) => name !== "critic"),
      }),
    (error: unknown) =>
      error instanceof SubAgentContractError &&
      error.code === "SUBAGENT_CONTRACT_INVALID" &&
      error.errors.some((item) => /ç¼ºå°‘ Skill critic/u.test(item)),
  );
});

test("subagent.listï¼šè¿”å›žèŒè´£ã€å·¥å…·ã€Skill å¯ç”¨æ€§ï¼Œå¯æŒ‰ id è¿‡æ»¤", async () => {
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

test("subagent.listï¼šä¸¤å¥—å·¥å…·æ¸…å•éƒ½æ³¨å†Œè¯¥åªè¯»å·¥å…·", () => {
  assert.ok(phase1ToolNames("legacy").includes("subagent.list"));
  assert.ok(phase1ToolNames("beats").includes("subagent.list"));
});

test("subagent£º¹¤¾ß¹éÊô¾ØÕó£¨×Ó Agent »¥³â£¬×Ü¿Ø Skill ·ÅÐÐ£©", () => {
  const allowed = (tool: string, active: string[]) => checkToolOwnership(tool, active).ok;

  assert.equal(allowed("script.write", ["writer"]), true);
  assert.equal(allowed("script.write", ["storyboard"]), false);
  assert.equal(allowed("scenePlan.write", ["storyboard"]), true);
  assert.equal(allowed("scenePlan.write", ["writer"]), false);
  assert.equal(allowed("verify.stills", ["critic"]), true);
  assert.equal(allowed("verify.stills", ["writer"]), false);
  assert.equal(allowed("beats.patch", ["fixer"]), true);
  assert.equal(allowed("beats.patch", ["writer"]), true);
  assert.equal(allowed("beats.patch", ["critic"]), false);

  assert.equal(allowed("script.write", ["video-production"]), true);
  assert.equal(allowed("verify.video", ["video-production"]), true);
  // ·Ç×Ó Agent ¹¤¾ß²»ÊÜÏÞ
  assert.equal(allowed("artifact.get", []), true);
  assert.equal(allowed("spec.validate", []), true);

  const denied = checkToolOwnership("scenePlan.write", ["writer"]);
  assert.equal(denied.ok, false);
  assert.deepEqual(denied.owners, ["storyboard"]);
  assert.deepEqual(denied.activeSkills, ["writer"]);
});

test("subagent£ºregistry ÔÚÐ´¹¤¾ßÈë¿ÚÀ¹½ØÔ½È¨µ÷ÓÃ", async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: "script.write",
    category: "write",
    description: "fake writer tool",
    inputSchema: z.strictObject({}),
    outputSchema: z.unknown(),
    preconditions: [],
    sideEffects: { writes: ["script"] },
    cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 0 },
    idempotency: { strategy: "none" },
    permissions: { roles: ["director"] },
    timeout: { softMs: 1_000, hardMs: 1_000 },
    execute: async () => ({ summary: "ok" }),
  });
  const ctx = (active: string[]) =>
    ({
      run: { activeSkills: new Map(active.map((skill) => [skill, "1.0.0"])) },
      toolCallId: "tc",
    }) as never;

  const denied = (await registry.execute("script.write", {}, ctx([]))) as {
    ok: boolean;
    code?: string;
    nextActions?: string[];
  };
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "SUBAGENT_OWNERSHIP_DENIED");
  assert.ok(denied.nextActions?.includes("skill.load writer"));

  assert.equal((await registry.execute("script.write", {}, ctx(["storyboard"]))).ok, false);
  assert.equal((await registry.execute("script.write", {}, ctx(["writer"]))).ok, true);
  assert.equal((await registry.execute("script.write", {}, ctx(["video-production"]))).ok, true);
});

test("subagent£ºcritic Issue ´ø stage ¹é¸ø fixer£¬¿ìÕÕ±£Áô¹éÒò", async () => {
  const attributed = attributeIssuesToFixer(
    [{ code: "STILL_TEXT_OVERFLOW", severity: "error" as const, message: "ÎÄ±¾Òç³ö" }],
    "still",
  );
  assert.deepEqual(attributed[0], {
    code: "STILL_TEXT_OVERFLOW",
    severity: "error",
    message: "ÎÄ±¾Òç³ö",
    stage: "still",
    owner: "fixer",
  });

  const dir = mkdtempSync(path.join(tmpdir(), "vv-subagent-issue-"));
  try {
    const store = new ArtifactStore({ root: path.join(dir, "store") });
    await store.init();
    await store.write(
      "verifyStills",
      {
        gateId: "verify.stills",
        stage: "still",
        pass: false,
        errors: [
          {
            code: "STILL_TEXT_OVERFLOW",
            severity: "error",
            message: "ÎÄ±¾Òç³ö",
            stage: "still",
            owner: "fixer",
          },
        ],
        warns: [],
      },
      { toolCallId: "seed", expectedRevision: null },
    );
    const run = {
      runId: "run_issue",
      projectId: "p_test",
      loopIndex: 1,
      plan: null,
      budget: {
        steps: 1,
        toolCalls: 1,
        llmCalls: 0,
        ttsSeconds: 0,
        renderFrames: 0,
        fixes: 0,
        startedAtMs: 0,
        legacy: { renders: 0, fixes: 0, turns: 0, ttsCalls: 0, llmCalls: 0 },
      },
      lastResult: null,
      lastObservation: null,
      activeSkills: new Map<string, string>(),
      skillVersions: {},
      skillLoads: 0,
      askCounts: {},
      confirmedActions: new Set<string>(),
      idempotency: new Map(),
      issues: [],
      stopReason: null,
      finalSummary: null,
      warnings: [],
    } as unknown as DirectorRunState;

    const snapshot = await buildProjectSnapshot({
      store,
      registry: new ToolRegistry(),
      skills: new SkillRegistry(),
      run,
      limits: DEFAULT_DIRECTOR_LIMITS,
      now: () => 0,
    });
    const issue = snapshot.issues.find((item) => item.code === "STILL_TEXT_OVERFLOW");
    assert.equal(issue?.stage, "still");
    assert.equal(issue?.owner, "fixer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
