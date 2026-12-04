import assert from "node:assert/strict";
import test from "node:test";
import { MockLedger, createAgent, hasArabicDigits } from "../src/index.js";
import { FakeChatModel, resumeRenderDone } from "./helpers.js";
import {
  intakeFor,
  outlineDraftFor,
  scriptDraftFor,
  shotsDraftFor,
  SCENARIOS,
  type Scenario,
} from "./fixtures/scenarios.js";
import { createFixtureAlignTool, makeTempAssetDir } from "./fixtures/spec-fixture.js";

function makeLoopModel(scenario: Scenario): FakeChatModel {
  const baseOutline = outlineDraftFor(scenario);
  const validScript = scriptDraftFor(scenario);

  return new FakeChatModel({
    IntakeOutput: () => intakeFor(scenario),
    OutlineDraft: (_request, index) => ({
      ...baseOutline,
      title: `${baseOutline.title}·第${index + 1}版`,
      sections: baseOutline.sections.map((section, sectionIndex) => ({
        ...section,
        title: sectionIndex === 0 ? `${section.title}·第${index + 1}版` : section.title,
      })),
    }),
    ScriptDraft: () => validScript,
    ShotDraftList: () => shotsDraftFor(scenario),
  });
}

async function reachBrief(scenario: Scenario) {
  const model = makeLoopModel(scenario);
  const ledger = new MockLedger({ initialBalance: 1000 });
  const agent = createAgent({
    model,
    ledger,
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir(`loop-${scenario.id}-`),
  });
  const threadId = `loop_${scenario.id}_${Math.random().toString(36).slice(2, 8)}`;
  const first = await agent.run({ threadId, input: scenario.input });
  assert.equal(first.interrupt?.kind, "confirm_brief");
  return { model, ledger, agent, threadId };
}

test("resume kind 与当前 interrupt 不匹配时拒绝并 abort", async () => {
  const scenario = SCENARIOS[0]!;
  const { agent, threadId } = await reachBrief(scenario);

  const result = await agent.resume({
    threadId,
    resume: { kind: "outline", approved: true, idempotencyKey: "wrong_kind" },
  });

  assert.equal(result.status, "aborted");
  assert.equal(result.state.abortReason, "INVALID_RESUME");
});

test("拒绝 brief 会回 confirmBrief，带上 edits 后仍可批准", async () => {
  const scenario = SCENARIOS[0]!;
  const { model, agent, threadId } = await reachBrief(scenario);

  const rejected = await agent.resume({
    threadId,
    resume: {
      kind: "brief",
      approved: false,
      edits: { tone: "更轻松、多一点好奇心" },
      idempotencyKey: "brief_reject_1",
    },
  });

  assert.equal(rejected.status, "interrupt");
  assert.equal(rejected.interrupt?.kind, "confirm_brief");
  if (rejected.interrupt?.kind !== "confirm_brief") throw new Error("unreachable");
  assert.equal(rejected.interrupt.brief.tone, "更轻松、多一点好奇心");
  assert.equal(rejected.state.briefApproved, false);
  assert.equal(rejected.state.briefRejections, 1);
  assert.equal(model.callsFor("OutlineDraft"), 0, "brief 未批准前不许生成大纲");

  const approved = await agent.resume({
    threadId,
    resume: { kind: "brief", approved: true, idempotencyKey: "brief_approve_1" },
  });
  assert.equal(approved.status, "interrupt");
  assert.equal(approved.interrupt?.kind, "confirm_outline");
  assert.equal(approved.state.brief?.tone, "更轻松、多一点好奇心");
});

test("拒绝 outline（带 edits）必须回到 outline 重生成，不能空转", async () => {
  const scenario = SCENARIOS[1]!;
  const { model, agent, threadId } = await reachBrief(scenario);

  const afterBrief = await agent.resume({
    threadId,
    resume: { kind: "brief", approved: true, idempotencyKey: "brief_ok" },
  });
  assert.equal(afterBrief.interrupt?.kind, "confirm_outline");
  if (afterBrief.interrupt?.kind !== "confirm_outline") throw new Error("unreachable");
  const firstOutline = afterBrief.interrupt.outline;
  assert.equal(firstOutline.title, `${scenario.brief.topic}·第1版`);

  const rejected = await agent.resume({
    threadId,
    resume: {
      kind: "outline",
      approved: false,
      edits: {
        instruction: "换一个更有悬念的开场",
        sections: [{ id: "sec01", title: "全新开场" }],
      },
      idempotencyKey: "outline_reject_1",
    },
  });

  assert.equal(rejected.status, "interrupt");
  assert.equal(rejected.interrupt?.kind, "confirm_outline");
  if (rejected.interrupt?.kind !== "confirm_outline") throw new Error("unreachable");
  assert.equal(rejected.state.outlineRevision, 2, "必须重新生成第二版");
  assert.equal(rejected.state.outlineRejections, 1);
  assert.equal(model.callsFor("OutlineDraft"), 2, "outline 节点必须真的再调一次模型");
  assert.notEqual(rejected.interrupt.outline.title, firstOutline.title);
  assert.equal(rejected.interrupt.outline.sections[0]!.title, "全新开场");

  const approved = await agent.resume({
    threadId,
    resume: { kind: "outline", approved: true, idempotencyKey: "outline_approve_1" },
  });
  const done =
    approved.interrupt?.kind === "await_render" && approved.spec
      ? await resumeRenderDone(agent, threadId, approved.spec)
      : approved;
  assert.equal(done.status, "completed");
  assert.ok(done.state.script);
});

test("script 节点遇到阿拉伯数字会带反馈重写，而不是静默放行", async () => {
  const scenario = SCENARIOS[0]!;
  const valid = scriptDraftFor(scenario);
  const invalid: typeof valid = {
    sections: valid.sections.map((section, index) =>
      index === 0
        ? { ...section, narration: section.narration.replace("天空", "2026年的天空") }
        : section,
    ),
  };
  const model = new FakeChatModel({
    IntakeOutput: () => intakeFor(scenario),
    OutlineDraft: () => outlineDraftFor(scenario),
    ScriptDraft: (_request, index) => (index === 0 ? invalid : valid),
    ShotDraftList: () => shotsDraftFor(scenario),
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir("script-digit-"),
  });
  const threadId = "script_digit_retry";

  await agent.run({ threadId, input: scenario.input });
  await agent.resume({
    threadId,
    resume: { kind: "brief", approved: true, idempotencyKey: "b" },
  });
  const result = await agent.resume({
    threadId,
    resume: { kind: "outline", approved: true, idempotencyKey: "o" },
  });
  const done =
    result.interrupt?.kind === "await_render" && result.spec
      ? await resumeRenderDone(agent, threadId, result.spec)
      : result;

  assert.equal(done.status, "completed");
  assert.equal(done.state.scriptAttempts, 2);
  assert.equal(model.callsFor("ScriptDraft"), 2);
  assert.equal(hasArabicDigits(done.state.script!.text), false);
});

test("拒绝 outline 但没写意见，也要生成重生成指令并重跑", async () => {
  const scenario = SCENARIOS[2]!;
  const { model, agent, threadId } = await reachBrief(scenario);

  await agent.resume({
    threadId,
    resume: { kind: "brief", approved: true, idempotencyKey: "brief_ok" },
  });

  const rejected = await agent.resume({
    threadId,
    resume: { kind: "outline", approved: false, idempotencyKey: "outline_reject_empty" },
  });

  assert.equal(rejected.status, "interrupt");
  assert.equal(rejected.interrupt?.kind, "confirm_outline");
  assert.equal(rejected.state.outlineRevision, 2);
  assert.equal(model.callsFor("OutlineDraft"), 2);

  const outlineCalls = model.calls.filter((call) => call.schemaName === "OutlineDraft");
  const secondPrompt = String(outlineCalls[1]!.messages[0]!.content);
  assert.match(secondPrompt, /用户拒绝了上一版大纲/u);
});
