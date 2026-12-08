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
import { createScenesNode, SCENE_BATCH_SIZE } from "../src/nodes/scenes.js";
import { FakeChatModel, resumeRenderDone, startFromDiscuss } from "./helpers.js";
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
  assert.equal(brief.interrupt?.kind, "discuss");
  const confirmed = await startFromDiscuss(agent, threadId);
  assert.equal(confirmed.interrupt?.kind, "confirm_brief");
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
  const { result, agent, scenario, model } = await runGraph(createFixtureAlignTool());

  assert.equal(result.status, "completed");
  assert.equal(result.state.specStatus, "timed");
  assert.equal(result.state.abortReason, null);
  assert.ok(result.spec, "应返回 timed VideoSpec");
  assert.ok(
    model.calls.some((call) => call.schemaName === "FreeformSceneDraft"),
    "每个镜头都必须经过 Agent 画面生成",
  );
  assert.ok(
    model.calls.some((call) => call.schemaName === "ScriptPreview"),
    "需求确认前必须先生成完整文稿",
  );
  assert.equal(result.spec!.status, "timed");
  assert.equal(result.spec!.id, result.state.specId);
  assert.ok(result.spec!.id.startsWith("sp_"));

  const spec = parseSpec(result.spec);
  const chapter = spec.chapters[0]!;
  assert.equal(chapter.script.text, result.state.script!.text);
  assert.ok(chapter.measurement.words.length > 0);
  assert.ok(chapter.shots.length > 0);
  assert.ok(
    chapter.shots.every((shot) => shot.scene),
    "每个镜头都必须带 Agent 生成的 scene",
  );
  assert.ok(
    chapter.shots.every((shot) => shot.scene!.archetype === "freeform"),
    "线上画面必须是 freeform，不再走 block 模板",
  );
  const layouts = new Set(
    chapter.shots.map((shot) =>
      JSON.stringify(shot.scene!.layers.map((layer) => layer.region)),
    ),
  );
  assert.ok(layouts.size >= 2, "不同镜头必须产生不同的自由版式");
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

test("scenes 节点：LLM 返回的短关键词会写进 shot.scene 标题", async () => {
  const model = new FakeChatModel({
    FreeformSceneDraft: () => ({
      shots: [
        {
          shotId: "sh01",
          layers: [
            {
              region: [0.08, 0.16, 0.84, 0.2],
              kind: "text",
              text: "雨夜",
              size: "title",
              motion: { preset: "fade", atWord: 0 },
            },
            {
              region: [0.58, 0.42, 0.3, 0.28],
              kind: "shape",
              shape: "rect",
              fill: "accent",
              motion: { preset: "fade", atWord: 0 },
            },
          ],
        },
      ],
    }),
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("scenes-llm-"),
  });
  const draft = createSpecDraft({
    id: "sp_scene_llm",
    title: "雨夜",
    text: "雨夜",
    splitSegments: [{ id: "s001", text: "雨夜", pauseKind: "none", pauseAfterMs: 0 }],
  });
  draft.chapter.measurement = {
    asset: { id: `sha256:${"0".repeat(64)}`, uri: "", sampleRate: 32_000, durationSamples: 32_000 },
    words: [
      { t: "雨", segId: "s001", startSample: 0, endSample: 16_000 },
      { t: "夜", segId: "s001", startSample: 16_000, endSample: 32_000 },
    ],
  };
  draft.chapter.shots = [
    {
      id: "sh01",
      fromWord: 0,
      toWord: 1,
      recipe: "talking-card",
      title: "雨夜",
      startFrame: 0,
      durationInFrames: 30,
    },
  ];

  const update = await createScenesNode(agent.deps)({
    abortReason: null,
    specDraft: draft,
    budget: initialBudget(),
  } as unknown as AgentStateType);

  const scene = update.specDraft?.chapter.shots?.[0]?.scene;
  assert.ok(scene, "应写入 scene");
  assert.equal(scene.archetype, "freeform");
  assert.equal(model.callsFor("FreeformSceneDraft"), 1);
  assert.ok(
    scene.layers.some((layer) => layer.kind === "text" && layer.text === "雨夜"),
    "LLM 返回的短关键词应成为标题，而不是被代码兜底替换",
  );
});

test(`scenes 节点：超过 ${SCENE_BATCH_SIZE} 个镜头时分批调用，所有镜头仍有 scene`, async () => {
  const shotCount = SCENE_BATCH_SIZE + 1;
  const model = new FakeChatModel({
    FreeformSceneDraft: () => ({
      shots: Array.from({ length: shotCount }, (_, index) => ({
        shotId: `sh${String(index + 1).padStart(2, "0")}`,
        layers: [
          {
            region: [0.08, 0.16, 0.84, 0.2],
            kind: "text",
            text: `镜头 ${index + 1}`,
            size: "title",
            motion: { preset: "fade" },
          },
          {
            region: [0.58, 0.42, 0.3, 0.28],
            kind: "shape",
            shape: "rect",
            fill: "accent",
            motion: { preset: "fade" },
          },
        ],
      })),
    }),
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("scenes-batch-"),
  });
  const draft = createSpecDraft({
    id: "sp_scene_batch",
    title: "批量画面",
    text: "字".repeat(shotCount * 2),
    splitSegments: [{ id: "s001", text: "字".repeat(shotCount * 2), pauseKind: "none", pauseAfterMs: 0 }],
  });
  draft.chapter.measurement = {
    asset: {
      id: `sha256:${"0".repeat(64)}`,
      uri: "",
      sampleRate: 32_000,
      durationSamples: shotCount * 2 * 16_000,
    },
    words: Array.from({ length: shotCount * 2 }, (_, index) => ({
      t: "字",
      segId: "s001",
      startSample: index * 16_000,
      endSample: (index + 1) * 16_000,
    })),
  };
  draft.chapter.shots = Array.from({ length: shotCount }, (_, index) => ({
    id: `sh${String(index + 1).padStart(2, "0")}`,
    fromWord: index * 2,
    toWord: index * 2 + 1,
    recipe: "talking-card" as const,
    title: `镜头 ${index + 1}`,
    startFrame: index * 30,
    durationInFrames: 30,
  }));

  const update = await createScenesNode(agent.deps)({
    abortReason: null,
    specDraft: draft,
    budget: initialBudget(),
  } as unknown as AgentStateType);

  assert.equal(update.abortReason ?? null, null);
  assert.equal(
    model.callsFor("FreeformSceneDraft"),
    Math.ceil(shotCount / SCENE_BATCH_SIZE),
    "每个 batch 一次 LLM 调用",
  );
  const shots = update.specDraft?.chapter.shots ?? [];
  assert.equal(shots.length, shotCount);
  assert.ok(
    shots.every((shot) => shot.scene?.archetype === "freeform"),
    "分批后每个镜头都要有 scene",
  );
  assert.ok(
    shots.every((shot) => shot.scene?.transitionIn?.preset !== "flash"),
    "不再用 flash 骗像素切镜；镜头边界由 Spec 决定",
  );
  assert.equal(
    new Set(shots.map((shot) => shot.scene?.backdrop?.variant)).size,
    1,
    "同一章只用一个 ArtDirection backdrop，不再按镜号轮换",
  );
});

test("scenes 节点：纯文字画面先被 schema 拦下，回喂 feedback 后重写成功", async () => {
  const model = new FakeChatModel({
    FreeformSceneDraft: (_request, index) => {
      if (index === 0) {
        return {
          shots: [
            {
              shotId: "sh01",
              layers: [
                {
                  region: [0.08, 0.16, 0.84, 0.2],
                  kind: "text",
                  text: "只有文字",
                  size: "title",
                  motion: { preset: "fade" },
                },
                {
                  region: [0.08, 0.44, 0.84, 0.2],
                  kind: "text",
                  text: "还是没有形状",
                  size: "body",
                  motion: { preset: "fade" },
                },
              ],
            },
          ],
        };
      }
      return {
        shots: [
          {
            shotId: "sh01",
            layers: [
              {
                region: [0.08, 0.16, 0.84, 0.2],
                kind: "text",
                text: "补上形状",
                size: "title",
                motion: { preset: "fade" },
              },
              {
                region: [0.12, 0.42, 0.5, 0.3],
                kind: "shape",
                shape: "rect",
                fill: "accent",
                motion: { preset: "rise" },
              },
            ],
          },
        ],
      };
    },
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("scenes-pure-text-"),
  });
  const draft = createSpecDraft({
    id: "sp_scene_pure_text",
    title: "纯文字重试",
    text: "雨夜",
    splitSegments: [{ id: "s001", text: "雨夜", pauseKind: "none", pauseAfterMs: 0 }],
  });
  draft.chapter.measurement = {
    asset: { id: `sha256:${"0".repeat(64)}`, uri: "", sampleRate: 32_000, durationSamples: 32_000 },
    words: [
      { t: "雨", segId: "s001", startSample: 0, endSample: 16_000 },
      { t: "夜", segId: "s001", startSample: 16_000, endSample: 32_000 },
    ],
  };
  draft.chapter.shots = [
    {
      id: "sh01",
      fromWord: 0,
      toWord: 1,
      recipe: "talking-card",
      title: "雨夜",
      startFrame: 0,
      durationInFrames: 30,
    },
  ];

  const update = await createScenesNode(agent.deps)({
    abortReason: null,
    specDraft: draft,
    budget: initialBudget(),
  } as unknown as AgentStateType);

  assert.equal(update.abortReason ?? null, null, "不能把纯文字一次失败升级成整条会话 abort");
  assert.equal(model.callsFor("FreeformSceneDraft"), 2, "第一次纯文字被拒后要带 feedback 重试一次");
  const scene = update.specDraft?.chapter.shots?.[0]?.scene;
  assert.ok(scene?.layers.some((layer) => layer.kind === "shape"), "重试后的画面必须有视觉锚点");
});

test("scenes 节点：锚点太晚不 abort，带具体错误让模型只重画失败镜头", async () => {
  const model = new FakeChatModel({
    FreeformSceneDraft: (_request, index) => ({
      shots: [
        {
          shotId: "sh01",
          layers: [
            {
              region: [0.08, 0.16, 0.84, 0.2],
              kind: "text",
              text: index === 0 ? "锚点太晚" : "锚点提前",
              size: "title",
              motion: { preset: "fade" },
            },
            {
              region: [0.12, 0.42, 0.5, 0.3],
              kind: "shape",
              shape: "rect",
              fill: "accent",
              motion: { preset: "rise", atWord: index === 0 ? 1 : 0 },
            },
          ],
        },
      ],
    }),
  });
  const agent = createAgent({
    model,
    ledger: new MockLedger({ initialBalance: 1000 }),
    assetDir: makeTempAssetDir("scenes-anchor-repair-"),
  });
  const draft = createSpecDraft({
    id: "sp_scene_anchor_repair",
    title: "锚点修复",
    text: "雨夜",
    splitSegments: [{ id: "s001", text: "雨夜", pauseKind: "none", pauseAfterMs: 0 }],
  });
  draft.chapter.measurement = {
    asset: { id: `sha256:${"0".repeat(64)}`, uri: "", sampleRate: 32_000, durationSamples: 32_000 },
    words: [
      { t: "雨", segId: "s001", startSample: 0, endSample: 16_000 },
      { t: "夜", segId: "s001", startSample: 16_000, endSample: 32_000 },
    ],
  };
  draft.chapter.shots = [
    {
      id: "sh01",
      fromWord: 0,
      toWord: 1,
      recipe: "talking-card",
      title: "雨夜",
      startFrame: 0,
      durationInFrames: 30,
    },
  ];

  const update = await createScenesNode(agent.deps)({
    abortReason: null,
    specDraft: draft,
    budget: initialBudget(),
  } as unknown as AgentStateType);

  assert.equal(update.abortReason ?? null, null);
  assert.equal(model.callsFor("FreeformSceneDraft"), 2, "锚点迟到后要带错误重画");
  assert.match(
    String(model.calls.at(-1)?.messages.at(-1)?.content ?? ""),
    /SCENE_ANCHOR_LATE|20%/u,
    "重画 prompt 必须带上具体校验错误",
  );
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
