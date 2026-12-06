/**
 * 生成并自检 fixtures。
 *
 * 运行：pnpm --filter @video/spec fixtures:gen
 *
 * 为什么用脚本生成而不是手写：
 * 10 分钟 = 8 章 × 75s = 19,200,000 样本、约 2500 个字、约 200 个镜头。
 * 手写必然算错恒等式；这里全程整数采样点，帧号由 sampleToFrame 派生，
 * 生成后立刻用 safeParseSpec 自检，不合法直接抛错、不落盘。
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  BeatType,
  Chapter,
  MotionPreset,
  PauseKind,
  Scene,
  SceneArchetype,
  Shot,
  VideoSpec,
} from "../src/index.js";
import { ISSUE_CODES, spokenText } from "../src/invariants.js";
import { safeParseSpec } from "../src/parse.js";
import { M1_SCENE_ARCHETYPES, SCHEMA_VERSION } from "../src/index.js";
import { roundDiv, sampleToFrame } from "../src/timing.js";

const SAMPLE_RATE = 32_000;
const FPS = 30;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VALID_DIR = resolve(ROOT, "fixtures", "valid");
const INVALID_DIR = resolve(ROOT, "fixtures", "invalid");

/* ------------------------------------------------------------------ *
 * 文本素材（科普口播，禁阿拉伯数字）
 * ------------------------------------------------------------------ */

const SENTENCES = [
  "先说结论：天空之所以是蓝色，跟海洋没有关系。",
  "阳光看起来是白色的，其实混着各种颜色的光。",
  "波长越短的光，越容易被空气里的小分子打散。",
  "蓝光的波长比红光短，所以散射得更厉害。",
  "你抬头看到的，是四面八方散射过来的蓝光。",
  "这件事最早由瑞利解释清楚，所以叫瑞利散射。",
  "散射强度和波长的四次方成反比。",
  "波长减半，散射强度会变成原来的十六倍。",
  "紫光的波长更短，按理说应该散射得更多。",
  "但太阳光里紫光的成分本来就少。",
  "人眼对紫色的敏感度也远不如蓝色。",
  "两个原因叠加，天空就呈现成我们熟悉的蓝。",
  "傍晚太阳斜照，光要穿过更厚的大气层。",
  "蓝光在路上被散射掉，只剩下红橙色到眼睛里。",
  "所以日落时天空会从蓝变成橙红。",
  "火星的天空是淡红色的，因为尘埃颗粒更大。",
  "颗粒远大于波长时，散射不再挑颜色。",
  "这种散射叫米氏散射，云之所以白就是因为它。",
  "云里的水滴比可见光波长大得多，各色光一起散。",
  "于是云看起来是白色或者灰色，而不是蓝色。",
  "天空的颜色，本质是一道关于尺度的物理题。",
  "分子的尺度决定了蓝光被挑出来。",
  "水滴的尺度决定了云被还原成白色。",
  "同一个太阳，在不同尺度上写出不同答案。",
  "再看一个反例：真空里没有分子，也没有天空。",
  "宇航员看到的天空是黑的，星星反而更亮。",
  "没有散射，光线只会沿直线走，不会拐进眼睛。",
  "你能看见不发光的物体，靠的也是散射。",
  "教室里白色的墙，把光均匀地送进每个角落。",
  "如果墙是镜面，坐在角落的人就只能看见一条光。",
  "所以散射不只是天空的事，它决定了我们怎么看世界。",
  "最后留一个问题：为什么海水看起来也是蓝的？",
  "一部分原因同样是散射，一部分是水的吸收。",
  "水会优先吸收红光，剩下的蓝光被我们看到。",
  "天空和海水的蓝，机制并不完全一样。",
  "这正是物理有趣的地方：同一个现象，答案可以不同。",
] as const;

const CHAPTER_TITLES = [
  "开场：一个问题",
  "光与颜色",
  "瑞利散射",
  "尺度决定颜色",
  "为什么不是紫色",
  "日落为什么变红",
  "云为什么是白的",
  "收束：两种蓝",
] as const;

const SHOT_TITLES = [
  "抬头看见的那片蓝",
  "白光里藏着什么",
  "短波长的代价",
  "分子在挑颜色",
  "四面八方的蓝",
  "一个人的解释",
  "四次方的力量",
  "波长减半之后",
  "紫色去哪了",
  "眼睛也有偏好",
  "答案叠在一起",
  "傍晚的长路",
  "被留下的颜色",
  "火星的另一种红",
  "颗粒变大以后",
  "云的白从哪来",
  "尺度这道题",
  "换个角度看世界",
] as const;

const BULLETS = [
  ["不是反射海洋", "是瑞利散射"],
  ["波长越短", "散射越强"],
  ["停顿归前一镜", "下一个字才切"],
  ["分子很小", "水滴很大"],
  ["紫光更短", "但人眼不敏感"],
  ["蓝光被散掉", "红橙留下来"],
] as const;

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

function sha256(label: string): string {
  return createHash("sha256").update(label, "utf8").digest("hex");
}

function assetId(label: string): string {
  return `sha256:${sha256(label)}`;
}

function videoId(label: string): string {
  return `sp_${sha256(label).slice(0, 12)}`;
}

/** 确定性 PRNG（mulberry32）：同样 seed 永远同样 fixtures。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PAUSE_BY_KIND: Record<Exclude<PauseKind, "none">, number> = {
  "。": 600,
  "！": 600,
  "？": 450,
  "；": 350,
  "：": 200,
  "，": 180,
  "、": 150,
};

function lastChar(text: string): string {
  const chars = [...text];
  return chars[chars.length - 1] ?? "。";
}

function pauseInfo(text: string): { pauseKind: PauseKind; pauseAfterMs: number } {
  const last = lastChar(text);
  if (last in PAUSE_BY_KIND) {
    const kind = last as Exclude<PauseKind, "none">;
    return { pauseKind: kind, pauseAfterMs: PAUSE_BY_KIND[kind] };
  }
  return { pauseKind: "none", pauseAfterMs: 0 };
}

function msToSamples(ms: number): number {
  return roundDiv(ms * SAMPLE_RATE, 1000);
}

function pick<T>(pool: readonly T[], index: number): T {
  return pool[index % pool.length]!;
}

/* ------------------------------------------------------------------ *
 * 章节生成
 * ------------------------------------------------------------------ */

type ChapterPlan = {
  id: string;
  title: string;
  sentences: readonly string[];
  /** 本章整轨目标样本数（设计值：60s = 1,920,000；75s = 2,400,000）。 */
  targetSamples: number;
  seed: number;
};

function buildChapter(plan: ChapterPlan, specId: string): Chapter {
  const random = mulberry32(plan.seed);
  const pauseInfos = plan.sentences.map((sentence) => pauseInfo(sentence));
  pauseInfos[pauseInfos.length - 1] = { pauseKind: pauseInfos[pauseInfos.length - 1]!.pauseKind, pauseAfterMs: 0 };

  const pauseSamples = pauseInfos.map((info) => msToSamples(info.pauseAfterMs));
  const totalPauseSamples = pauseSamples.reduce((sum, value) => sum + value, 0);
  const contentSamples = plan.targetSamples - totalPauseSamples;

  const spoken = plan.sentences.map((sentence) => [...spokenText(sentence)]);
  const charCounts = spoken.map((chars) => chars.length);
  const totalChars = charCounts.reduce((sum, value) => sum + value, 0);

  // 每个字一个权重，按权重把 contentSamples 精确分完（整数、无浮点累加）
  const weights = Array.from({ length: totalChars }, () => 850 + Math.floor(random() * 301));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const boundaries: number[] = [0];
  let cumulativeWeight = 0;
  for (const weight of weights) {
    cumulativeWeight += weight;
    boundaries.push(roundDiv(contentSamples * cumulativeWeight, totalWeight));
  }

  type WordDraft = Chapter["measurement"]["words"][number];
  const words: WordDraft[] = [];
  const segments: Chapter["script"]["segments"] = [];

  let pauseOffset = 0;
  let charCursor = 0;

  plan.sentences.forEach((sentence, si) => {
    const pause = pauseInfos[si]!;
    const count = charCounts[si]!;
    const from = charCursor;
    const to = charCursor + count;

    const startSample = pauseOffset + boundaries[from]!;
    const endSample = pauseOffset + boundaries[to]!;
    const segmentId = `s${String(si + 1).padStart(3, "0")}`;

    segments.push({
      id: segmentId,
      text: sentence,
      pauseAfterMs: pause.pauseAfterMs,
      pauseKind: pause.pauseKind,
      startSample,
      endSample,
      pauseSamples: pauseSamples[si]!,
    });

    spoken[si]!.forEach((char, k) => {
      words.push({
        t: char,
        segId: segmentId,
        startSample: pauseOffset + boundaries[from + k]!,
        endSample: pauseOffset + boundaries[from + k + 1]!,
        score: Number((0.86 + random() * 0.13).toFixed(2)),
      });
    });

    pauseOffset += pauseSamples[si]!;
    charCursor = to;
  });

  const shots = buildShots({ words, chapterEnd: plan.targetSamples, seed: plan.seed });

  return {
    id: plan.id,
    title: plan.title,
    script: { text: plan.sentences.join(""), segments },
    voice: { profileId: "vp_firefly", version: "2026-11-20", seed: 20261129 },
    measurement: {
      asset: {
        id: assetId(`audio:${specId}:${plan.id}`),
        sampleRate: SAMPLE_RATE,
        channels: 1,
        durationSamples: plan.targetSamples,
      },
      words,
    },
    shots,
  };
}

const TARGET_SHOT_SAMPLES = msToSamples(2_900);
const MIN_SHOT_SAMPLES = msToSamples(800);
const MAX_SHOT_SAMPLES = msToSamples(8_000);

function buildShots(input: {
  words: Chapter["measurement"]["words"];
  chapterEnd: number;
  seed: number;
}): Shot[] {
  const { words, chapterEnd, seed } = input;
  const random = mulberry32(seed ^ 0x9e3779b9);

  /* 1. 按词边界切组：每镜约 2.9s，模型负责「哪儿切」，代码负责「时长达标」 */
  const groups: Array<[number, number]> = [];
  let cursor = 0;
  while (cursor < words.length) {
    const startSample = words[cursor]!.startSample;
    let end = cursor;
    while (end + 1 < words.length && words[end + 1]!.endSample - startSample <= TARGET_SHOT_SAMPLES) {
      end += 1;
    }
    groups.push([cursor, end]);
    cursor = end + 1;
  }

  /* 2. 过短的尾镜并入前一镜（design §8.3：不让模型重写，代码合） */
  const groupDuration = (index: number): number => {
    const [from] = groups[index]!;
    const to = index + 1 < groups.length ? words[groups[index + 1]![0]]!.startSample : chapterEnd;
    return to - words[from]!.startSample;
  };

  while (groups.length > 1) {
    const lastIndex = groups.length - 1;
    if (groupDuration(lastIndex) >= MIN_SHOT_SAMPLES) break;
    if (groupDuration(lastIndex - 1) + groupDuration(lastIndex) > MAX_SHOT_SAMPLES) break;
    groups[lastIndex - 1] = [groups[lastIndex - 1]![0], groups[lastIndex]![1]];
    groups.pop();
  }

  /* 3. 锚点 → 帧（唯一派生点） */
  const frameOf = (sample: number): number => sampleToFrame(sample, SAMPLE_RATE, FPS);
  const chapterFrames = frameOf(chapterEnd);

  return groups.map(([fromWord, toWord], index) => {
    const startFrame = frameOf(words[fromWord]!.startSample);
    const endFrame =
      index + 1 < groups.length ? frameOf(words[groups[index + 1]![0]]!.startSample) : chapterFrames;
    const durationInFrames = endFrame - startFrame;

    if (durationInFrames * 1000 < 800 * FPS) {
      throw new Error(`生成器自检失败：镜头 ${index} 只有 ${durationInFrames} 帧，短于 800ms`);
    }

    const recipe = (["talking-card", "keyword", "data-viz", "code-demo"] as const)[index % 4]!;
    const cues: NonNullable<Shot["cues"]> = [];
    if (index % 3 === 1) {
      cues.push({ atWord: fromWord + Math.min(3, toWord - fromWord), action: "highlight" });
    }
    if (index % 5 === 4) {
      cues.push({ atWord: fromWord + Math.min(6, toWord - fromWord), action: "reveal" });
      cues.sort((left, right) => left.atWord - right.atWord);
    }

    const shot: Shot = {
      id: `sh${String(index + 1).padStart(2, "0")}`,
      fromWord,
      toWord,
      recipe,
      title: pick(SHOT_TITLES, index + Math.floor(random() * 3)),
      startFrame,
      durationInFrames,
    };

    if (recipe === "talking-card") {
      shot.kicker = index === 0 ? "开场" : "小结";
    }
    if (recipe === "keyword" || recipe === "data-viz") {
      shot.bullets = [...pick(BULLETS, index)];
    }
    if (cues.length > 0) shot.cues = cues;
    if (recipe === "data-viz") {
      shot.chart = {
        type: "bar",
        unit: "相对强度",
        series: [
          { label: "红光", value: 22 },
          { label: "绿光", value: 48 },
          { label: "蓝光", value: 100 },
        ],
      };
    }
    if (recipe === "code-demo") {
      shot.code = { language: "ts", snippet: "const sky = rayleigh(scatter);" };
    }
    if (index % 7 === 6) {
      shot.image = {
        assetId: assetId(`image:${seed}:${index}`),
        fit: "cover",
        focalPoint: { x: 0.5, y: 0.4 },
      };
    }

    return shot;
  });
}

/* ------------------------------------------------------------------ *
 * Scene（M1 6 个 block）
 * ------------------------------------------------------------------ */

const BEAT_CYCLE: readonly BeatType[] = [
  "hook",
  "claim",
  "evidence",
  "mechanism",
  "contrast",
  "process",
  "example",
  "payoff",
] as const;

const TEXT_ROLES = ["标签", "结论", "出处", "对比", "数字", "步骤", "例子", "收束"] as const;

/**
 * 生成 scene：只写语义与 atWord，不写任何帧 / 毫秒 / 采样点。
 * 6 个 M1 block 按镜头序号轮转，保证一个 fixture 覆盖全部 6 种。
 */
function buildScene(shot: Shot, index: number): Scene {
  const archetype: SceneArchetype = M1_SCENE_ARCHETYPES[index % M1_SCENE_ARCHETYPES.length]!;
  const at = (offset: number): number => Math.min(shot.toWord, shot.fromWord + offset);
  const enter = (preset: MotionPreset, offset = 0) => ({
    preset,
    atWord: at(offset),
  });
  const label = `${String(index + 1).padStart(2, "0")} · ${TEXT_ROLES[index % TEXT_ROLES.length]}`;
  const ghost = String(index + 1).padStart(2, "0");
  const base = {
    archetype,
    camera: { preset: "push-in" as const, intensity: "subtle" as const },
    backdrop: { variant: "rings" as const, intensity: 0.7 },
    label,
    ghost,
  };

  if (archetype === "hero-statement") {
    return {
      ...base,
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "headline",
          text: pick(SHOT_TITLES, index),
          size: "hero",
          color: "fg",
          motion: enter("mask-reveal", 0),
        },
        { id: "l02", kind: "shape", slot: "rule", shape: "line", fill: "accent", motion: enter("draw-path", 1) },
        {
          id: "l03",
          kind: "icon",
          slot: "decoration",
          name: "spark",
          style: "line",
          // 锚点必须在镜头前 20% 入场；hero 的 decoration 是唯一 ≥6% 视觉层。
          motion: { ...enter("scale-in", 0), loop: "float" },
        },
      ],
    };
  }

  if (archetype === "stat-slam") {
    return {
      ...base,
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "stat",
          text: "百分之七十二",
          size: "stat",
          color: "accent",
          motion: enter("count-up", 0),
        },
        {
          id: "l02",
          kind: "text",
          slot: "label",
          text: "的人会在第三周放弃",
          size: "body",
          color: "muted",
          motion: enter("rise", 1),
        },
        { id: "l03", kind: "icon", slot: "corner", name: "trend-up", style: "line", motion: enter("scale-in", 2) },
        // 角标 icon 只有 3% 安全区，不够锚点；加一个 ≥6% 的 ring 作为主视觉。
        {
          id: "l04",
          kind: "shape",
          slot: "corner",
          shape: "ring",
          fill: "accent",
          alpha: 0.28,
          region: [0.52, 0.09, 0.42, 0.14],
          motion: enter("scale-in", 0),
        },
      ],
    };
  }

  if (archetype === "split-compare") {
    const pair = pick(BULLETS, index);
    return {
      ...base,
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "leftTitle",
          text: pair[0]!,
          size: "title",
          color: "muted",
          motion: enter("slide-left", 0),
        },
        {
          id: "l02",
          kind: "text",
          slot: "rightTitle",
          text: pair[1]!,
          size: "title",
          color: "accent",
          motion: enter("slide-right", 2),
        },
        { id: "l03", kind: "shape", slot: "divider", shape: "line", fill: "accent", motion: enter("draw-path", 1) },
        // 左右面板是 split-compare 的视觉锚点；中缝细线不算。
        {
          id: "l04",
          kind: "shape",
          slot: "leftPanel",
          shape: "rect",
          fill: "surface",
          alpha: 0.22,
          motion: enter("fade", 0),
        },
        {
          id: "l05",
          kind: "shape",
          slot: "rightPanel",
          shape: "rect",
          fill: "surface",
          alpha: 0.22,
          motion: enter("fade", 0),
        },
        { id: "l06", kind: "icon", slot: "decoration", name: "check", style: "line", motion: enter("pop", 3) },
      ],
    };
  }

  if (archetype === "list-reveal") {
    return {
      ...base,
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "heading",
          text: "三个可验证的线索",
          size: "title",
          color: "fg",
          motion: enter("rise", 0),
        },
        { id: "l02", kind: "text", slot: "item1", text: "先看波长", size: "body", motion: enter("rise", 1) },
        { id: "l03", kind: "text", slot: "item2", text: "再看颗粒大小", size: "body", motion: enter("rise", 2) },
        { id: "l04", kind: "text", slot: "item3", text: "最后看人眼", size: "body", motion: enter("rise", 3) },
        { id: "l05", kind: "shape", slot: "rule", shape: "line", fill: "accent", motion: enter("draw-path", 1) },
        // list-reveal 必填编号圆点；rail 用 ≥6% 的背板保证视觉锚点。
        {
          id: "l06",
          kind: "shape",
          slot: "num1",
          shape: "circle",
          fill: "surface",
          alpha: 0.5,
          motion: enter("fade", 0),
        },
        {
          id: "l07",
          kind: "shape",
          slot: "num2",
          shape: "circle",
          fill: "surface",
          alpha: 0.5,
          motion: enter("fade", 0),
        },
        {
          id: "l08",
          kind: "shape",
          slot: "num3",
          shape: "circle",
          fill: "surface",
          alpha: 0.5,
          motion: enter("fade", 0),
        },
        {
          id: "l09",
          kind: "shape",
          slot: "rail",
          shape: "rect",
          fill: "surface",
          alpha: 0.16,
          region: [0.07, 0.32, 0.16, 0.405],
          motion: enter("fade", 0),
        },
        { id: "l10", kind: "icon", slot: "decoration", name: "check", style: "line", motion: enter("scale-in", 3) },
      ],
    };
  }

  if (archetype === "data-chart") {
    return {
      ...base,
      layers: [
        {
          id: "l01",
          kind: "chart",
          slot: "chart",
          chart: {
            type: "bar",
            unit: "相对强度",
            series: [
              { label: "红光", value: 22 },
              { label: "绿光", value: 48 },
              { label: "蓝光", value: 100 },
            ],
          },
          motion: enter("count-up", 0),
        },
        {
          id: "l02",
          kind: "text",
          slot: "takeaway",
          text: "蓝光的散射最强",
          size: "title",
          color: "accent",
          motion: enter("rise", 2),
        },
        { id: "l03", kind: "shape", slot: "underline", shape: "line", fill: "accent", motion: enter("draw-path", 3) },
        // verify.stills data-integrity：图表必须有「来源：」文本。
        {
          id: "l04",
          kind: "text",
          slot: "source",
          text: "来源：瑞利散射（示例）",
          size: "label",
          color: "muted",
          motion: enter("fade", 0),
        },
      ],
    };
  }

  /* title-card */
  return {
    ...base,
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "title",
        text: pick(CHAPTER_TITLES, 0),
        size: "hero",
        color: "fg",
        motion: enter("mask-reveal", 0),
      },
      { id: "l02", kind: "shape", slot: "decoration", shape: "rect", fill: "accent", motion: enter("scale-in", 0) },
      { id: "l03", kind: "icon", slot: "logo", name: "spark", style: "solid", motion: enter("pop", 2) },
    ],
  };
}

function attachSceneMetadata(shot: Shot, index: number): void {
  shot.scene = buildScene(shot, index);
  shot.intent = `第 ${index + 1} 镜：${pick(SHOT_TITLES, index)}`;
  shot.beatType = BEAT_CYCLE[index % BEAT_CYCLE.length]!;
  shot.visualClaim = `观众知道：${pick(SHOT_TITLES, index)}`;
  shot.textRole = TEXT_ROLES[index % TEXT_ROLES.length]!;
}

/* ------------------------------------------------------------------ *
 * Spec 组装
 * ------------------------------------------------------------------ */

type FixturePlan = {
  file: string;
  id: string;
  revision: number;
  title: string;
  chapters: ChapterPlan[];
};

function sliceSentences(start: number, count: number): string[] {
  return Array.from({ length: count }, (_, k) => SENTENCES[(start + k) % SENTENCES.length]!);
}

function chapterPlans(kind: "1ch" | "3ch" | "8ch"): ChapterPlan[] {
  if (kind === "1ch") {
    return [
      {
        id: "ch01",
        title: CHAPTER_TITLES[0]!,
        sentences: sliceSentences(0, 14),
        targetSamples: msToSamples(60_000),
        seed: 101,
      },
    ];
  }

  if (kind === "3ch") {
    const starts = [0, 10, 22];
    const counts = [14, 16, 14];
    return starts.map((start, index) => ({
      id: `ch${String(index + 1).padStart(2, "0")}`,
      title: CHAPTER_TITLES[index]!,
      sentences: sliceSentences(start, counts[index]!),
      targetSamples: msToSamples(60_000),
      seed: 201 + index * 17,
    }));
  }

  return Array.from({ length: 8 }, (_, index) => ({
    id: `ch${String(index + 1).padStart(2, "0")}`,
    title: CHAPTER_TITLES[index]!,
    sentences: sliceSentences(index * 4, 17),
    targetSamples: msToSamples(75_000),
    seed: 301 + index * 23,
  }));
}

function buildSpec(plan: FixturePlan): VideoSpec {
  const chapters = plan.chapters.map((chapterPlan) => buildChapter(chapterPlan, plan.id));

  return {
    schemaVersion: SCHEMA_VERSION,
    id: plan.id,
    revision: plan.revision,
    status: "timed",
    title: plan.title,
    locale: "zh-CN",
    size: { width: 1080, height: 1920, fps: FPS },
    theme: {
      palette: ["#0E1116", "#F5F7FA", "#FFB020"],
      font: "Noto Sans SC",
      logo: { assetId: assetId("logo:brand"), placement: "outro", opacity: 0.9 },
      caption: { maxCharsPerLine: 12, maxLines: 2, safeBottomPx: 240, style: "brand" },
      motion: "fade-slide",
    },
    audio: {
      bgm: { assetId: assetId("bgm:calm"), gainDb: -18, loop: true, duckingDb: -8 },
      targetLufs: -14,
    },
    chapters,
  };
}

/* ------------------------------------------------------------------ *
 * 坏样本
 * ------------------------------------------------------------------ */

type InvalidCase = {
  file: string;
  identity: 1 | 2 | 3 | 4 | 5;
  code: (typeof ISSUE_CODES)[keyof typeof ISSUE_CODES];
  mutate: (spec: VideoSpec) => void;
};

const INVALID_CASES: InvalidCase[] = [
  {
    file: "identity-1-sample-sum.json",
    identity: 1,
    code: ISSUE_CODES.I1_SAMPLE_SUM,
    // 第二段起点左移 1 个采样点：段间出现 1 样本空洞 → Σ(段+停顿) = 整轨 + 1
    mutate: (spec) => {
      spec.chapters[0]!.script.segments[1]!.startSample -= 1;
    },
  },
  {
    file: "identity-2-word-overlap.json",
    identity: 2,
    code: ISSUE_CODES.I2_WORD_OVERLAP,
    // 第 2 个字起点插进第 1 个字里面（不落在镜头边界上，避免连带触发恒等式 5）
    mutate: (spec) => {
      const words = spec.chapters[0]!.measurement.words;
      words[1]!.startSample = words[0]!.endSample - 200;
    },
  },
  {
    file: "identity-2-word-tail.json",
    identity: 2,
    code: ISSUE_CODES.I2_WORD_TAIL,
    // 末字提前 500 个采样点结束 → 词流没有盖到整轨结尾
    mutate: (spec) => {
      const chapter = spec.chapters[spec.chapters.length - 1]!;
      const words = chapter.measurement.words;
      words[words.length - 1]!.endSample -= 500;
    },
  },
  {
    file: "identity-3-frame-sum.json",
    identity: 3,
    code: ISSUE_CODES.I3_FRAME_SUM,
    // 末镜多 12 帧 → Σ帧 > round(总毫秒 × fps / 1000)，但相邻关系不变
    mutate: (spec) => {
      const shots = spec.chapters[0]!.shots;
      shots[shots.length - 1]!.durationInFrames += 12;
    },
  },
  {
    file: "identity-4-shot-gap.json",
    identity: 4,
    code: ISSUE_CODES.I4_SHOT_GAP,
    // 第 2 镜少 15 帧、第 3 镜多 15 帧：Σ帧不变、起点不变，只在接缝处留 15 帧空档
    mutate: (spec) => {
      const shots = spec.chapters[0]!.shots;
      shots[1]!.durationInFrames -= 15;
      shots[2]!.durationInFrames += 15;
    },
  },
  {
    file: "identity-5-shot-start-off-word.json",
    identity: 5,
    code: ISSUE_CODES.I5_SHOT_NOT_ON_WORD,
    // 第 2 镜整体后移 1 帧，同时把上一镜拉长 1 帧、本镜缩短 1 帧 → 只有「起点不在字上」被破坏
    mutate: (spec) => {
      const shots = spec.chapters[0]!.shots;
      shots[0]!.durationInFrames += 1;
      shots[1]!.startFrame += 1;
      shots[1]!.durationInFrames -= 1;
    },
  },
];

type SceneInvalidCase = {
  file: string;
  code?: (typeof ISSUE_CODES)[keyof typeof ISSUE_CODES];
  description: string;
  mutate: (spec: VideoSpec) => void;
};

/** 3 个 scene 结构坏样本：text-only / atWord 越界 / 未知 archetype。 */
const SCENE_INVALID_CASES: SceneInvalidCase[] = [
  {
    file: "scene-text-only.json",
    code: ISSUE_CODES.SCENE_TEXT_ONLY,
    description: "scene 只有 text 图层 → 纯文字 0 容忍",
    mutate: (spec) => {
      const shot = spec.chapters[0]!.shots[0]!;
      shot.scene = {
        archetype: "hero-statement",
        layers: [
          {
            id: "l01",
            kind: "text",
            slot: "headline",
            text: "只有文字，没有视觉锚点",
            size: "hero",
            motion: { preset: "fade", atWord: shot.fromWord },
          },
        ],
      };
    },
  },
  {
    file: "scene-atword-out-of-range.json",
    code: ISSUE_CODES.SCENE_ATWORD_OUT_OF_RANGE,
    description: "layer.motion.atWord 超出本镜词区间",
    mutate: (spec) => {
      const shot = spec.chapters[0]!.shots[0]!;
      shot.scene!.layers[0]!.motion.atWord = shot.toWord + 1;
    },
  },
  {
    file: "scene-unknown-archetype.json",
    description: "未知 block / archetype 直接失败，不静默降级",
    mutate: (spec) => {
      const shot = spec.chapters[0]!.shots[0]!;
      shot.scene = { ...shot.scene!, archetype: "timeline" as SceneArchetype };
    },
  },
];

/* ------------------------------------------------------------------ *
 * 自检 + 落盘
 * ------------------------------------------------------------------ */

function assertValid(spec: VideoSpec, label: string): void {
  const result = safeParseSpec(spec);
  if (!result.success) {
    throw new Error(`生成器自检失败：${label} 不是合法 spec\n${result.error.message}`);
  }
}

function assertInvalid(spec: VideoSpec, testCase: InvalidCase): void {
  const result = safeParseSpec(spec);
  if (result.success) {
    throw new Error(`生成器自检失败：${testCase.file} 竟然通过了校验`);
  }

  const issues = result.error.issues;
  const identities = new Set(issues.map((issue) => issue.identity));
  if (identities.size !== 1 || !identities.has(testCase.identity)) {
    const detail = issues.map((issue) => `${issue.code}@${issue.jsonPath}`).join(", ");
    throw new Error(
      `生成器自检失败：${testCase.file} 应只违反恒等式 ${testCase.identity}，实际 ${detail}`,
    );
  }
  if (!issues.some((issue) => issue.code === testCase.code)) {
    throw new Error(
      `生成器自检失败：${testCase.file} 没有产生预期错误 ${testCase.code}，实际 ${issues
        .map((issue) => issue.code)
        .join(", ")}`,
    );
  }
  for (const issue of issues) {
    if (!issue.jsonPath.startsWith("$")) {
      throw new Error(`生成器自检失败：${testCase.file} 的 ${issue.code} 缺少 jsonPath`);
    }
  }
}

function writeJson(filePath: string, value: unknown): void {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function assertSceneInvalid(spec: VideoSpec, testCase: SceneInvalidCase): void {
  const result = safeParseSpec(spec);
  if (result.success) {
    throw new Error(`生成器自检失败：${testCase.file} 竟然通过了校验`);
  }
  const issues = result.error.issues;
  if (testCase.code !== undefined && !issues.some((issue) => issue.code === testCase.code)) {
    throw new Error(
      `生成器自检失败：${testCase.file} 没有产生预期错误 ${testCase.code}，实际 ${issues
        .map((issue) => issue.code)
        .join(", ")}`,
    );
  }
  if (testCase.code === undefined) {
    const located = issues.some(
      (issue) => issue.code.startsWith("SCHEMA_") && issue.jsonPath.endsWith("scene.archetype"),
    );
    if (!located) {
      throw new Error(
        `生成器自检失败：${testCase.file} 应产生 scene.archetype 结构错误，实际 ${issues
          .map((issue) => `${issue.code}@${issue.jsonPath}`)
          .join(", ")}`,
      );
    }
  }
  for (const issue of issues) {
    if (!issue.jsonPath.startsWith("$")) {
      throw new Error(`生成器自检失败：${testCase.file} 的 ${issue.code} 缺少 jsonPath`);
    }
  }
}

function main(): void {
  mkdirSync(VALID_DIR, { recursive: true });
  mkdirSync(INVALID_DIR, { recursive: true });

  const plans: FixturePlan[] = [
    {
      file: "spec-1ch-60s.json",
      id: videoId("fixture:1ch-60s"),
      revision: 1,
      title: "为什么天空是蓝的（单章 60s）",
      chapters: chapterPlans("1ch"),
    },
    {
      file: "spec-3ch-3min.json",
      id: videoId("fixture:3ch-3min"),
      revision: 3,
      title: "天空的颜色（三章 3min）",
      chapters: chapterPlans("3ch"),
    },
    {
      file: "spec-8ch-10min.json",
      id: videoId("fixture:8ch-10min"),
      revision: 7,
      title: "把散射讲透（八章 10min）",
      chapters: chapterPlans("8ch"),
    },
  ];

  const built: VideoSpec[] = [];

  for (const plan of plans) {
    const spec = buildSpec(plan);
    assertValid(spec, plan.file);
    writeJson(resolve(VALID_DIR, plan.file), spec);
    built.push(spec);
    const shots = spec.chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0);
    const words = spec.chapters.reduce((sum, chapter) => sum + chapter.measurement.words.length, 0);
    const samples = spec.chapters.reduce(
      (sum, chapter) => sum + chapter.measurement.asset.durationSamples,
      0,
    );
    console.log(
      `[fixtures] ${plan.file}: ${spec.chapters.length} 章 / ${words} 字 / ${shots} 镜 / ${roundDiv(
        samples * 1000,
        SAMPLE_RATE,
      )}ms`,
    );
  }

  // 坏样本从最小的合法样本派生，减小仓库体积（每个约 58KB）
  const base = built[0]!;
  for (const testCase of INVALID_CASES) {
    const mutated = structuredClone(base);
    mutated.id = videoId(`invalid:${testCase.file}`);
    mutated.title = `坏样本：${testCase.file}`;
    testCase.mutate(mutated);
    assertInvalid(mutated, testCase);
    writeJson(resolve(INVALID_DIR, testCase.file), mutated);
    console.log(`[fixtures] invalid/${testCase.file}: 违反恒等式 ${testCase.identity}（${testCase.code}）`);
  }

  // 含 scene 的 60s 样本：覆盖 M1 全部 6 个 block + 4 个生成元数据字段
  const sceneSpec = buildSpec({
    file: "spec-scene-60s.json",
    id: videoId("fixture:scene-60s"),
    revision: 2,
    title: "视觉系统冒烟（Scene / 6 blocks / 60s）",
    chapters: chapterPlans("1ch"),
  });
  sceneSpec.chapters.forEach((chapter) => {
    chapter.shots.forEach((shot, index) => attachSceneMetadata(shot, index));
  });
  assertValid(sceneSpec, "spec-scene-60s.json");
  writeJson(resolve(VALID_DIR, "spec-scene-60s.json"), sceneSpec);
  built.push(sceneSpec);
  {
    const shots = sceneSpec.chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0);
    const blocks = new Set(
      sceneSpec.chapters.flatMap((chapter) => chapter.shots.map((shot) => shot.scene!.archetype)),
    );
    console.log(
      `[fixtures] spec-scene-60s.json: ${sceneSpec.chapters.length} 章 / ${shots} 镜 / ${blocks.size} 个 block`,
    );
  }

  for (const testCase of SCENE_INVALID_CASES) {
    const mutated = structuredClone(sceneSpec);
    mutated.id = videoId(`invalid:${testCase.file}`);
    mutated.title = `坏样本：${testCase.file}`;
    testCase.mutate(mutated);
    assertSceneInvalid(mutated, testCase);
    writeJson(resolve(INVALID_DIR, testCase.file), mutated);
    console.log(`[fixtures] invalid/${testCase.file}: ${testCase.description}`);
  }
}

main();
