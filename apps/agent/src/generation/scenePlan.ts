/**
 * ScenePlan：LLM 只填语义，代码展开物理 Scene。
 *
 * LLM 可写：槽位、槽位文本、图标名、图表数据、运动预设、atWord、强调锚点。
 * 代码写：layer.id / z / 字号 / 颜色 / 形状 / 布局槽位 / 默认运动时长。
 *
 * 校验直接复用 @video/render 的 BLOCKS / blockManifest / validateScene：
 * 槽位与锚点只有一份真相源，不在 Agent 里复制第二份清单。
 */

import {
  MOTION_PRESETS,
  SceneSchema,
  sampleToFrame,
  spokenText,
  type Scene,
  type SceneLayer,
  type Word,
} from "@video/spec";
import {
  BLOCKS,
  blockManifest,
  validateScene,
  type BlockManifest,
  type SceneIssue,
} from "@video/render";
import { toolError } from "../director/errors.js";
import type { ShotPlanShot, ScenePlanShotRecord, SceneShotDraftInput, LayerDraft } from "./types.js";
import type { ScenePlanDraft, FreeformShotDraft, FreeformLayerDraft } from "./schemas.js";
import { numbersIn } from "./shotPlan.js";

const SIZE = { width: 1080, height: 1920 } as const;
const FPS = 30;
const ANCHOR_DEADLINE = 0.2;

function normalizedSpoken(text: string): string {
  return spokenText(text);
}

function bigramSimilarity(left: string, right: string): number {
  if (left.length === 0 || right.length === 0) return 0;
  const grams = (value: string): Set<string> => {
    const out = new Set<string>();
    for (let index = 0; index < value.length - 1; index += 1) {
      out.add(value.slice(index, index + 2));
    }
    return out;
  };
  const a = grams(left);
  const b = grams(right);
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const gram of a) if (b.has(gram)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

/**
 * 画面文字不能复读字幕。verify.stills 的 caption-duplication 以相似度判定，
 * 生成器这里主动把“长且与旁白高度重叠”的 text 层降成短 textRole 标签，
 * 避免 scenePlan.write 第一次产出就被静帧门拒绝。
 */
function repairCaptionDuplication(scene: Scene, shot: ShotPlanShot, words: readonly Word[]): void {
  const narration = normalizedSpoken(
    words
      .slice(shot.fromWord, shot.toWord + 1)
      .map((word) => word.t)
      .join(""),
  );
  if (narration.length < 8) return;

  for (const layer of scene.layers) {
    if (layer.kind !== "text") continue;
    const text = normalizedSpoken(layer.text);
    if (text.length < 8) continue;
    const duplicate =
      narration.includes(text) ||
      text.includes(narration) ||
      bigramSimilarity(text, narration) >= 0.6;
    if (duplicate) {
      layer.text = shot.textRole;
    }
  }
}

function layerKindName(kind: LayerDraft["kind"]): string {
  return kind;
}

function slotManifest(manifest: BlockManifest, slot: string) {
  return manifest.slots.find((item) => item.name === slot);
}

function sizeForSlot(slot: string, block: string): "hero" | "stat" | "title" | "body" | "label" {
  if (slot === "stat") return "stat";
  if (slot === "headline") return "hero";
  if (slot === "title") return block === "title-card" ? "hero" : "title";
  if (slot === "chapterNo" || slot === "kicker" || slot === "footnote" || slot === "source" || slot === "unit") {
    return "label";
  }
  if (slot === "label") return "title";
  if (
    slot.startsWith("item") ||
    slot === "leftBody" ||
    slot === "rightBody" ||
    slot === "subtitle" ||
    slot === "footnote"
  ) {
    return "body";
  }
  return "title";
}

function colorForSlot(slot: string): "fg" | "muted" | "accent" | undefined {
  if (slot === "takeaway" || slot === "rightTitle" || slot === "chapterNo") return "accent";
  if (
    slot === "kicker" ||
    slot === "footnote" ||
    slot === "source" ||
    slot === "leftTitle" ||
    slot === "leftBody"
  ) {
    return "muted";
  }
  return undefined;
}

function shapeFor(
  slot: string,
  block: string,
): {
  shape: "rect" | "circle" | "ring" | "line";
  fill?: "accent" | "surface" | "fg" | "none";
  alpha?: number;
  stroke?: "none" | "line" | "accent";
  radius?: "none" | "sm" | "md" | "full";
} {
  if (slot.startsWith("num")) {
    return { shape: "circle", fill: "accent", alpha: 0.2, stroke: "accent", radius: "full" };
  }
  if (slot === "divider" || slot === "rule" || slot === "rail" || slot === "underline") {
    return { shape: "line", fill: "accent", radius: "full" };
  }
  if (slot === "leftPanel") {
    return { shape: "rect", fill: "surface", alpha: 0.55, radius: "md" };
  }
  if (slot === "rightPanel") {
    return { shape: "rect", fill: "accent", alpha: 0.12, radius: "md" };
  }
  if (slot === "decoration") {
    return { shape: "ring", stroke: "accent" };
  }
  if (slot === "corner") {
    return { shape: "ring", stroke: "accent" };
  }
  if (slot === "block") {
    return { shape: "rect", fill: "accent", alpha: 0.2, stroke: "accent", radius: "md" };
  }
  if (slot === "backdrop") {
    return { shape: "rect", fill: "surface", alpha: 0.35, radius: "none" };
  }
  if (block === "title-card") {
    return { shape: "rect", fill: "accent", alpha: 0.2, radius: "md" };
  }
  return { shape: "rect", fill: "accent", alpha: 0.18, radius: "md" };
}

function zForKind(kind: LayerDraft["kind"]): number {
  if (kind === "text" || kind === "chart") return 3;
  if (kind === "icon" || kind === "image") return 2;
  return 1;
}

function assertMotion(shot: ShotPlanShot, layer: LayerDraft, index: number): void {
  if (!MOTION_PRESETS.includes(layer.motion.preset)) {
    throw toolError({
      code: "SCENE_UNKNOWN_PRESET",
      message: `镜头 ${shot.id} 的图层 ${index + 1} 使用了未知运动预设 ${String(layer.motion.preset)}`,
      path: `shots[${shot.id}].layers[${index}].motion.preset`,
      expected: MOTION_PRESETS.join(" / "),
      actual: String(layer.motion.preset),
      suggestion: "改用已注册的 12 个入场预设",
      nextActions: ["scenePlan.patch"],
    });
  }
  const atWord = layer.motion.atWord ?? shot.fromWord;
  if (atWord < shot.fromWord || atWord > shot.toWord) {
    throw toolError({
      code: "SCENE_ATWORD_OUT_OF_RANGE",
      message: `镜头 ${shot.id} 的 atWord(${atWord}) 越界：必须落在 [${shot.fromWord},${shot.toWord}]`,
      path: `shots[${shot.id}].layers[${index}].motion.atWord`,
      expected: `[${shot.fromWord},${shot.toWord}]`,
      actual: String(atWord),
      suggestion: "把锚点移到本镜词区间内",
      nextActions: ["scenePlan.patch"],
    });
  }
  const emphasis = layer.motion.emphasis;
  if (emphasis) {
    if (emphasis.atWord < shot.fromWord || emphasis.atWord > shot.toWord) {
      throw toolError({
        code: "SCENE_ATWORD_OUT_OF_RANGE",
        message: `镜头 ${shot.id} 的强调 atWord(${emphasis.atWord}) 越界`,
        path: `shots[${shot.id}].layers[${index}].motion.emphasis.atWord`,
        expected: `[${shot.fromWord},${shot.toWord}]`,
        actual: String(emphasis.atWord),
        suggestion: "强调锚点必须落在语义词上",
        nextActions: ["scenePlan.patch"],
      });
    }
  }
}

/** loop 只由代码给装饰层加；LLM 不能写 loop。 */
function loopFor(slot: string, kind: LayerDraft["kind"]): "float" | "pulse" | undefined {
  if (kind === "text") return undefined;
  if (slot === "decoration") return "float";
  if (slot === "corner") return "pulse";
  return undefined;
}

function buildLayer(
  shot: ShotPlanShot,
  draft: LayerDraft,
  index: number,
  manifest: BlockManifest,
): SceneLayer {
  const slot = slotManifest(manifest, draft.slot);
  if (!slot) {
    throw toolError({
      code: "SCENE_UNKNOWN_SLOT",
      message: `block ${manifest.id} 没有槽位 ${draft.slot}`,
      path: `shots[${shot.id}].layers[${index}].slot`,
      expected: manifest.slots.map((item) => item.name).join(" / "),
      actual: draft.slot,
      suggestion: "按 block manifest 选择槽位",
      nextActions: ["scenePlan.patch"],
    });
  }
  if (!slot.accepts.includes(draft.kind)) {
    throw toolError({
      code: "SCENE_UNKNOWN_SLOT",
      message: `槽位 ${draft.slot} 不接受 ${layerKindName(draft.kind)} 图层`,
      path: `shots[${shot.id}].layers[${index}].kind`,
      expected: slot.accepts.join(" / "),
      actual: draft.kind,
      suggestion: "换槽位或换图层类型",
      nextActions: ["scenePlan.patch"],
    });
  }
  if (draft.kind === "image") {
    throw toolError({
      code: "ASSET_NOT_AUTHORIZED",
      message: "M1 不使用图片主视觉 / 未授权素材",
      path: `shots[${shot.id}].layers[${index}]`,
      expected: "text / shape / icon / chart",
      actual: "image",
      suggestion: "改用形状、图标或图表；M2 再接授权图片",
      nextActions: ["scenePlan.patch"],
    });
  }
  assertMotion(shot, draft, index);

  const atWord = draft.motion.atWord ?? shot.fromWord;
  const loop = loopFor(draft.slot, draft.kind);
  const motion = {
    preset: draft.motion.preset,
    atWord,
    ...(loop ? { loop } : {}),
    ...(draft.motion.emphasis ? { emphasis: { ...draft.motion.emphasis } } : {}),
    ...(shot.revealPlan === "stagger-lines" && draft.kind === "text"
      ? { stagger: { unit: "line" as const } }
      : {}),
    ...(shot.revealPlan === "build-up" && draft.kind === "text"
      ? { stagger: { unit: "char" as const } }
      : {}),
  };

  const base = {
    id: `l${String(index + 1).padStart(2, "0")}`,
    slot: draft.slot,
    z: zForKind(draft.kind),
    motion,
  };

  if (draft.kind === "text") {
    if (!draft.text) {
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `镜头 ${shot.id} 的 text 层缺少 text`,
        path: `shots[${shot.id}].layers[${index}].text`,
        expected: "1–40 字",
        actual: "undefined",
        suggestion: "给文本层补 text",
        nextActions: ["scenePlan.patch"],
      });
    }
    const size = sizeForSlot(draft.slot, shot.block);
    const color = colorForSlot(draft.slot);
    return {
      ...base,
      kind: "text",
      text: draft.text,
      size,
      ...(color ? { color } : {}),
      weight: size === "body" || size === "label" ? "regular" : "black",
      maxLines: size === "hero" ? 2 : size === "stat" ? 1 : size === "label" ? 1 : 2,
    };
  }

  if (draft.kind === "shape") {
    return { ...base, kind: "shape", ...shapeFor(draft.slot, shot.block) };
  }

  if (draft.kind === "icon") {
    if (!draft.icon) {
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `镜头 ${shot.id} 的 icon 层缺少图标名`,
        path: `shots[${shot.id}].layers[${index}].icon`,
        expected: "ICON_NAMES 之一",
        actual: "undefined",
        suggestion: "补 icon 名",
        nextActions: ["scenePlan.patch"],
      });
    }
    return { ...base, kind: "icon", name: draft.icon as never, style: "line", strokeWidth: 1.6 };
  }

  if (!draft.chart) {
    throw toolError({
      code: "INPUT_SCHEMA_INVALID",
      message: `镜头 ${shot.id} 的 chart 层缺少图表数据`,
      path: `shots[${shot.id}].layers[${index}].chart`,
      expected: "type + series",
      actual: "undefined",
      suggestion: "补真实图表数据",
      nextActions: ["scenePlan.patch"],
    });
  }
  return { ...base, kind: "chart", chart: draft.chart as never };
}

function valuesOfChart(layer: LayerDraft): number[] {
  return layer.chart?.series.map((item) => item.value) ?? [];
}

function assertDataDiscipline(
  shot: ShotPlanShot,
  layers: readonly LayerDraft[],
  scriptText: string,
): void {
  const sourceNumbers = numbersIn(scriptText);
  const chartLayers = layers.filter((layer) => layer.kind === "chart");
  for (const layer of chartLayers) {
    for (const value of valuesOfChart(layer)) {
      if (value === 0) continue;
      if (!sourceNumbers.some((number) => Math.abs(number - value) < 1e-9)) {
        throw toolError({
          code: "DATA_UNVERIFIED",
          message: `镜头 ${shot.id} 的图表数值 ${value} 不在稿子里`,
          path: `shots[${shot.id}].layers`,
          expected: "图表数值必须来自稿子或用户提供的数据",
          actual: String(value),
          suggestion: "改成稿子里的真实数字，或删除图表",
          nextActions: ["scenePlan.patch"],
        });
      }
    }
  }

  if (shot.block === "data-chart") {
    const chart = layers.find((layer) => layer.kind === "chart");
    if (!chart || (chart.chart?.series.length ?? 0) < 2) {
      throw toolError({
        code: "DATA_UNVERIFIED",
        message: `镜头 ${shot.id} 使用 data-chart，但图表少于 2 组数据`,
        path: `shots[${shot.id}].layers`,
        expected: "≥2 组真实数据",
        actual: `${chart?.chart?.series.length ?? 0} 组`,
        suggestion: "单值改用 stat-slam",
        nextActions: ["scenePlan.patch"],
      });
    }
    const source = layers.find((layer) => layer.slot === "source" && layer.kind === "text");
    if (!source?.text) {
      throw toolError({
        code: "DATA_UNVERIFIED",
        message: `镜头 ${shot.id} 的 data-chart 缺少 source 出处`,
        path: `shots[${shot.id}].layers`,
        expected: "source 槽位写来源",
        actual: "无",
        suggestion: "补来源文本",
        nextActions: ["scenePlan.patch"],
      });
    }
  }

  if (shot.block === "stat-slam") {
    const stat = layers.find((layer) => layer.slot === "stat");
    if (stat?.kind === "text") {
      const values = numbersIn(stat.text ?? "");
      if (values.length === 0) {
        throw toolError({
          code: "DATA_UNVERIFIED",
          message: `镜头 ${shot.id} 的 stat-slam 主数字缺失`,
          path: `shots[${shot.id}].stat`,
          expected: "1 个真实数字",
          actual: stat.text ?? "",
          suggestion: "用稿子里的数字，或改 block",
          nextActions: ["scenePlan.patch"],
        });
      }
      for (const value of values) {
        if (!sourceNumbers.some((number) => Math.abs(number - value) < 1e-9)) {
          throw toolError({
            code: "DATA_UNVERIFIED",
            message: `镜头 ${shot.id} 的 stat-slam 数字 ${value} 不在稿子里`,
            path: `shots[${shot.id}].stat`,
            expected: "数字来自稿子",
            actual: String(value),
            suggestion: "改成真实数字",
            nextActions: ["scenePlan.patch"],
          });
        }
      }
    }
  }
}

function physicalScene(
  scene: Scene,
  shot: ShotPlanShot,
  words: readonly Word[],
  shotStartSample: number,
  shotEndSample: number,
  sampleRate: number,
): { scene: unknown; durationInFrames: number; sceneWords: Array<{ t: string; f: number; n: number }> } {
  const durationInFrames = Math.max(
    1,
    sampleToFrame(shotEndSample - shotStartSample, sampleRate, FPS),
  );
  const toFrame = (atWord: number) =>
    Math.max(0, sampleToFrame(words[atWord]!.startSample - shotStartSample, sampleRate, FPS));

  const layers = scene.layers.map((layer) => {
    const { atWord, emphasis, ...rest } = layer.motion;
    return {
      ...layer,
      motion: {
        ...rest,
        ...(atWord === undefined ? {} : { atFrame: toFrame(atWord) }),
        ...(emphasis === undefined
          ? {}
          : { emphasis: { preset: emphasis.preset, atFrame: toFrame(emphasis.atWord) } }),
      },
    };
  });

  const sceneWords: Array<{ t: string; f: number; n: number }> = [];
  for (let index = shot.fromWord; index <= shot.toWord; index += 1) {
    const word = words[index]!;
    const f = Math.max(0, sampleToFrame(word.startSample - shotStartSample, sampleRate, FPS));
    const next = words[index + 1];
    const endFrame =
      next && index < shot.toWord
        ? Math.max(f + 1, sampleToFrame(next.startSample - shotStartSample, sampleRate, FPS))
        : Math.max(f + 1, durationInFrames);
    sceneWords.push({ t: word.t, f, n: Math.max(1, endFrame - f) });
  }

  return {
    scene: { ...scene, layers },
    durationInFrames,
    sceneWords,
  };
}

function mapSceneIssue(shot: ShotPlanShot, issue: SceneIssue): never {
  const code =
    issue.code === "SCENE_TEXT_ONLY"
      ? "SCENE_PURE_TEXT"
      : issue.code === "SCENE_NO_ANCHOR"
        ? "SCENE_NO_ANCHOR"
        : issue.code;
  throw toolError({
    code,
    message: `镜头 ${shot.id}：${issue.message}`,
    path: `shots.${shot.id}.scene.${issue.path}`,
    expected: "通过 block manifest 槽位 / 文本溢出 / 视觉锚点校验",
    actual: issue.message,
    suggestion:
      code === "SCENE_NO_ANCHOR" || code === "SCENE_PURE_TEXT"
        ? "加 shape / icon / chart 锚点，或换 block"
        : "按 Issue 修槽位/文本",
    nextActions: ["scenePlan.patch"],
  });
}

function assertAnchorTiming(
  shot: ShotPlanShot,
  scene: Scene,
  anchors: readonly string[],
  words: readonly Word[],
  shotStartSample: number,
  shotEndSample: number,
): void {
  if (anchors.length === 0) {
    throw toolError({
      code: "SCENE_NO_ANCHOR",
      message: `镜头 ${shot.id} 没有合格视觉锚点`,
      path: `shots.${shot.id}.scene`,
      expected: "至少 1 个非文字层面积 ≥6% 安全区，或 chart",
      actual: "0 个锚点",
      suggestion: "加圆环/色块/图表/编号圆点",
      nextActions: ["scenePlan.patch"],
    });
  }
  const anchorSet = new Set(anchors);
  const anchorLayers = scene.layers.filter((layer) => anchorSet.has(layer.id));
  const atWords = anchorLayers.map((layer) => layer.motion.atWord ?? shot.fromWord);
  const earliest = Math.min(...atWords);
  const total = Math.max(1, shotEndSample - shotStartSample);
  const offset = Math.max(0, words[earliest]!.startSample - shotStartSample);
  if (offset / total > ANCHOR_DEADLINE) {
    throw toolError({
      code: "SCENE_ANCHOR_LATE",
      message: `镜头 ${shot.id} 的主视觉在 ${((offset / total) * 100).toFixed(1)}% 才出现（上限 20%）`,
      path: `shots.${shot.id}.scene.layers`,
      expected: "主视觉在镜头前 20% 入场",
      actual: `${((offset / total) * 100).toFixed(1)}%`,
      suggestion: "把锚点层的 atWord 提前到镜头开头附近",
      nextActions: ["scenePlan.patch"],
    });
  }
}

export interface BuildSceneInput {
  shot: ShotPlanShot;
  draft: SceneShotDraftInput;
  words: readonly Word[];
  shotStartSample: number;
  shotEndSample: number;
  sampleRate: number;
  scriptText: string;
}

export function buildSceneForShot(input: BuildSceneInput): Scene {
  const { shot, draft, words, shotStartSample, shotEndSample, sampleRate, scriptText } = input;
  const manifest = blockManifest(shot.block);
  if (!manifest) {
    throw toolError({
      code: "SCENE_UNKNOWN_BLOCK",
      message: `未知 block：${shot.block}`,
      path: `shots.${shot.id}.block`,
      expected: BLOCKS.map((block) => block.id).join(" / "),
      actual: shot.block,
      suggestion: "只使用 M1 已注册的 6 个 block",
      nextActions: ["shotPlan.patch"],
    });
  }

  assertDataDiscipline(shot, draft.layers, scriptText);

  const layers = draft.layers.map((layer, index) => buildLayer(shot, layer, index, manifest));
  const used = new Set(layers.map((layer) => layer.slot));
  for (const slot of manifest.slots) {
    if (slot.required && !used.has(slot.name)) {
      throw toolError({
        code: "SCENE_REQUIRED_SLOT",
        message: `镜头 ${shot.id} 缺少必填槽位 ${slot.name}`,
        path: `shots.${shot.id}.layers`,
        expected: slot.name,
        actual: [...used].join(" / "),
        suggestion: "补齐 block 的必填槽位",
        nextActions: ["scenePlan.patch"],
      });
    }
  }

  const nonText = layers.filter((layer) => layer.kind !== "text").length;
  if (nonText < manifest.minNonTextLayers) {
    throw toolError({
      code: "SCENE_PURE_TEXT",
      message: `镜头 ${shot.id} 是纯文字镜头`,
      path: `shots.${shot.id}.layers`,
      expected: `至少 ${manifest.minNonTextLayers} 个非文字层`,
      actual: `${nonText}`,
      suggestion: "加形状、图标或图表",
      nextActions: ["scenePlan.patch"],
    });
  }

  const scene: Scene = {
    archetype: shot.block,
    layers,
    ...(draft.backdrop ? { backdrop: draft.backdrop } : {}),
    ...(draft.camera ? { camera: draft.camera } : {}),
    ...(draft.transitionIn ? { transitionIn: draft.transitionIn } : {}),
    ...(draft.label ? { label: draft.label } : {}),
    ...(draft.ghost ? { ghost: draft.ghost } : {}),
  };

  repairCaptionDuplication(scene, shot, words);

  const parsed = SceneSchema.safeParse(scene);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw toolError({
      code: "INPUT_SCHEMA_INVALID",
      message: `镜头 ${shot.id} 的 scene schema 不合法：${first?.message ?? "unknown"}`,
      path: `shots.${shot.id}.scene.${first?.path.join(".") ?? ""}`,
      expected: "符合 @video/spec SceneSchema",
      actual: first?.message ?? "unknown",
      suggestion: "按 scene schema 修正",
      nextActions: ["scenePlan.patch"],
    });
  }

  const physical = physicalScene(
    scene,
    shot,
    words,
    shotStartSample,
    shotEndSample,
    sampleRate,
  );
  const check = validateScene(physical.scene as never, {
    durationInFrames: physical.durationInFrames,
    words: physical.sceneWords,
    size: SIZE,
  });
  if (!check.ok) {
    mapSceneIssue(shot, check.errors[0]!);
  }
  assertAnchorTiming(
    shot,
    scene,
    check.anchor?.anchors ?? [],
    words,
    shotStartSample,
    shotEndSample,
  );

  const narration = words
    .slice(shot.fromWord, shot.toWord + 1)
    .map((word) => word.t)
    .join("");
  const normalizedNarration = narration.replace(/\s/gu, "");
  if (normalizedNarration.length >= 8) {
    for (const layer of scene.layers) {
      if (
        layer.kind === "text" &&
        layer.text.replace(/\s/gu, "") === normalizedNarration
      ) {
        throw toolError({
          code: "SCENE_REPEAT_CAPTION",
          message: `镜头 ${shot.id} 的画面文字复读了整句字幕`,
          path: `shots.${shot.id}.scene.layers`,
          expected: "画面只放关键词/标签/结论，字幕由渲染层负责",
          actual: layer.text,
          suggestion: "删掉整句，改成 ≤2 行的关键词",
          nextActions: ["scenePlan.patch"],
        });
      }
    }
  }

  return scene;
}

export interface BuildScenePlanResult {
  records: ScenePlanShotRecord[];
  warnings: string[];
}

export interface FreeformSceneInput {
  shot: { id: string; fromWord: number; toWord: number };
  draft: FreeformShotDraft;
  words: readonly Word[];
  shotStartSample: number;
  shotEndSample: number;
  sampleRate: number;
  scriptText: string;
}

function freeformLayer(
  draft: FreeformLayerDraft,
  index: number,
  shot: { fromWord: number; toWord: number },
): SceneLayer {
  const atWord = Math.max(
    shot.fromWord,
    Math.min(shot.toWord, draft.motion.atWord ?? shot.fromWord),
  );
  const base = {
    id: `l${String(index + 1).padStart(2, "0")}`,
    slot: `free-l${String(index + 1).padStart(2, "0")}`,
    region: draft.region,
    ...(draft.opacity === undefined ? {} : { opacity: draft.opacity }),
    ...(draft.z === undefined ? {} : { z: draft.z }),
    motion: {
      preset: draft.motion.preset,
      atWord,
      ...(draft.motion.emphasis
        ? {
            emphasis: {
              preset: draft.motion.emphasis.preset,
              atWord: Math.max(
                shot.fromWord,
                Math.min(shot.toWord, draft.motion.emphasis.atWord),
              ),
            },
          }
        : {}),
    },
  };

  if (draft.kind === "text") {
    return {
      ...base,
      kind: "text",
      text: draft.text!,
      size: draft.size ?? "body",
      ...(draft.color ? { color: draft.color } : {}),
      ...(draft.align ? { align: draft.align } : {}),
      ...(draft.weight ? { weight: draft.weight } : {}),
      ...(draft.maxLines ? { maxLines: draft.maxLines } : {}),
    };
  }
  if (draft.kind === "shape") {
    return {
      ...base,
      kind: "shape",
      shape: draft.shape ?? "rect",
      ...(draft.fill ? { fill: draft.fill } : {}),
      ...(draft.alpha === undefined ? {} : { alpha: draft.alpha }),
      ...(draft.stroke ? { stroke: draft.stroke } : {}),
      ...(draft.radius ? { radius: draft.radius } : {}),
    };
  }
  if (draft.kind === "icon") {
    return {
      ...base,
      kind: "icon",
      name: draft.icon!,
      style: "line",
      strokeWidth: 1.6,
    };
  }
  return { ...base, kind: "chart", chart: draft.chart! };
}

export function buildFreeformScene(input: FreeformSceneInput): Scene {
  const { shot, draft, words, shotStartSample, shotEndSample, sampleRate, scriptText } = input;
  const sourceNumbers = numbersIn(scriptText);
  for (const layer of draft.layers) {
    if (layer.kind !== "chart") continue;
    for (const point of layer.chart?.series ?? []) {
      if (point.value === 0) continue;
      if (!sourceNumbers.some((number) => Math.abs(number - point.value) < 1e-9)) {
        throw toolError({
          code: "DATA_UNVERIFIED",
          message: `镜头 ${shot.id} 的图表数值 ${point.value} 不在稿子里`,
          path: `shots.${shot.id}.scene.layers`,
          expected: "图表数值必须来自稿子",
          actual: String(point.value),
          suggestion: "改成稿子里的真实数字，或删除图表",
          nextActions: ["scenes.retry"],
        });
      }
    }
  }

  const scene: Scene = SceneSchema.parse({
    archetype: "freeform",
    layers: draft.layers.map((layer, index) => freeformLayer(layer, index, shot)),
    ...(draft.backdrop ? { backdrop: draft.backdrop } : {}),
    ...(draft.camera ? { camera: draft.camera } : {}),
    ...(draft.transitionIn ? { transitionIn: draft.transitionIn } : {}),
    ...(draft.label ? { label: draft.label } : {}),
    ...(draft.ghost ? { ghost: draft.ghost } : {}),
  });

  const physical = physicalScene(
    scene,
    { id: shot.id, fromWord: shot.fromWord, toWord: shot.toWord } as ShotPlanShot,
    words,
    shotStartSample,
    shotEndSample,
    sampleRate,
  );
  const check = validateScene(physical.scene as never, {
    durationInFrames: physical.durationInFrames,
    words: physical.sceneWords,
    size: SIZE,
  });
  if (!check.ok) {
    const issue = check.errors[0]!;
    throw toolError({
      code: issue.code,
      message: issue.message,
      path: `shots.${shot.id}.scene.${issue.path}`,
      expected: "自由 Scene 通过 schema / 文本溢出 / 锚点校验",
      actual: issue.code,
      suggestion: "按错误调整 region 或图层",
      nextActions: ["scenes.retry"],
    });
  }

  const anchorIds = new Set(check.anchor?.anchors ?? []);
  const anchored = scene.layers.filter((layer) => anchorIds.has(layer.id));
  if (anchored.length > 0) {
    const earliest = Math.min(...anchored.map((layer) => layer.motion.atWord ?? shot.fromWord));
    const offset = Math.max(0, words[earliest]!.startSample - shotStartSample);
    const total = Math.max(1, shotEndSample - shotStartSample);
    if (offset / total > ANCHOR_DEADLINE) {
      throw toolError({
        code: "SCENE_ANCHOR_LATE",
        message: `镜头 ${shot.id} 的主视觉在 ${((offset / total) * 100).toFixed(1)}% 才出现（上限 20%）`,
        path: `shots.${shot.id}.scene.layers`,
        expected: "主视觉在镜头前 20% 入场",
        actual: `${((offset / total) * 100).toFixed(1)}%`,
        suggestion: "把锚点图层的 atWord 提前",
        nextActions: ["scenes.retry"],
      });
    }
  }

  return scene;
}

export function buildScenePlan(
  draft: ScenePlanDraft,
  shots: readonly ShotPlanShot[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
  scriptText: string,
): BuildScenePlanResult {
  const byShot = new Map<string, SceneShotDraftInput>();
  for (const item of draft.shots) {
    if (byShot.has(item.shotId)) {
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `scenePlan 为镜头 ${item.shotId} 生成了多条 scene`,
        path: "shots",
        expected: "每镜恰好 1 个 scene",
        actual: `重复 ${item.shotId}`,
        suggestion: "删除重复项",
        nextActions: ["scenePlan.write"],
      });
    }
    byShot.set(item.shotId, item);
  }

  const records: ScenePlanShotRecord[] = shots.map((shot, index) => {
    const item = byShot.get(shot.id);
    if (!item) {
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `镜头 ${shot.id} 没有 scenePlan 条目`,
        path: "shots",
        expected: shots.map((entry) => entry.id).join(" / "),
        actual: `缺少 ${shot.id}`,
        suggestion: "为每个镜头写 scene",
        nextActions: ["scenePlan.write"],
      });
    }
    const shotStartSample = words[shot.fromWord]!.startSample;
    const next = shots[index + 1];
    const shotEndSample = next ? words[next.fromWord]!.startSample : totalSamples;
    const scene = buildSceneForShot({
      shot,
      draft: item,
      words,
      shotStartSample,
      shotEndSample,
      sampleRate,
      scriptText,
    });
    return {
      shotId: shot.id,
      beatId: shot.beatId,
      primaryBeatId: shot.primaryBeatId,
      fromWord: shot.fromWord,
      toWord: shot.toWord,
      block: shot.block,
      visualClaim: shot.visualClaim,
      textRole: shot.textRole,
      scene,
      input: item,
    };
  });

  // 视觉节奏：配色/背景相同会让 verify.video 的镜头切分只看到 1 个长镜；
  // 这里按镜头轮换 backdrop，并给每镜一个 flash 入场，保证成片有可检测的硬切。
  // 最后一镜用更高强度 backdrop，避免暗色主题把结尾 0.5s 亮度压到 25 以下。
  const BACKDROPS = ["rings", "grid", "bands", "halo"] as const;
  records.forEach((record, index) => {
    const variant = BACKDROPS[index % BACKDROPS.length]!;
    const intensity = index === records.length - 1 ? 1 : 0.78;
    const backdrop = { variant, intensity };
    const transitionIn = { preset: "flash" as const };
    record.scene = { ...record.scene, backdrop, transitionIn };
    record.input = { ...record.input, backdrop, transitionIn };
  });

  const unknown = draft.shots.filter((item) => !shots.some((shot) => shot.id === item.shotId));
  const warnings = unknown.length > 0 ? [`scenePlan 忽略了 ${unknown.length} 个不存在的 shotId`] : [];

  // 复读：相邻镜头不放同一句画面文字。
  for (let index = 1; index < records.length; index += 1) {
    const previous = new Set(
      records[index - 1]!.scene.layers
        .flatMap((layer) => (layer.kind === "text" ? [layer.text.replace(/\s/gu, "")] : []))
        .filter((text) => text.length >= 6),
    );
    for (const layer of records[index]!.scene.layers) {
      if (layer.kind !== "text") continue;
      const text = layer.text.replace(/\s/gu, "");
      if (text.length >= 6 && previous.has(text)) {
        throw toolError({
          code: "SCENE_REPEAT_CAPTION",
          message: `镜头 ${records[index]!.shotId} 复读了上一镜的画面文字「${layer.text}」`,
          path: `shots.${records[index]!.shotId}.scene.layers`,
          expected: "相邻镜头不复读同一句文字",
          actual: layer.text,
          suggestion: "改写本镜关键词或换视觉载体",
          nextActions: ["scenePlan.patch"],
        });
      }
    }
  }

  return { records, warnings };
}

/** 从已有记录重建单个镜头（scenePlan.patch 用）。 */
export function rebuildSceneRecord(
  record: ScenePlanShotRecord,
  shot: ShotPlanShot,
  words: readonly Word[],
  sampleRate: number,
  shotStartSample: number,
  shotEndSample: number,
  scriptText: string,
): ScenePlanShotRecord {
  const scene = buildSceneForShot({
    shot,
    draft: record.input,
    words,
    shotStartSample,
    shotEndSample,
    sampleRate,
    scriptText,
  });
  return { ...record, scene };
}
