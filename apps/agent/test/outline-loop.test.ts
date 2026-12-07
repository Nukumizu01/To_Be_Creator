import assert from "node:assert/strict";
import test from "node:test";
import { MockLedger, createAgent, hasArabicDigits } from "../src/index.js";
import { FakeChatModel, resumeRenderDone, startFromDiscuss } from "./helpers.js";
import {
  freeformSceneHandler,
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
    FreeformSceneDraft: freeformSceneHandler,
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
  assert.equal(first.interrupt?.kind, "discuss");
  const confirmed = await startFromDiscuss(agent, threadId);
  assert.equal(confirmed.interrupt?.kind, "confirm_brief");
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

test("讨论可以多轮：回答补充信息后仍停在讨论，明确开始才进 confirmBrief", async () => {
  const scenario = SCENARIOS[0]!;
  const model = makeLoopModel(scenario);
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir("loop-discuss-"),
  });
  const threadId = `loop_discuss_${Math.random().toString(36).slice(2, 8)}`;

  const first = await agent.run({ threadId, input: scenario.input });
  assert.equal(first.interrupt?.kind, "discuss");
  if (first.interrupt?.kind !== "discuss") throw new Error("unreachable");
  assert.equal(first.interrupt.round, 1);
  assert.equal(model.callsFor("OutlineDraft"), 0, "讨论阶段不许生成大纲");

  const second = await agent.resume({
    threadId,
    resume: { kind: "discuss", text: "口吻再轻松一点", start: false, idempotencyKey: "d1" },
  });
  assert.equal(second.interrupt?.kind, "discuss");
  if (second.interrupt?.kind !== "discuss") throw new Error("unreachable");
  assert.equal(second.interrupt.round, 2);
  assert.deepEqual(second.state.discussion.map((turn) => turn.text), ["口吻再轻松一点"]);
  assert.equal(model.callsFor("IntakeOutput"), 2, "讨论回复后要带着上下文重跑 intake");

  const third = await agent.resume({
    threadId,
    resume: { kind: "discuss", text: "开始生成", start: true, idempotencyKey: "d2" },
  });
  assert.equal(third.interrupt?.kind, "confirm_brief");
});

test("首条需求里明确说「开始生成」时跳过讨论，直接进确认卡", async () => {
  const scenario = SCENARIOS[0]!;
  const model = makeLoopModel(scenario);
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir("loop-skip-"),
  });
  const threadId = `loop_skip_${Math.random().toString(36).slice(2, 8)}`;

  const first = await agent.run({ threadId, input: `${scenario.input}，直接开始生成` });
  assert.equal(first.interrupt?.kind, "confirm_brief");
  assert.equal(model.callsFor("IntakeOutput"), 1);
});

test("纯问候不把默认话题当成需求：不报「约 60 秒」，也不塞默认主题", async () => {
  const model = new FakeChatModel({
    IntakeOutput: () => ({
      topic: "",
      durationSec: null,
      tone: null,
      audience: null,
      missing: ["topic", "duration", "tone", "audience"],
      questions: [
        { field: "topic", question: "想拍什么主题？", options: ["生活小技巧", "产品体验"] },
        { field: "duration", question: "多长？", options: ["十五秒左右", "一分钟左右"] },
        { field: "tone", question: "什么口吻？", options: ["轻松", "严肃"] },
      ],
    }),
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("loop-greeting-"),
  });
  const threadId = "loop_greeting";

  const first = await agent.run({ threadId, input: "你好" });
  assert.equal(first.interrupt?.kind, "discuss");
  if (first.interrupt?.kind !== "discuss") throw new Error("unreachable");
  assert.match(first.interrupt.message, /先告诉我你想拍什么/u);
  assert.equal(first.interrupt.message.includes("一个值得讲清楚的日常话题"), false);
  assert.equal(first.interrupt.message.includes("约 60 秒"), false);
  assert.equal(first.interrupt.questions.length, 0, "问候时不要塞通用 A/B 选项");

  const second = await agent.resume({
    threadId,
    resume: { kind: "discuss", text: "你好", start: false, idempotencyKey: "g2" },
  });
  assert.equal(second.interrupt?.kind, "discuss");
  if (second.interrupt?.kind !== "discuss") throw new Error("unreachable");
  assert.notEqual(second.interrupt.message, first.interrupt.message, "第二轮不能重复同一句硬编码问候");
  assert.equal(second.interrupt.round, 2);
});

test("能力问题不走 intake：直接回答，不消耗 LLM，也不塞需求问题", async () => {
  const model = new FakeChatModel({});
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("loop-capability-"),
  });

  const first = await agent.run({ threadId: "loop_capability", input: "你有什么工具" });
  assert.equal(first.interrupt?.kind, "discuss");
  if (first.interrupt?.kind !== "discuss") throw new Error("unreachable");
  assert.match(first.interrupt.message, /列大纲|渲染成片/u);
  assert.equal(first.interrupt.questions.length, 0);
  assert.equal(model.calls.length, 0, "能力问题不应调用 intake 模型");
});

test("需求已经完整时问能力问题，不会把已确认的字段重置成缺口", async () => {
  const scenario = SCENARIOS[1]!;
  const model = makeLoopModel(scenario);
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir(`loop-capability-after-${scenario.id}-`),
  });
  const threadId = `loop_capability_after_${Math.random().toString(36).slice(2, 8)}`;

  const first = await agent.run({ threadId, input: scenario.input });
  assert.equal(first.interrupt?.kind, "discuss");

  const asked = await agent.resume({
    threadId,
    resume: { kind: "discuss", text: "怎么下载", start: false, idempotencyKey: "cap_after" },
  });
  assert.equal(asked.interrupt?.kind, "discuss");
  if (asked.interrupt?.kind !== "discuss") throw new Error("unreachable");
  assert.equal(asked.state.briefUnresolved.length, 0, "已完整的需求不应重新出现缺口");
  assert.match(asked.interrupt.message, /下载成片/u);
  assert.doesNotMatch(asked.interrupt.message, /还没听到明确的需求/u);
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
    FreeformSceneDraft: freeformSceneHandler,
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir("script-digit-"),
  });
  const threadId = "script_digit_retry";

  await agent.run({ threadId, input: scenario.input });
  await startFromDiscuss(agent, threadId);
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
