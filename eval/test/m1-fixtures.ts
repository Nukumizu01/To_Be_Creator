/**
 * M1 测试夹具：从 stub 生成合法 Spec，再补 scene / beatType / block。
 *
 * 只用于 eval 自己的测试；不读 packages/spec/fixtures，也不写 cases/。
 */

import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  BEAT_TYPES,
  parseSpec,
  videoTotalFrames,
  type VideoSpec,
} from "@video/spec";
import { produceStub } from "../src/producer/stub.js";
import type { GoldenCase } from "../src/types.js";
import type {
  M1Block,
  StoryboardManifest,
  TraceEvent,
  VerifyStillsReport,
} from "../src/m1/types.js";

const FIXTURE_CASE: GoldenCase = {
  id: "tech-01",
  domain: "tech",
  title: "M1 测试夹具",
  input: "为什么天空是蓝色的",
  brief: {
    targetSeconds: 70,
    audience: "测试",
    tone: "科普",
    aspect: "9:16",
    voice: "vp_firefly",
  },
  expect: { chapters: { min: 1, max: 1 }, durationSec: { min: 60, max: 90 } },
  human: {
    ratedAt: "2026-12-05",
    rater: "fixture",
    scores: { topic: 4, motion: 4, texture: 4, style: 4, creativity: 4, layout: 4 },
    note: "fixture",
  },
  seed: 20261205,
};

const BLOCKS: M1Block[] = [
  "hero-statement",
  "stat-slam",
  "split-compare",
  "list-reveal",
  "data-chart",
  "title-card",
];

const PROPS_HASH = "fixture-props-hash-0001";

export function buildM1Spec(): VideoSpec {
  const spec = structuredClone(produceStub(FIXTURE_CASE).spec);
  let index = 0;
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      const block = BLOCKS[index % BLOCKS.length]!;
      const title = [...(shot.title ?? "标题")].slice(0, 20).join("");
      shot.scene = {
        archetype: block,
        layers: [
          {
            id: "l01",
            slot: "anchor",
            kind: "shape",
            shape: "ring",
            region: [0.1, 0.1, 0.35, 0.35],
            motion: { preset: "scale-in", atWord: shot.fromWord },
          },
          {
            id: "l02",
            slot: "headline",
            kind: "text",
            text: title,
            size: "hero",
            region: [0.1, 0.55, 0.8, 0.25],
            motion: { preset: "rise", atWord: shot.fromWord },
          },
        ],
      };
      shot.beatType = BEAT_TYPES[index % BEAT_TYPES.length]!;
      shot.visualClaim = `夹具第 ${index + 1} 镜的视觉主张`;
      shot.textRole = "结论";
      index += 1;
    }
  }
  return parseSpec(spec);
}

export interface StoryboardOptions {
  /** 每隔 N 镜放一个 anchorPct=4.2 的不合格锚点；0 = 全部合格。 */
  anchorFailEvery?: number;
  propsHash?: string;
}

export function buildStoryboard(spec: VideoSpec, options: StoryboardOptions = {}): StoryboardManifest {
  const failEvery = options.anchorFailEvery ?? 0;
  let index = 0;
  const shots = spec.chapters.flatMap((chapter) =>
    chapter.shots.map((shot) => {
      const fail = failEvery > 0 && index % failEvery === 0;
      const anchorPct = fail ? 4.2 : 8.5;
      const stills = [0.1, 0.5, 0.85].map((fraction) => {
        const frame = Math.max(0, Math.min(shot.durationInFrames - 1, Math.round(shot.durationInFrames * fraction)));
        return { fraction, frame, file: `${shot.id}-f${String(frame).padStart(4, "0")}.png` };
      });
      index += 1;
      return {
        shotId: shot.id,
        block: shot.scene?.archetype ?? "missing",
        durationInFrames: shot.durationInFrames,
        stills,
        anchorPct,
        anchorPath: "layers[0]",
        anchorLayers: ["l01"],
        errors: [],
        warnings: [],
        pass: !fail,
      };
    }),
  );

  return {
    schemaVersion: "storyboard@1",
    blockManifestVersion: "kit-fixture",
    chapterId: spec.chapters[0]!.id,
    fps: spec.size.fps,
    size: { width: spec.size.width, height: spec.size.height },
    durationInFrames: videoTotalFrames(spec),
    propsHash: options.propsHash ?? PROPS_HASH,
    shots,
    pass: shots.every((shot) => shot.pass),
    acceptedWithWarnings: [],
  };
}

export interface VerifyOptions {
  textOnlyShots?: number;
  duplicateShots?: number;
  dataUnverifiedShots?: number;
  pass?: boolean;
  propsHash?: string;
}

export function buildVerifyReport(
  spec: VideoSpec,
  storyboard: StoryboardManifest,
  options: VerifyOptions = {},
): VerifyStillsReport {
  const shotCount = storyboard.shots.length;
  const failShots = options.pass === false ? 1 : 0;
  return {
    gateId: "verify.stills",
    stage: "still",
    pass: options.pass ?? true,
    metrics: {
      shotCount,
      stillCount: shotCount * 3,
      passShots: shotCount - failShots,
      failShots,
      errorCount: failShots,
      warnCount: 0,
      textOnlyShots: options.textOnlyShots ?? 0,
      noAnchorShots: 0,
      duplicateShots: options.duplicateShots ?? 0,
      lateRevealShots: 0,
      dataUnverifiedShots: options.dataUnverifiedShots ?? 0,
      overflowShots: 0,
      maxBlockRun: 1,
      blockKinds: new Set(storyboard.shots.map((shot) => shot.block)).size,
      anchorMinPct: 8.5,
      anchorP50Pct: 8.5,
    },
    evidence: {
      specId: spec.id,
      specRevision: spec.revision,
      chapterId: spec.chapters[0]!.id,
      manifestPropsHash: options.propsHash ?? storyboard.propsHash,
      expectedPropsHash: storyboard.propsHash,
      blockManifestVersion: "kit-fixture",
      shots: shotCount,
      stills: shotCount * 3,
      blockKinds: new Set(storyboard.shots.map((shot) => shot.block)).size,
      anchorMinPct: 8.5,
      maxBlockRun: 1,
    },
    acceptedWithWarnings: false,
  };
}

function cost(partial: Partial<TraceEvent["cost"]> = {}): TraceEvent["cost"] {
  return {
    llmCalls: 0,
    llmTokens: 0,
    gpuSeconds: 0,
    ttsSeconds: 0,
    frames: 0,
    wallMs: 0,
    ...partial,
  };
}

export interface TraceOptions {
  /** 第一次 verify.stills 的 passShots；默认 shots-1（至少 1 个失败）。 */
  firstPassShots?: number;
  /** patch 工具调用次数；默认 1。 */
  patchRounds?: number;
  videoRenderMs?: number;
  tokens?: number;
  /** 不生成 verify.stills 事件，用来测“首轮通过率不可用”。 */
  omitVerify?: boolean;
}

export function buildTrace(spec: VideoSpec, options: TraceOptions = {}): TraceEvent[] {
  const shotIds = spec.chapters.flatMap((chapter) => chapter.shots.map((shot) => shot.id));
  const shotCount = shotIds.length;
  const tokens = options.tokens ?? 4600;
  const firstPassShots = options.firstPassShots ?? Math.max(0, shotCount - 1);
  const patchRounds = options.patchRounds ?? 1;
  const events: TraceEvent[] = [
    {
      runId: "run_fixture",
      tool: "beats.write",
      result: "ok",
      cost: cost({ llmCalls: 1, llmTokens: Math.round(tokens * 0.26), wallMs: 3000 }),
      timestamp: "2026-12-05T00:00:00.000Z",
    },
    {
      runId: "run_fixture",
      tool: "shotPlan.write",
      result: "ok",
      cost: cost({ llmCalls: 1, llmTokens: Math.round(tokens * 0.35), wallMs: 3200 }),
      timestamp: "2026-12-05T00:00:03.000Z",
    },
    {
      runId: "run_fixture",
      tool: "scenePlan.write",
      result: "ok",
      cost: cost({ llmCalls: 1, llmTokens: Math.round(tokens * 0.39), wallMs: 3400 }),
      timestamp: "2026-12-05T00:00:06.000Z",
    },
    {
      runId: "run_fixture",
      tool: "render.storyboard",
      result: "ok",
      cost: cost({ gpuSeconds: 8, frames: shotCount * 3, wallMs: 9000 }),
      timestamp: "2026-12-05T00:00:10.000Z",
    },
  ];

  if (!options.omitVerify) {
    const failedShot = shotIds.find((_id, index) => index < shotCount - firstPassShots) ?? shotIds[0]!;
    events.push({
      runId: "run_fixture",
      tool: "verify.stills",
      result: "ok",
      gate: {
        gateId: "verify.stills",
        stage: "still",
        pass: firstPassShots >= shotCount,
        metrics: {
          shotCount,
          passShots: firstPassShots,
          failShots: shotCount - firstPassShots,
        },
        errors: firstPassShots >= shotCount ? [] : [{ shotId: failedShot, severity: "error" }],
        warns: [],
      },
      cost: cost({ gpuSeconds: 2, wallMs: 2200 }),
      timestamp: "2026-12-05T00:00:20.000Z",
    });
    for (let i = 0; i < patchRounds; i += 1) {
      events.push({
        runId: "run_fixture",
        tool: "scenePlan.patch",
        result: "ok",
        cost: cost({ llmCalls: 1, llmTokens: 300, wallMs: 1500 }),
        timestamp: `2026-12-05T00:00:${22 + i}.000Z`,
      });
    }
    events.push({
      runId: "run_fixture",
      tool: "verify.stills",
      result: "ok",
      gate: {
        gateId: "verify.stills",
        stage: "still",
        pass: true,
        metrics: { shotCount, passShots: shotCount, failShots: 0 },
        errors: [],
        warns: [],
      },
      cost: cost({ gpuSeconds: 2, wallMs: 2100 }),
      timestamp: "2026-12-05T00:00:30.000Z",
    });
  }

  events.push({
    runId: "run_fixture",
    tool: "render.video",
    result: "ok",
    cost: cost({
      gpuSeconds: 120,
      frames: videoTotalFrames(spec),
      wallMs: options.videoRenderMs ?? 220_000,
    }),
    timestamp: "2026-12-05T00:01:00.000Z",
  });

  return events;
}

export interface InputDirOverrides {
  spec?: unknown;
  storyboard?: unknown;
  verifyStills?: unknown;
  traceText?: string;
}

export function writeInputDir(dir: string, spec: VideoSpec, overrides: InputDirOverrides = {}): void {
  const storyboard = buildStoryboard(spec);
  const verify = buildVerifyReport(spec, storyboard);
  const trace = buildTrace(spec);

  writeFileSync(path.join(dir, "spec.json"), `${JSON.stringify(overrides.spec ?? spec, null, 2)}\n`, "utf8");
  writeFileSync(
    path.join(dir, "storyboard.json"),
    `${JSON.stringify(overrides.storyboard ?? storyboard, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    path.join(dir, "verify-stills.json"),
    `${JSON.stringify(overrides.verifyStills ?? verify, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    path.join(dir, "trace.jsonl"),
    overrides.traceText ?? `${trace.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
}
