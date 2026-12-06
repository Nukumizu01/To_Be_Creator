import assert from "node:assert/strict";
import { test } from "node:test";

import { buildM1Props, buildStoryboardManifest } from "@video/render";
import type { Props, ShotProps } from "@video/render";
import type {
  Scene as SpecScene,
  Shot as SpecShot,
  VideoSpec,
  Word as SpecWord,
} from "@video/spec";

import { verifyStills } from "../src/stills/gate";
import type {
  StoryboardManifestRecord,
  StoryboardShotRecord,
} from "../src/stills/types";

const SAMPLE_RATE = 32_000;

const META: Record<string, { beatType: string; visualClaim: string; textRole: string }> = {
  "hero-statement": { beatType: "claim", visualClaim: "努力可以被训练", textRole: "结论" },
  "stat-slam": { beatType: "evidence", visualClaim: "只有 3% 坚持到第十年", textRole: "数据" },
  "split-compare": { beatType: "contrast", visualClaim: "重复不如刻意练习", textRole: "对比" },
  "list-reveal": { beatType: "process", visualClaim: "四个练习开关", textRole: "步骤" },
  "data-chart": { beatType: "evidence", visualClaim: "蓝光散射最强", textRole: "数据" },
  "title-card": { beatType: "hook", visualClaim: "第一章讲反常识", textRole: "标签" },
};

function frameToWordIndex(atFrame: number, words: readonly { f: number }[]): number {
  let index = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (word.f <= atFrame) index = i;
    else break;
  }
  return index;
}

function toSpecScene(
  scene: NonNullable<ShotProps["scene"]>,
  shot: ShotProps,
  baseWord: number,
): SpecScene {
  return {
    ...scene,
    layers: scene.layers.map((layer) => {
      const { atFrame, emphasis, ...rest } = layer.motion;
      return {
        ...layer,
        motion: {
          ...rest,
          ...(atFrame === undefined
            ? {}
            : { atWord: baseWord + frameToWordIndex(atFrame, shot.words) }),
          ...(emphasis === undefined
            ? {}
            : {
                emphasis: {
                  preset: emphasis.preset,
                  atWord: baseWord + frameToWordIndex(emphasis.atFrame, shot.words),
                },
              }),
        },
      };
    }),
  } as unknown as SpecScene;
}

/**
 * 由 render 的物理 props 造一份 timed VideoSpec（测试用最小构造）。
 * 五条恒等式不在这里重算：verify.stills 只读 scene / words，渲染侧仍以
 * buildStoryboardManifest 的真实 manifest 做集成对照。
 */
function buildSpec(props: Props): VideoSpec {
  const chapterWords: SpecWord[] = [];
  const shots: SpecShot[] = [];
  const segments: Array<{
    id: string;
    text: string;
    pauseAfterMs: number;
    pauseKind: "none";
    startSample: number;
    endSample: number;
    pauseSamples: number;
  }> = [];

  for (const [index, shot] of props.shots.entries()) {
    const segId = `s${String(index + 1).padStart(3, "0")}`;
    const baseWord = chapterWords.length;
    const first = chapterWords.length;
    for (const word of shot.words) {
      const startSample = Math.round(((shot.from + word.f) * SAMPLE_RATE) / props.fps);
      const endSample = Math.max(
        startSample + 1,
        Math.round(((shot.from + word.f + word.n) * SAMPLE_RATE) / props.fps),
      );
      chapterWords.push({ t: word.t, segId, startSample, endSample, score: 0.95 });
    }
    const last = chapterWords.length - 1;
    const meta = shot.scene ? META[shot.scene.archetype] ?? META["hero-statement"]! : undefined;
    const specShot: SpecShot = {
      id: shot.id,
      fromWord: first,
      toWord: last,
      recipe: shot.recipe,
      title: shot.title,
      cues: [],
      ...(shot.scene ? { scene: toSpecScene(shot.scene, shot, baseWord) } : {}),
      ...(meta
        ? {
            beatType: meta.beatType as SpecShot["beatType"],
            visualClaim: meta.visualClaim,
            textRole: meta.textRole,
          }
        : {}),
      startFrame: shot.from,
      durationInFrames: shot.durationInFrames,
    };
    shots.push(specShot);

    const segmentWords = chapterWords.slice(first);
    segments.push({
      id: segId,
      text: shot.title,
      pauseAfterMs: 0,
      pauseKind: "none",
      startSample: segmentWords[0]!.startSample,
      endSample: segmentWords[segmentWords.length - 1]!.endSample,
      pauseSamples: 0,
    });
  }

  const durationSamples = Math.round((props.durationInFrames * SAMPLE_RATE) / props.fps);
  const chapter = {
    id: "ch01",
    title: "M1 still gate",
    script: { text: segments.map((segment) => segment.text).join(""), segments },
    voice: { profileId: "vp_test", version: "test-1", seed: 1 },
    measurement: {
      asset: {
        id: `sha256:${"0".repeat(64)}`,
        sampleRate: SAMPLE_RATE,
        channels: 1,
        durationSamples,
      },
      words: chapterWords,
    },
    shots,
  };
  return {
    schemaVersion: "0.4.0",
    id: "sp_stilltest",
    revision: 3,
    status: "timed",
    size: { width: props.size.width, height: props.size.height, fps: props.fps },
    theme: {
      palette: props.theme.palette,
      font: props.theme.font,
      caption: {
        maxCharsPerLine: props.theme.caption.maxCharsPerLine,
        maxLines: props.theme.caption.maxLines,
        safeBottomPx: props.theme.caption.safeBottomPx,
        style: props.theme.caption.style,
      },
      ...(props.theme.motion ? { motion: props.theme.motion } : {}),
    },
    audio: { bgm: null, targetLufs: props.targetLufs },
    chapters: [chapter],
  } as VideoSpec;
}

function syntheticManifest(spec: VideoSpec): StoryboardManifestRecord {
  const shots: StoryboardShotRecord[] = spec.chapters[0]!.shots.map((shot) => ({
    shotId: shot.id,
    block: shot.scene?.archetype ?? "missing",
    durationInFrames: shot.durationInFrames,
    stills: [0.1, 0.5, 0.85].map((fraction) => ({
      fraction,
      frame: Math.min(
        shot.durationInFrames - 1,
        Math.max(0, Math.round(shot.durationInFrames * fraction)),
      ),
      file: `out/stills/${shot.id}-f${fraction}.png`,
    })),
    anchorPct: 12,
    anchorPath: "single",
    anchorLayers: [],
    errors: [],
    warnings: [],
    pass: true,
  }));
  return {
    schemaVersion: "storyboard@1",
    blockManifestVersion: "1.0.0",
    chapterId: spec.chapters[0]!.id,
    fps: spec.size.fps,
    size: { width: spec.size.width, height: spec.size.height },
    durationInFrames: spec.chapters[0]!.shots.reduce((sum, shot) => sum + shot.durationInFrames, 0),
    propsHash: "synthetic-props",
    shots,
    pass: true,
    acceptedWithWarnings: [],
  };
}

function singleShotProps(index: number): Props {
  const base = buildM1Props();
  const shot = base.shots[index];
  assert.ok(shot, `缺少第 ${index} 镜`);
  return {
    ...base,
    durationInFrames: shot.durationInFrames,
    shots: [{ ...structuredClone(shot), from: 0 }],
  };
}

function assertRule(gate: ReturnType<typeof verifyStills>, rule: string): void {
  assert.ok(
    gate.errors.some((issue) => issue.rule === rule),
    `期望 ${rule} error，实际：${gate.errors.map((issue) => issue.rule).join(", ") || "无 error"}`,
  );
}

/* ------------------------------------------------------------------ *
 * M1 六个 block 全通过（真实 storyboard manifest）
 * ------------------------------------------------------------------ */

test("M1 六 block：真实 storyboard manifest 全部通过", () => {
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props, { chapterId: "ch01" });
  assert.equal(manifest.pass, true, "render 的 M1 storyboard 应先自身通过");

  const spec = buildSpec(props);
  const gate = verifyStills({
    spec,
    manifest,
    expectedPropsHash: manifest.propsHash,
    options: { fileExists: () => true },
  });

  assert.equal(
    gate.pass,
    true,
    `静帧门应通过，实际 error：${gate.errors.map((issue) => issue.detail).join(" | ")}`,
  );
  assert.equal(gate.errors.length, 0);
  assert.equal(gate.metrics.shotCount, 6);
  assert.equal(gate.metrics.stillCount, 18);
  assert.equal(gate.metrics.blockKinds, 6);
  assert.equal(gate.metrics.textOnlyShots, 0);
  assert.equal(gate.metrics.overflowShots, 0);
  assert.ok(gate.metrics.anchorMinPct !== null && gate.metrics.anchorMinPct >= 6);
  assert.deepEqual(gate.nextActions, [{ tool: "render.video", reason: "静帧门已通过" }]);
});

/* ------------------------------------------------------------------ *
 * 5 条规则的反例
 * ------------------------------------------------------------------ */

test("visual-anchor：纯文字 scene = error", () => {
  const props = singleShotProps(0);
  const spec = buildSpec(props);
  const scene = spec.chapters[0]!.shots[0]!.scene!;
  scene.layers = scene.layers.filter((layer) => layer.kind === "text");

  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, false);
  assertRule(gate, "visual-anchor");
  assert.equal(gate.metrics.textOnlyShots, 1);
});

test("caption-duplication：画面大字整句复读字幕 = error", () => {
  const props = singleShotProps(0);
  const spec = buildSpec(props);
  const shot = spec.chapters[0]!.shots[0]!;
  const transcript = spec.chapters[0]!.measurement.words
    .slice(shot.fromWord, shot.toWord + 1)
    .map((word) => word.t)
    .join("");
  const headline = shot.scene!.layers.find((layer) => layer.kind === "text" && layer.slot === "headline");
  assert.ok(headline && headline.kind === "text");
  headline.text = transcript;

  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, false);
  assertRule(gate, "caption-duplication");
  assert.equal(gate.metrics.duplicateShots, 1);
});

test("archetype-repeat：同 block 连续 3 镜 = error", () => {
  const base = buildM1Props();
  const first = base.shots[0]!;
  const shots = [0, 1, 2].map((index) => ({
    ...structuredClone(first),
    id: `sh0${index + 1}`,
    from: index * first.durationInFrames,
  }));
  const props: Props = { ...base, durationInFrames: first.durationInFrames * shots.length, shots };
  const spec = buildSpec(props);

  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, false);
  assertRule(gate, "archetype-repeat");
  assert.equal(gate.metrics.maxBlockRun, 3);
});

test("overflow：文本超出槽位 = error", () => {
  const props = singleShotProps(1); // stat-slam
  const shot = props.shots[0]!;
  const label = shot.scene!.layers.find(
    (layer) => layer.kind === "text" && layer.slot === "label",
  );
  assert.ok(label && label.kind === "text");
  label.text = "字".repeat(40);
  label.size = "stat";

  const spec = buildSpec(props);
  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, false);
  assertRule(gate, "overflow");
  assert.equal(gate.metrics.overflowShots, 1);
});

test("data-integrity：data-chart 没有来源 = error", () => {
  const props = singleShotProps(4); // data-chart
  const spec = buildSpec(props);
  const scene = spec.chapters[0]!.shots[0]!.scene!;
  scene.layers = scene.layers.filter((layer) => {
    if (layer.kind !== "text") return true;
    return layer.slot !== "source" && !/来源|source/i.test(layer.text);
  });

  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, false);
  assertRule(gate, "data-integrity");
  assert.equal(gate.metrics.dataUnverifiedShots, 1);
});

test("reveal-late：主视觉晚于镜头 20% 入场 = error", () => {
  const props = singleShotProps(0);
  const spec = buildSpec(props);
  const shot = spec.chapters[0]!.shots[0]!;
  const decoration = shot.scene!.layers.find((layer) => layer.id === "l03");
  assert.ok(decoration);
  decoration.motion.atWord = shot.toWord;

  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, false);
  assertRule(gate, "reveal-late");
  assert.equal(gate.metrics.lateRevealShots, 1);
});

test("元数据缺失：block / visualClaim / textRole 缺失降级为 warn，不崩", () => {
  const props = singleShotProps(0);
  const spec = buildSpec(props);
  for (const shot of spec.chapters[0]!.shots) {
    delete shot.visualClaim;
    delete shot.textRole;
  }

  const gate = verifyStills({ spec, manifest: syntheticManifest(spec) });
  assert.equal(gate.pass, true);
  assert.equal(gate.errors.length, 0);
  assert.ok(
    gate.warns.some(
      (issue) => issue.rule === "still-gate" && issue.detail.includes("visualClaim"),
    ),
  );
  assert.equal(gate.acceptedWithWarnings, true);
});

/* ------------------------------------------------------------------ *
 * 硬门：缺 manifest / 未 pass / 缺 still / propsHash 变化
 * ------------------------------------------------------------------ */

test("still-gate：manifest 缺失直接拒绝", () => {
  const spec = buildSpec(singleShotProps(0));
  const gate = verifyStills({ spec, manifest: null });
  assert.equal(gate.pass, false);
  assertRule(gate, "still-gate");
  assert.ok(gate.errors.some((issue) => issue.detail.includes("没有 storyboard manifest")));
});

test("still-gate：manifest 未 pass 直接拒绝", () => {
  const spec = buildSpec(singleShotProps(0));
  const manifest = syntheticManifest(spec);
  manifest.pass = false;
  manifest.shots[0]!.pass = false;
  manifest.shots[0]!.errors = [
    { code: "SCENE_NO_ANCHOR", path: "scene.layers", message: "没有合格视觉锚点" },
  ];

  const gate = verifyStills({ spec, manifest });
  assert.equal(gate.pass, false);
  assertRule(gate, "still-gate");
  assert.ok(gate.errors.some((issue) => issue.detail.includes("未全部通过")));
});

test("still-gate：某镜 still 缺失直接拒绝", () => {
  const spec = buildSpec(singleShotProps(0));
  const manifest = syntheticManifest(spec);
  manifest.shots[0]!.stills = manifest.shots[0]!.stills.slice(0, 2);

  const gate = verifyStills({ spec, manifest });
  assert.equal(gate.pass, false);
  assertRule(gate, "still-gate");
  assert.ok(gate.errors.some((issue) => issue.detail.includes("2 张 still")));
});

test("still-gate：propsHash 变化直接拒绝", () => {
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props, { chapterId: "ch01" });
  const spec = buildSpec(props);

  const gate = verifyStills({
    spec,
    manifest,
    expectedPropsHash: "changed-props-hash",
    options: { fileExists: () => true },
  });
  assert.equal(gate.pass, false);
  assertRule(gate, "still-gate");
  assert.ok(gate.errors.some((issue) => issue.detail.includes("propsHash")));
});
