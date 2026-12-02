import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { parseSpec } from "@video/spec";
import { sumSegmentSamples } from "@video/tts";
import {
  FakeAlignTool,
  FakeTtsTool,
  MockLedger,
  createAgent,
  createSpecDraft,
  initialBudget,
  pcmCacheKey,
  type AlignTool,
  type AgentStateType,
} from "../src/index.js";
import { createSynthNode } from "../src/nodes/synth.js";
import { FakeChatModel, resumeRenderDone } from "./helpers.js";
import { createScenarioModel, SCENARIOS } from "./fixtures/scenarios.js";
import { createFixtureAlignTool, fixtureWords, makeTempAssetDir } from "./fixtures/spec-fixture.js";

async function runGraph(align: AlignTool, scenarioIndex = 0) {
  const scenario = SCENARIOS[scenarioIndex]!;
  const model = createScenarioModel(scenario);
  const ledger = new MockLedger({ initialBalance: 1000 });
  const agent = createAgent({
    model,
    ledger,
    tools: { align },
    assetDir: makeTempAssetDir(`mid-${scenario.id}-`),
  });
  const threadId = `mid_${scenario.id}`;

  const brief = await agent.run({ threadId, input: scenario.input });
  assert.equal(brief.interrupt?.kind, "confirm_brief");
  const outline = await agent.resume({
    threadId,
    resume: { kind: "brief", approved: true, idempotencyKey: "b" },
  });
  assert.equal(outline.interrupt?.kind, "confirm_outline");
  const result = await agent.resume({
    threadId,
    resume: { kind: "outline", approved: true, idempotencyKey: "o" },
  });
  if (result.interrupt?.kind === "await_render" && result.spec) {
    return {
      scenario,
      model,
      ledger,
      agent,
      threadId,
      result: await resumeRenderDone(agent, threadId, result.spec),
    };
  }

  return { scenario, model, ledger, agent, threadId, result };
}

test("全图跑通：产出 timed VideoSpec，parseSpec 通过，恒等式 1 闭合", async () => {
  const { result, agent, scenario } = await runGraph(createFixtureAlignTool());

  assert.equal(result.status, "completed");
  assert.equal(result.state.specStatus, "timed");
  assert.equal(result.state.abortReason, null);
  assert.ok(result.spec, "应返回 timed VideoSpec");
  assert.equal(result.spec!.status, "timed");
  assert.equal(result.spec!.id, result.state.specId);
  assert.ok(result.spec!.id.startsWith("sp_"));

  const spec = parseSpec(result.spec);
  const chapter = spec.chapters[0]!;
  assert.equal(chapter.script.text, result.state.script!.text);
  assert.ok(chapter.measurement.words.length > 0);
  assert.ok(chapter.shots.length > 0);
  assert.equal(
    sumSegmentSamples(chapter.script.segments),
    chapter.measurement.asset.durationSamples,
    "恒等式 1：Σ(段+停顿) == 整轨样本",
  );
  assert.ok(existsSync(chapter.measurement.asset.uri!), "concat 应写出整轨 wav");
  const wav = readFileSync(chapter.measurement.asset.uri!);
  assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(wav.subarray(8, 12).toString("ascii"), "WAVE");
  assert.equal(wav.length, 44 + chapter.measurement.asset.durationSamples * 2);
  assert.equal(agent.getSpec(spec.id)!.status, "timed");
  assert.ok(result.state.specSummary!.durationMs >= 15_000);
  assert.ok(result.state.specSummary!.durationMs <= 600_000);
});

test("partial align 直接 abort，不写 words", async () => {
  const align = new FakeAlignTool({ templateWords: fixtureWords, mode: "partial" });
  const { result, agent } = await runGraph(align);

  assert.equal(result.status, "aborted");
  assert.equal(result.state.abortReason, "ALIGN_PARTIAL");
  assert.equal(result.spec, undefined);
  assert.equal(result.state.specStatus, "draft");
  assert.equal(result.state.specDraft?.chapter.measurement?.words.length, 0);
  assert.equal(agent.getSpec(result.state.specId!), undefined);
  assert.equal(align.calls, 1);
});

test("segmentsComplete=false 也直接 abort，不造词", async () => {
  const align = new FakeAlignTool({ templateWords: fixtureWords, mode: "segmentsIncomplete" });
  const { result } = await runGraph(align);

  assert.equal(result.status, "aborted");
  assert.equal(result.state.abortReason, "ALIGN_PARTIAL");
  assert.equal(result.state.specDraft?.chapter.measurement?.words.length, 0);
  assert.equal(result.spec, undefined);
});

test("validate 失败时 abort，不产出 VideoSpec", async () => {
  const align = new FakeAlignTool({ templateWords: fixtureWords, mode: "badText" });
  const { result, agent } = await runGraph(align);

  assert.equal(result.status, "aborted");
  assert.equal(result.state.abortReason, "SPEC_INVALID");
  assert.match(result.state.abortDetail ?? "", /SEGMENT_WORD_TEXT|IDENTITY|SHOT_/u);
  assert.equal(result.spec, undefined);
  assert.equal(agent.getSpec(result.state.specId!), undefined);
});

test("synth 只请求 dirtySegments，未 dirty 的 PCM 保留", async () => {
  const model = new FakeChatModel({});
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("dirty-"),
  });
  const tts = agent.deps.tools.tts as FakeTtsTool;

  const draft = createSpecDraft({
    id: "sp_dirtytest",
    title: "dirty test",
    text: "第一句。第二句。第三句。",
    splitSegments: [
      { id: "s001", text: "第一句。", pauseKind: "。", pauseAfterMs: 600 },
      { id: "s002", text: "第二句。", pauseKind: "。", pauseAfterMs: 600 },
      { id: "s003", text: "第三句。", pauseKind: "。", pauseAfterMs: 0 },
    ],
  });
  const original = new Int16Array([1, 2, 3]);
  agent.deps.pcmCache.set(pcmCacheKey(draft.id, "s002"), original);

  const state = {
    abortReason: null,
    specDraft: draft,
    dirtySegments: ["s001", "s003"],
    budget: initialBudget(),
  } as unknown as AgentStateType;

  const update = await createSynthNode(agent.deps)(state);
  const next = update.specDraft!;

  assert.equal(tts.requests.length, 1);
  assert.deepEqual(
    tts.requests[0]!.segments.map((segment) => segment.id),
    ["s001", "s003"],
  );
  assert.equal(agent.deps.pcmCache.get(pcmCacheKey(draft.id, "s002")), original);
  assert.ok(agent.deps.pcmCache.has(pcmCacheKey(draft.id, "s001")));
  assert.ok(agent.deps.pcmCache.has(pcmCacheKey(draft.id, "s003")));
  assert.equal(update.dirtySegments?.length, 0);
  assert.equal(update.budget?.ttsCalls, 2);
  assert.ok(next.segmentWavPaths["s001"]);
  assert.ok(next.segmentWavPaths["s003"]);
  assert.equal(next.segmentWavPaths["s002"], undefined);
});
