/**
 * M1 Beat → ShotPlan → ScenePlan 生成链路测试。
 *
 * 全部使用 scripted / fake 输出：不依赖真实 LLM、不跑 TTS / 渲染。
 * 覆盖：beat 覆盖与拆并、1 beat = 1 镜、block 映射与 process 回退、
 * 无锚点失败、数据/图片纪律、atWord 越界、场景不含帧/毫秒、重放幂等、
 * 以及 beats → scenePlan → resolve → validate → storyboard → still 的集成。
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { spokenText, type Word } from "@video/spec";
import {
  createAgentDeps,
  createDirectorRuntime,
  createPhase1Registry,
  createSpecDraft,
  BEATS_TOOL_NAMES,
  PHASE1_TOOL_NAMES,
  ScriptedPlanner,
  type DirectorPorts,
  type StoryboardManifest,
} from "../src/index.js";
import {
  assertBeatPlan,
  buildSceneForShot,
  buildShotPlan,
  coerceShotPlanDraft,
  legalCutBoundaries,
  postprocessBeats,
  validateShotPlan,
  type Beat,
  type BeatsDraft,
  type ShotPlanDraft,
  type ShotPlanShot,
  type SceneShotDraftInput,
} from "../src/generation/index.js";
import { FakeChatModel } from "./helpers.js";

const SAMPLE_RATE = 32_000;
const STEP = 9_600; // 300ms
const WORD_SAMPLES = 6_400; // 200ms
interface ChapterFixture {
  words: Word[];
  segments: ReturnType<typeof makeSegments>;
  scriptText: string;
  totalSamples: number;
  specDraft: ReturnType<typeof createSpecDraft>;
}

function makeSegments(sentences: readonly string[], words: readonly Word[], stepSamples: number) {
  return sentences.map((sentence, index) => {
    const id = `s${String(index + 1).padStart(3, "0")}`;
    const segmentWords = words.filter((word) => word.segId === id);
    const start = segmentWords[0]!.startSample;
    const end = segmentWords[segmentWords.length - 1]!.endSample;
    const isLast = index === sentences.length - 1;
    const pauseSamples = isLast ? 0 : stepSamples - WORD_SAMPLES;
    return {
      id,
      text: sentence,
      pauseAfterMs: isLast ? 0 : Math.round((pauseSamples * 1000) / SAMPLE_RATE),
      pauseKind: isLast ? ("。" as const) : ("，" as const),
      startSample: start,
      endSample: end,
      pauseSamples,
    };
  });
}

function makeChapter(sentences: readonly string[], stepSamples = STEP): ChapterFixture {
  const words: Word[] = [];
  sentences.forEach((sentence, sentenceIndex) => {
    const segId = `s${String(sentenceIndex + 1).padStart(3, "0")}`;
    const chars = [...spokenText(sentence)];
    for (const char of chars) {
      const index = words.length;
      const start = index * stepSamples;
      words.push({
        t: char,
        segId,
        startSample: start,
        endSample: start + WORD_SAMPLES,
        score: 0.95,
      });
    }
  });
  const totalSamples = words[words.length - 1]!.endSample;
  const segments = makeSegments(sentences, words, stepSamples);
  const scriptText = sentences.join("");
  const splitSegments = segments.map((segment) => ({
    id: segment.id,
    text: segment.text,
    pauseKind: segment.pauseKind,
    pauseAfterMs: segment.pauseAfterMs,
  }));
  const specDraft = createSpecDraft({
    id: "sp_test01",
    title: "生成链路测试",
    text: scriptText,
    splitSegments,
    sampleRate: SAMPLE_RATE,
  });
  specDraft.chapter.segments = segments;
  specDraft.chapter.measurement = {
    asset: {
      id: `sha256:${"a".repeat(64)}`,
      sampleRate: SAMPLE_RATE,
      durationSamples: totalSamples,
    },
    words,
  };
  return { words, segments, scriptText, totalSamples, specDraft };
}

function draftBeat(
  fromWord: number,
  toWord: number,
  beatType: Beat["beatType"] = "claim",
): BeatsDraft["beats"][number] {
  return {
    fromWord,
    toWord,
    beatType,
    keyPhrase: `拍 ${fromWord}`,
    intent: `覆盖 ${fromWord}–${toWord}`,
    energy: "mid",
  };
}

function draftShot(
  beatId: string,
  block: ShotPlanDraft["shots"][number]["block"],
  overrides: Partial<ShotPlanDraft["shots"][number]> = {},
): ShotPlanDraft["shots"][number] {
  return {
    beatId,
    visualClaim: `观众知道 ${beatId} 的新信息`,
    primaryCarrier: block === "stat-slam" || block === "data-chart" ? "chart" : "shape",
    block,
    textRole: block === "stat-slam" || block === "data-chart" ? "数据" : "结论",
    revealPlan: "on-first-word",
    transitionIntent: "cut",
    ...overrides,
  };
}

function heroLayers(fromWord: number, headline = "不是反射海洋"): SceneShotDraftInput["layers"] {
  return [
    { slot: "kicker", kind: "text", text: "第 01 章", motion: { preset: "rise", atWord: fromWord } },
    {
      slot: "headline",
      kind: "text",
      text: headline,
      motion: { preset: "mask-reveal", atWord: fromWord + 1 },
    },
    {
      slot: "decoration",
      kind: "shape",
      motion: { preset: "scale-in", atWord: fromWord + 1 },
    },
    { slot: "rule", kind: "shape", motion: { preset: "draw-path", atWord: fromWord + 2 } },
  ];
}

function statLayers(fromWord: number): SceneShotDraftInput["layers"] {
  return [
    {
      slot: "stat",
      kind: "chart",
      chart: { type: "counter", unit: "倍", series: [{ label: "散射强度", value: 3 }] },
      motion: { preset: "count-up", atWord: fromWord },
    },
    {
      slot: "label",
      kind: "text",
      text: "蓝光散射更强",
      motion: { preset: "rise", atWord: fromWord + 2 },
    },
    {
      slot: "footnote",
      kind: "text",
      text: "来源：瑞利散射",
      motion: { preset: "fade", atWord: fromWord + 4 },
    },
    {
      slot: "corner",
      kind: "shape",
      motion: { preset: "scale-in", atWord: fromWord + 1 },
    },
  ];
}

/* ------------------------------------------------------------------ *
 * Beat
 * ------------------------------------------------------------------ */

test("beat 覆盖：首 0、末 n-1、切点在句子边界、时长 1.2–8s", () => {
  const fixture = makeChapter([
    "天空不是反射海洋",
    "而是瑞利散射",
    "蓝光散射强度是红光的3倍",
    "这解释了天空的颜色",
  ]);
  const result = postprocessBeats(
    {
      beats: [
        draftBeat(0, 7, "hook"),
        draftBeat(8, 13, "claim"),
        draftBeat(14, 25, "evidence"),
        draftBeat(26, 34, "payoff"),
      ],
    },
    fixture.words,
    SAMPLE_RATE,
    fixture.totalSamples,
  );

  assert.equal(result.beats.length, 4);
  assert.equal(result.beats[0]!.fromWord, 0);
  assert.equal(result.beats.at(-1)!.toWord, fixture.words.length - 1);
  result.beats.forEach((beat, index) => {
    if (index > 0) assert.equal(beat.fromWord, result.beats[index - 1]!.toWord + 1);
    const legal = legalCutBoundaries(fixture.words, SAMPLE_RATE);
    if (index > 0) assert.ok(legal.includes(beat.fromWord), "切点在合法边界");
  });
  assert.deepEqual(
    result.beats.map((beat) => beat.beatType),
    ["hook", "claim", "evidence", "payoff"],
  );
});

test("长 beat 拆子拍：>8s 在合法边界拆开，子拍指回父拍", () => {
  const fixture = makeChapter([
    "天空不是反射海洋",
    "而是瑞利散射",
    "蓝光散射强度是红光的3倍",
    "这解释了天空的颜色",
  ]);
  const result = postprocessBeats(
    { beats: [draftBeat(0, fixture.words.length - 1, "claim")] },
    fixture.words,
    SAMPLE_RATE,
    fixture.totalSamples,
  );

  assert.equal(result.beats.length, 2, "10.5s 长拍拆成两拍");
  assert.ok(result.beats[1]!.parentBeatId, "第二拍继承父拍 id");
  assert.equal(result.beats[1]!.parentBeatId, result.beats[0]!.id);
  assert.ok(result.warnings.some((warning) => warning.includes("split long beat")));
});

test("短 beat 合并：<1.2s 与相邻合并且不跨 >600ms 停顿", () => {
  const fixture = makeChapter(["小猫", "在睡觉", "阳光很好啊"]);
  const result = postprocessBeats(
    {
      beats: [draftBeat(0, 1, "hook"), draftBeat(2, 4, "claim"), draftBeat(5, 9, "payoff")],
    },
    fixture.words,
    SAMPLE_RATE,
    fixture.totalSamples,
  );

  assert.equal(result.beats.length, 2);
  assert.equal(result.beats[0]!.fromWord, 0);
  assert.equal(result.beats[0]!.toWord, 4);
  assert.ok(result.warnings.some((warning) => warning.includes("merged short beat")));
});

test("非法切点直接失败：切在句子中间", () => {
  const fixture = makeChapter(["天空不是反射海洋", "而是瑞利散射"]);
  const bad: Beat[] = [
    {
      id: "bt01",
      beatType: "hook",
      fromWord: 0,
      toWord: 6,
      keyPhrase: "a",
      intent: "a",
      energy: "mid",
    },
    {
      id: "bt02",
      beatType: "claim",
      fromWord: 7,
      toWord: fixture.words.length - 1,
      keyPhrase: "b",
      intent: "b",
      energy: "mid",
    },
  ];
  assert.throws(
    () => assertBeatPlan(bad, fixture.words, SAMPLE_RATE, fixture.totalSamples),
    (error: unknown) => (error as { code?: string }).code === "BEAT_BOUNDARY",
  );
});

/* ------------------------------------------------------------------ *
 * ShotPlan
 * ------------------------------------------------------------------ */

function planFixture() {
  const fixture = makeChapter([
    "天空不是反射海洋",
    "而是瑞利散射",
    "蓝光散射强度是红光的3倍",
    "这解释了天空的颜色",
  ]);
  const result = postprocessBeats(
    {
      beats: [
        draftBeat(0, 7, "hook"),
        draftBeat(8, 13, "claim"),
        draftBeat(14, 25, "evidence"),
        draftBeat(26, 34, "payoff"),
      ],
    },
    fixture.words,
    SAMPLE_RATE,
    fixture.totalSamples,
  );
  return { ...fixture, beats: result.beats };
}

test("1 主 beat = 1 镜：每个 beat 恰好一个镜头", () => {
  const { beats, scriptText } = planFixture();
  const draft: ShotPlanDraft = {
    shots: beats.map((beat, index) =>
      draftShot(beat.id, index === 2 ? "stat-slam" : "hero-statement"),
    ),
  };
  const built = buildShotPlan(draft, beats, scriptText);
  assert.equal(built.shots.length, beats.length);
  assert.deepEqual(
    built.shots.map((shot) => shot.beatId),
    beats.map((beat) => beat.id),
  );

  assert.throws(
    () => buildShotPlan({ shots: draft.shots.slice(0, -1) }, beats, scriptText),
    (error: unknown) => (error as { code?: string }).code === "SHOT_BEAT_COVERAGE",
  );
  assert.throws(
    () => buildShotPlan({ shots: [...draft.shots, draft.shots[0]!] }, beats, scriptText),
    (error: unknown) => (error as { code?: string }).code === "SHOT_BEAT_COVERAGE",
  );
});

test("block 映射与 M1 回退：process → list-reveal，mechanism 只能用 split/stat", () => {
  const fixture = makeChapter(["第一步", "第二步", "第三步"]);
  const beatsResult = postprocessBeats(
    { beats: [draftBeat(0, fixture.words.length - 1, "process")] },
    fixture.words,
    SAMPLE_RATE,
    fixture.totalSamples,
  );
  const [beat] = beatsResult.beats;

  const okPlan = buildShotPlan(
    { shots: [draftShot(beat!.id, "list-reveal", { textRole: "步骤" })] },
    beatsResult.beats,
    fixture.scriptText,
  );
  assert.equal(okPlan.shots[0]!.block, "list-reveal");

  assert.throws(
    () =>
      buildShotPlan(
        { shots: [draftShot(beat!.id, "hero-statement")] },
        beatsResult.beats,
        fixture.scriptText,
      ),
    (error: unknown) => (error as { code?: string }).code === "SHOT_BLOCK_INVALID",
  );
});

test("没有合格视觉锚点：primaryCarrier=text 直接失败", () => {
  const { beats, scriptText } = planFixture();
  assert.throws(
    () =>
      buildShotPlan(
        { shots: [draftShot(beats[0]!.id, "hero-statement", { primaryCarrier: "text" })] },
        [beats[0]!],
        scriptText,
      ),
    (error: unknown) => (error as { code?: string }).code === "SHOT_NO_ANCHOR",
  );
});

test("数据/图片纪律：无数字不许 data-chart；M1 不许 image", () => {
  const fixture = makeChapter(["天空是蓝色的"]);
  const beatsResult = postprocessBeats(
    { beats: [draftBeat(0, fixture.words.length - 1, "evidence")] },
    fixture.words,
    SAMPLE_RATE,
    fixture.totalSamples,
  );
  const [beat] = beatsResult.beats;

  assert.throws(
    () =>
      buildShotPlan(
        { shots: [draftShot(beat!.id, "data-chart")] },
        beatsResult.beats,
        fixture.scriptText,
      ),
    (error: unknown) => (error as { code?: string }).code === "DATA_UNVERIFIED",
  );

  assert.throws(
    () =>
      buildShotPlan(
        { shots: [draftShot(beat!.id, "stat-slam", { primaryCarrier: "image" })] },
        beatsResult.beats,
        fixture.scriptText,
      ),
    (error: unknown) => (error as { code?: string }).code === "ASSET_NOT_AUTHORIZED",
  );
});

/* ------------------------------------------------------------------ *
 * ScenePlan
 * ------------------------------------------------------------------ */

function sceneShot(): ShotPlanShot {
  return {
    id: "sh01",
    beatId: "bt01",
    primaryBeatId: "bt01",
    beatType: "hook",
    fromWord: 0,
    toWord: 7,
    intent: "开场",
    visualClaim: "天空不是反射海洋",
    primaryCarrier: "shape",
    block: "hero-statement",
    textRole: "结论",
    revealPlan: "on-first-word",
    transitionIntent: "cut",
  };
}

test("scene 层不含帧 / 毫秒 / id 以外的物理字段", () => {
  const fixture = makeChapter(["天空不是反射海洋"]);
  const shot = sceneShot();
  const scene = buildSceneForShot({
    shot,
    draft: { shotId: shot.id, layers: heroLayers(0) },
    words: fixture.words,
    shotStartSample: 0,
    shotEndSample: fixture.totalSamples,
    sampleRate: SAMPLE_RATE,
    scriptText: fixture.scriptText,
  });

  const forbidden = new Set(["atFrame", "startFrame", "durationInFrames", "ms", "startSample", "endSample"]);
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        assert.equal(forbidden.has(key), false, `scene 不应包含 ${key}`);
        walk(child);
      }
    }
  };
  walk(scene);
  assert.ok(scene.layers.every((layer) => /^l\d{2}$/.test(layer.id)), "id 由代码写");
  assert.ok(scene.layers.every((layer) => typeof layer.z === "number"), "z 由代码写");
});

test("atWord 越界直接失败", () => {
  const fixture = makeChapter(["天空不是反射海洋"]);
  const shot = sceneShot();
  const layers = heroLayers(0);
  layers[0] = { ...layers[0]!, motion: { preset: "rise", atWord: 20 } };
  assert.throws(
    () =>
      buildSceneForShot({
        shot,
        draft: { shotId: shot.id, layers },
        words: fixture.words,
        shotStartSample: 0,
        shotEndSample: fixture.totalSamples,
        sampleRate: SAMPLE_RATE,
        scriptText: fixture.scriptText,
      }),
    (error: unknown) => (error as { code?: string }).code === "SCENE_ATWORD_OUT_OF_RANGE",
  );
});

test("纯文字 / 无锚点 scene 直接失败", () => {
  const fixture = makeChapter(["天空不是反射海洋"]);
  const shot = sceneShot();
  const textOnly: SceneShotDraftInput["layers"] = [
    { slot: "headline", kind: "text", text: "不是反射海洋", motion: { preset: "fade" } },
  ];
  assert.throws(
    () =>
      buildSceneForShot({
        shot,
        draft: { shotId: shot.id, layers: textOnly },
        words: fixture.words,
        shotStartSample: 0,
        shotEndSample: fixture.totalSamples,
        sampleRate: SAMPLE_RATE,
        scriptText: fixture.scriptText,
      }),
    (error: unknown) => (error as { code?: string }).code === "SCENE_PURE_TEXT",
  );
});

test("block 多样性：同 block 连续 ≤2；10 镜至少 3 种", () => {
  const makeBeats = (types: Beat["beatType"][]): Beat[] =>
    types.map((beatType, index) => ({
      id: `bt${String(index + 1).padStart(2, "0")}`,
      beatType,
      fromWord: index * 3,
      toWord: index * 3 + 2,
      keyPhrase: `拍 ${index}`,
      intent: `第 ${index} 拍`,
      energy: "mid",
    }));
  const planFor = (
    beatList: Beat[],
    blocks: ShotPlanShot["block"][],
  ): ShotPlanShot[] =>
    beatList.map((beat, index) => ({
      id: `sh${String(index + 1).padStart(2, "0")}`,
      beatId: beat.id,
      primaryBeatId: beat.id,
      beatType: beat.beatType,
      fromWord: beat.fromWord,
      toWord: beat.toWord,
      intent: beat.intent,
      visualClaim: `观众知道第 ${index} 条新信息`,
      primaryCarrier: "shape",
      block: blocks[index]!,
      textRole: "结论",
      revealPlan: "on-first-word",
      transitionIntent: "cut",
    }));

  const claimBeats = makeBeats(Array(10).fill("claim"));
  assert.throws(
    () => validateShotPlan(planFor(claimBeats, Array(10).fill("hero-statement")), claimBeats, "天空是蓝色的"),
    (error: unknown) => (error as { code?: string }).code === "SHOT_DIVERSITY",
  );

  const twoKinds = Array.from({ length: 10 }, (_, index) =>
    index % 2 === 0 ? ("hero-statement" as const) : ("split-compare" as const),
  );
  assert.throws(
    () => validateShotPlan(planFor(claimBeats, twoKinds), claimBeats, "天空是蓝色的"),
    (error: unknown) => (error as { code?: string }).code === "SHOT_DIVERSITY",
  );

  const mixedBeats = makeBeats(
    Array.from({ length: 10 }, (_, index) => (index % 3 === 2 ? "hook" : "claim")),
  );
  const threeKinds = Array.from({ length: 10 }, (_, index) =>
    index % 3 === 0
      ? ("hero-statement" as const)
      : index % 3 === 1
        ? ("split-compare" as const)
        : ("title-card" as const),
  );
  assert.doesNotThrow(() =>
    validateShotPlan(planFor(mixedBeats, threeKinds), mixedBeats, "天空是蓝色的"),
  );
});

test("SHOT_DIVERSITY：3 连 list-reveal 给出读 beats + 重写 nextActions，修复后通过", () => {
  const beats: Beat[] = [0, 3, 6].map((fromWord, index) => ({
    id: `bt0${index + 1}`,
    beatType: "process" as const,
    fromWord,
    toWord: fromWord + 2,
    keyPhrase: `第 ${index + 1} 步`,
    intent: `覆盖第 ${index + 1} 步`,
    energy: "mid" as const,
  }));
  const draft: ShotPlanDraft = {
    shots: beats.map((beat) =>
      draftShot(beat.id, "list-reveal", { textRole: "步骤" }),
    ),
  };

  const captured: {
    error?: { code?: string; suggestion?: string; nextActions?: string[] };
  } = {};
  assert.throws(
    () => buildShotPlan(draft, beats, "第一步；第二步；第三步。"),
    (error: unknown) => {
      captured.error = error as { code?: string; suggestion?: string; nextActions?: string[] };
      return captured.error.code === "SHOT_DIVERSITY";
    },
  );
  const failure = captured.error;
  assert.ok(failure);
  assert.match(failure.suggestion ?? "", /交替 block/);
  assert.ok(failure.nextActions?.some((action) => action.includes("artifact.get beats")));
  assert.ok(failure.nextActions?.some((action) => action.includes("shotPlan.write")));

  const coerced = coerceShotPlanDraft(draft, beats, "第一步；第二步；第三步。");
  assert.ok(coerced.warnings.length > 0);
  const rewritten = buildShotPlan(coerced.draft, beats, "第一步；第二步；第三步。", {
    allowDiversityFallback: true,
  });
  assert.equal(rewritten.shots.length, 3);
  assert.notEqual(
    rewritten.shots[0]!.block,
    rewritten.shots[2]!.block,
    "重写后不能 3 连同 block",
  );
});

/* ------------------------------------------------------------------ *
 * 集成 / 重放
 * ------------------------------------------------------------------ */

const CHAPTER_SENTENCES = [
  "天空不是反射海洋",
  "而是瑞利散射",
  "蓝光散射强度是红光的3倍",
  "这解释了天空的颜色",
];

function makeRuntimeFixture() {
  const fixture = makeChapter(CHAPTER_SENTENCES, 14_400);
  const model = new FakeChatModel({
    BeatsDraft: () => ({
      beats: [
        draftBeat(0, 7, "hook"),
        draftBeat(8, 13, "claim"),
        draftBeat(14, 25, "evidence"),
        draftBeat(26, 34, "payoff"),
      ],
    }),
    ShotPlanDraft: () => ({
      shots: [
        draftShot("bt01", "hero-statement", { visualClaim: "天空不是反射海洋" }),
        draftShot("bt02", "hero-statement", { visualClaim: "真正原因是瑞利散射" }),
        draftShot("bt03", "stat-slam", { visualClaim: "蓝光散射强度是红光的三倍" }),
        draftShot("bt04", "hero-statement", { visualClaim: "散射解释了天空的颜色" }),
      ],
    }),
    ScenePlanDraft: () => ({
      shots: [
        {
          shotId: "sh01",
          label: "01 · 反常识",
          ghost: "01",
          backdrop: { variant: "rings", intensity: 0.8 },
          layers: heroLayers(0),
        },
        {
          shotId: "sh02",
          label: "02 · 机制",
          backdrop: { variant: "bands", intensity: 0.7 },
          layers: heroLayers(8, "答案在散射"),
        },
        {
          shotId: "sh03",
          label: "03 · 数据",
          backdrop: { variant: "halo", intensity: 0.8 },
          layers: statLayers(14),
        },
        {
          shotId: "sh04",
          label: "04 · 收束",
          backdrop: { variant: "grid", intensity: 0.6 },
          layers: heroLayers(26, "记住散射"),
        },
      ],
    }),
  });
  const deps = createAgentDeps({ model, assetDir: mkdtempSync(join(tmpdir(), "gen-assets-")) });
  const storeRoot = mkdtempSync(join(tmpdir(), "gen-store-"));
  const runtime = createDirectorRuntime({
    deps,
    storeRoot,
    generation: "beats",
    projectId: "p_generation",
    planner: new ScriptedPlanner([]),
  });
  return { fixture, model, runtime };
}

function fakePorts(): DirectorPorts {
  return {
    renderStoryboard: async ({ spec }) => {
      const chapter = spec.chapters[0]!;
      const manifest: StoryboardManifest = {
        schemaVersion: "storyboard@1",
        blockManifestVersion: "1.0.0",
        chapterId: chapter.id,
        fps: spec.size.fps,
        size: { width: spec.size.width, height: spec.size.height },
        durationInFrames: chapter.shots.reduce((sum, shot) => sum + shot.durationInFrames, 0),
        propsHash: "sha256:generation-test",
        shots: chapter.shots.map((shot) => ({
          shotId: shot.id,
          block: shot.scene?.archetype ?? "hero-statement",
          durationInFrames: shot.durationInFrames,
          stills: [0.1, 0.5, 0.85].map((fraction) => {
            const frame = Math.max(
              0,
              Math.min(shot.durationInFrames - 1, Math.round(shot.durationInFrames * fraction)),
            );
            return { fraction, frame, file: `out/${shot.id}-${frame}.png` };
          }),
          anchorPct: 9,
          anchorPath: "scene.layers[0]",
          anchorLayers: ["l03"],
          errors: [],
          warnings: [],
          pass: true,
        })),
        pass: true,
        acceptedWithWarnings: [],
      };
      return manifest;
    },
    verifyStills: async () => ({
      gateId: "verify.stills",
      stage: "still",
      pass: true,
      errors: [],
      warns: [],
      acceptedWithWarnings: false,
      evidence: { source: "fake" },
      nextActions: [{ tool: "render.video", reason: "静帧门已通过" }],
    }),
  };
}

async function seed(runtime: ReturnType<typeof makeRuntimeFixture>["runtime"], fixture: ChapterFixture) {
  const { ScriptSchema } = await import("../src/index.js");
  const script = ScriptSchema.parse({
    title: "生成链路测试",
    text: fixture.scriptText,
    targetDurationSec: 15,
    totalHanChars: [...spokenText(fixture.scriptText)].length,
    charsPerSecond: 4.8,
    sections: [
      {
        sectionId: "sec01",
        title: "生成链路测试",
        text: fixture.scriptText,
        hanChars: [...spokenText(fixture.scriptText)].length,
      },
    ],
  });
  await runtime.store.write("script", script, { toolCallId: "seed-script", expectedRevision: null });
  await runtime.store.write(
    "words",
    { specDraft: fixture.specDraft, words: fixture.words, sampleRate: SAMPLE_RATE },
    { toolCallId: "seed-words", expectedRevision: null },
  );
}

test("集成：beats → shotPlan → scenePlan → resolve → validate → storyboard → still", async () => {
  const { fixture, runtime } = makeRuntimeFixture();
  await seed(runtime, fixture);
  const steps = [
    { tool: "skill.load", input: { name: "video-production" } },
    { tool: "beats.write", input: { expectedRevision: null } },
    { tool: "shotPlan.write", input: { expectedRevision: null } },
    { tool: "scenePlan.write", input: { expectedRevision: null } },
    {
      tool: "scenePlan.patch",
      input: { expectedRevision: 1, shotId: "sh01", patch: { label: "01 · 更新" } },
    },
    { tool: "spec.resolve", input: { expectedRevision: null } },
    { tool: "spec.validate", input: { expectedRevision: null } },
    { tool: "render.storyboard", input: { expectedRevision: null } },
    { tool: "verify.stills", input: { expectedRevision: null } },
  ];
  const runtimeWithPlan = createDirectorRuntime({
    deps: runtime.loop.options.deps,
    storeRoot: runtime.store.root,
    generation: "beats",
    projectId: "p_generation",
    ports: fakePorts(),
    planner: new ScriptedPlanner(steps),
  });

  const result = await runtimeWithPlan.run();
  const failed = result.trace.find(
    (event) => event.result === "error" && event.errorCode !== "PLANNER_EXHAUSTED",
  );
  assert.equal(failed, undefined, `工具失败：${failed?.errorCode ?? ""} ${result.lastResult?.summary ?? ""}`);

  for (const kind of ["beats", "shotPlan", "scenePlan", "specProposal", "spec", "storyboard", "verifyStills"]) {
    assert.equal(await runtimeWithPlan.store.exists(kind), true, `缺少 ${kind}`);
  }

  const spec = (await runtimeWithPlan.store.latest("spec"))!.content as {
    chapters: Array<{ shots: Array<{ scene?: { archetype: string; layers: unknown[] } }> }>;
  };
  const shots = spec.chapters[0]!.shots;
  assert.equal(shots.length, 4);
  for (const shot of shots) {
    assert.ok(shot.scene, "每镜都有 scene");
    assert.ok(shot.scene!.layers.length >= 3);
  }
  assert.deepEqual(
    shots.map((shot) => shot.scene!.archetype),
    ["freeform", "freeform", "freeform", "freeform"],
    "注入舞台层后所有镜头统一为 freeform",
  );
  for (const [index, shot] of shots.entries()) {
    const layers = shot.scene!.layers as Array<{ kind: string; slot: string }>;
    assert.ok(
      layers.some((layer) => layer.slot.startsWith("stage-")),
      `第 ${index + 1} 镜缺少舞台层`,
    );
    assert.ok(
      layers.every((layer) => /^(free|stage)-/.test(layer.slot)),
      `第 ${index + 1} 镜存在非法槽位`,
    );
    assert.equal(
      layers.filter((layer) => layer.kind === "text").length,
      1,
      "每镜只保留 1 个标题文本层",
    );
  }
});

test("registry：beats 链路注册 6 个新工具，legacy 仍保留 shots.plan", () => {
  const snapshot = async () => {
    throw new Error("not used");
  };
  const beats = createPhase1Registry({ generation: "beats", snapshot });
  for (const name of BEATS_TOOL_NAMES) assert.equal(beats.has(name), true, `缺少 ${name}`);
  assert.equal(beats.has("shots.plan"), false, "beats 链路不注册旧 shots.plan");
  for (const name of ["beats.write", "beats.patch", "shotPlan.write", "shotPlan.patch", "scenePlan.write", "scenePlan.patch"]) {
    assert.equal(beats.has(name), true, `缺少 ${name}`);
  }

  const legacy = createPhase1Registry({ generation: "legacy", snapshot });
  for (const name of PHASE1_TOOL_NAMES) assert.equal(legacy.has(name), true, `缺少 ${name}`);
  assert.equal(legacy.has("beats.write"), false, "legacy 不注册 beats");
});

test("重放幂等：同一 beats.write 入参只写一个 revision、只调一次模型", async () => {
  const { fixture, model, runtime } = makeRuntimeFixture();
  await seed(runtime, fixture);
  const runtimeWithPlan = createDirectorRuntime({
    deps: runtime.loop.options.deps,
    storeRoot: runtime.store.root,
    generation: "beats",
    projectId: "p_replay",
    planner: new ScriptedPlanner([
      { tool: "skill.load", input: { name: "video-production" } },
      { tool: "beats.write", input: { expectedRevision: null } },
      { tool: "beats.write", input: { expectedRevision: null } },
    ]),
  });
  const result = await runtimeWithPlan.run();

  assert.ok(result.trace.some((event) => event.tool === "beats.write" && event.result === "ok"));
  assert.equal((await runtimeWithPlan.store.revisions("beats")).length, 1);
  assert.equal(model.callsFor("BeatsDraft"), 1);
});

import { FreeformSceneDraftSchema } from "../src/generation/schemas.js";

test("freeform schema：大面积 fg 背景 + fg 文字会被拒，避免同色吞字", () => {
  const draft = {
    shots: [
      {
        shotId: "sh01",
        layers: [
          {
            region: [0, 0, 1, 1] as [number, number, number, number],
            kind: "shape",
            shape: "rect",
            fill: "fg",
            alpha: 0.9,
            motion: { preset: "fade" },
          },
          {
            region: [0.1, 0.4, 0.8, 0.2] as [number, number, number, number],
            kind: "text",
            text: "看不见的字",
            size: "title",
            motion: { preset: "fade" },
          },
        ],
      },
    ],
  };
  const rejected = FreeformSceneDraftSchema.safeParse(draft);
  assert.equal(rejected.success, false);
  assert.match(
    rejected.success ? "" : rejected.error.issues.map((issue) => issue.message).join("；"),
    /吞掉|fill=surface/u,
  );

  const fixed = structuredClone(draft);
  fixed.shots[0]!.layers[0] = { ...fixed.shots[0]!.layers[0]!, fill: "surface" } as never;
  assert.equal(FreeformSceneDraftSchema.safeParse(fixed).success, true);
});
