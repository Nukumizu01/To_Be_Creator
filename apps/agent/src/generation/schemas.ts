/**
 * LLM 侧输入 schema（只覆盖模型允许写的字段）。
 *
 * 时间字段一律不存在：Beat 只写词下标；ScenePlan 只写 atWord。
 * 代码派生字段（id / 帧 / region / 字号 / 布局）不在这里出现。
 */

import {
  BEAT_TYPES,
  CAMERA_PRESETS,
  EMPHASIS_PRESETS,
  ICON_NAMES,
  M1_SCENE_ARCHETYPES,
  MOTION_PRESETS,
  RegionSchema,
  SCENE_LAYER_KINDS,
  TRANSITION_PRESETS,
  BACKDROP_VARIANTS,
} from "@video/spec";
import {
  ANCHOR_MIN_SHARE,
  GROUP_LAYER_MIN_SHARE,
  GROUP_MIN_LAYERS,
  SAFE_AREA,
  SAFE_AREA_SHARE,
} from "@video/render";
import { z } from "zod";
import { TEXT_ROLES } from "./types.js";

/* ------------------------------------------------------------------ *
 * Beat
 * ------------------------------------------------------------------ */

export const BeatDraftSchema = z.strictObject({
  /** 章内绝对词下标，含。 */
  fromWord: z.number().int().min(0),
  /** 章内绝对词下标，含尾。 */
  toWord: z.number().int().min(0),
  beatType: z.enum(BEAT_TYPES),
  keyPhrase: z.string().min(1).max(40),
  intent: z.string().min(1).max(120),
  energy: z.enum(["low", "mid", "high"]),
});

export const BeatsDraftSchema = z.strictObject({
  beats: z.array(BeatDraftSchema).min(1).max(60),
});
export type BeatsDraft = z.infer<typeof BeatsDraftSchema>;

/* ------------------------------------------------------------------ *
 * ShotPlan
 * ------------------------------------------------------------------ */

export const RevealPlanSchema = z.enum([
  "on-first-word",
  "stagger-lines",
  "build-up",
  "reveal-then-emphasize",
]);

export const ShotPlanDraftShotSchema = z.strictObject({
  beatId: z.string().regex(/^bt\d{2,3}$/, "beatId 必须是 bt01 形式"),
  visualClaim: z.string().min(1).max(120),
  primaryCarrier: z.enum(["text", "shape", "icon", "chart", "image"]),
  block: z.enum(M1_SCENE_ARCHETYPES),
  textRole: z.enum(TEXT_ROLES),
  revealPlan: RevealPlanSchema,
  transitionIntent: z.enum(TRANSITION_PRESETS),
});

export const ShotPlanDraftSchema = z.strictObject({
  shots: z.array(ShotPlanDraftShotSchema).min(1).max(120),
});
export type ShotPlanDraft = z.infer<typeof ShotPlanDraftSchema>;

export const ShotPlanPatchSchema = z
  .strictObject({
    visualClaim: z.string().min(1).max(120).optional(),
    primaryCarrier: z.enum(["text", "shape", "icon", "chart", "image"]).optional(),
    block: z.enum(M1_SCENE_ARCHETYPES).optional(),
    textRole: z.enum(TEXT_ROLES).optional(),
    revealPlan: RevealPlanSchema.optional(),
    transitionIntent: z.enum(TRANSITION_PRESETS).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "patch 至少改一个字段");
export type ShotPlanPatch = z.infer<typeof ShotPlanPatchSchema>;

/* ------------------------------------------------------------------ *
 * ScenePlan
 * ------------------------------------------------------------------ */

export const ChartDraftSchema = z.strictObject({
  type: z.enum(["bar", "line", "pie", "counter"]),
  unit: z.string().min(1).max(8).optional(),
  series: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(24),
        value: z.number().finite(),
      }),
    )
    .min(1)
    .max(12),
});

export const MotionDraftSchema = z.strictObject({
  preset: z.enum(MOTION_PRESETS),
  atWord: z.number().int().min(0).optional(),
  emphasis: z
    .strictObject({
      preset: z.enum(EMPHASIS_PRESETS),
      atWord: z.number().int().min(0),
    })
    .optional(),
});

export const LayerDraftSchema = z.strictObject({
  slot: z.string().min(1).max(32),
  kind: z.enum(SCENE_LAYER_KINDS),
  text: z.string().min(1).max(40).optional(),
  icon: z.enum(ICON_NAMES).optional(),
  chart: ChartDraftSchema.optional(),
  motion: MotionDraftSchema,
});

export const SceneShotDraftSchema = z.strictObject({
  shotId: z.string().regex(/^sh\d{2,3}$/, "shotId 必须是 sh01 形式"),
  label: z.string().min(1).max(24).optional(),
  ghost: z.string().min(1).max(12).optional(),
  backdrop: z
    .strictObject({
      variant: z.enum(BACKDROP_VARIANTS).optional(),
      intensity: z.number().min(0).max(1).optional(),
    })
    .optional(),
  camera: z
    .strictObject({
      preset: z.enum(CAMERA_PRESETS),
      intensity: z.enum(["subtle", "normal", "strong"]).optional(),
    })
    .optional(),
  transitionIn: z
    .strictObject({
      preset: z.enum(TRANSITION_PRESETS),
      direction: z.enum(["left", "right", "up", "down"]).optional(),
    })
    .optional(),
  layers: z.array(LayerDraftSchema).min(1).max(12),
});

export const ScenePlanDraftSchema = z.strictObject({
  shots: z.array(SceneShotDraftSchema).min(1).max(120),
});
export type ScenePlanDraft = z.infer<typeof ScenePlanDraftSchema>;

/* ------------------------------------------------------------------ *
 * Freeform Scene（无 block / slot 模板）
 * ------------------------------------------------------------------ */

export const FreeformLayerDraftSchema = z.strictObject({
  /** 归一化区域：[x, y, w, h]，0–1；必须显式给出。 */
  region: RegionSchema,
  kind: z.enum(["text", "shape", "icon", "chart"]),
  text: z.string().min(1).max(40).optional(),
  icon: z.enum(ICON_NAMES).optional(),
  chart: ChartDraftSchema.optional(),
  /** 文本样式；不写时由代码给默认值。 */
  size: z.enum(["hero", "stat", "title", "body", "label"]).optional(),
  color: z.enum(["fg", "muted", "accent"]).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  weight: z.enum(["regular", "bold", "black"]).optional(),
  maxLines: z.number().int().min(1).max(4).optional(),
  /** 形状样式；不写时由代码给默认值。 */
  shape: z.enum(["rect", "circle", "ring", "line", "triangle", "blob"]).optional(),
  fill: z.enum(["accent", "surface", "fg", "none"]).optional(),
  alpha: z.number().min(0).max(1).optional(),
  stroke: z.enum(["none", "line", "accent"]).optional(),
  radius: z.enum(["none", "sm", "md", "full"]).optional(),
  opacity: z.number().min(0).max(1).optional(),
  z: z.number().int().min(0).max(9).optional(),
  motion: MotionDraftSchema,
});
export type FreeformLayerDraft = z.infer<typeof FreeformLayerDraftSchema>;

const SAFE_REGION = [SAFE_AREA.x, SAFE_AREA.y, SAFE_AREA.width, SAFE_AREA.height] as const;

function clippedShareOfSafeArea(region: readonly [number, number, number, number]): number {
  const left = Math.max(region[0], SAFE_REGION[0]);
  const top = Math.max(region[1], SAFE_REGION[1]);
  const right = Math.min(region[0] + region[2], SAFE_REGION[0] + SAFE_REGION[2]);
  const bottom = Math.min(region[1] + region[3], SAFE_REGION[1] + SAFE_REGION[3]);
  if (right <= left || bottom <= top) return 0;
  return ((right - left) * (bottom - top)) / SAFE_AREA_SHARE;
}

function unionShareOfSafeArea(regions: ReadonlyArray<readonly [number, number, number, number]>): number {
  if (regions.length === 0) return 0;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const region of regions) {
    left = Math.min(left, region[0]);
    top = Math.min(top, region[1]);
    right = Math.max(right, region[0] + region[2]);
    bottom = Math.max(bottom, region[1] + region[3]);
  }
  return clippedShareOfSafeArea([left, top, right - left, bottom - top]);
}

/**
 * 模型最常犯的错：写了 shape/icon，但缩在角落、面积不够，仍然算「纯文字画面」。
 * 在 schema 层就拦下来，callStructured 会把这条 feedback 回喂给模型重写，
 * 不用等 buildFreeformScene 抛错后整条会话 abort。
 */
/**
 * 大面积 fg 色块 + fg 文字 = 同色吞字。主题只有 fg / muted / accent 三层，
 * 没有「反色文字」，所以大背景块只能用 surface / accent，不能拿 fg 当底。
 */
function contrastProblem(layers: ReadonlyArray<FreeformLayerDraft>): string | null {
  const bigFg = layers.some(
    (layer) =>
      layer.kind === "shape" &&
      layer.fill === "fg" &&
      (layer.alpha ?? 1) >= 0.5 &&
      layer.region[2] * layer.region[3] >= 0.25,
  );
  if (!bigFg) return null;
  const fgText = layers.some(
    (layer) => layer.kind === "text" && (layer.color ?? "fg") === "fg",
  );
  if (!fgText) return null;
  return (
    "大面积 shape 用了 fill=fg 且 alpha≥0.5，会把同色 fg 文字吞掉；" +
    "背景块改用 fill=surface 或 accent（降低 alpha），或把文字 color 改成 accent/muted。"
  );
}

function visualAnchorProblem(layers: ReadonlyArray<FreeformLayerDraft>): string | null {
  if (layers.some((layer) => layer.kind === "chart")) return null;

  const nonText = layers.filter((layer) => layer.kind !== "text");
  if (nonText.length === 0) {
    return "纯文字镜头：至少需要 1 个 shape / icon / chart 作为视觉锚点。";
  }

  const single = nonText.some(
    (layer) => layer.kind !== "chart" && clippedShareOfSafeArea(layer.region) >= ANCHOR_MIN_SHARE,
  );
  if (single) return null;

  const group = nonText
    .filter((layer) => layer.kind === "shape" || layer.kind === "icon")
    .filter((layer) => clippedShareOfSafeArea(layer.region) >= GROUP_LAYER_MIN_SHARE);
  if (
    group.length >= GROUP_MIN_LAYERS &&
    unionShareOfSafeArea(group.map((layer) => layer.region)) >= ANCHOR_MIN_SHARE
  ) {
    return null;
  }

  return (
    "缺少合格视觉锚点：需要 1 个 chart，或 1 个与安全区交集 ≥6% 的 shape/icon，" +
    "或 ≥3 个 shape/icon 合计 ≥6%。把主视觉放大并放进安全区（x 6%–94%，y 8%–87.5%）。"
  );
}

export const FreeformShotDraftSchema = z
  .strictObject({
    shotId: z.string().regex(/^sh\d{2,3}$/, "shotId 必须是 sh01 形式"),
    label: z.string().min(1).max(24).optional(),
    ghost: z.string().min(1).max(12).optional(),
    backdrop: z
      .strictObject({
        variant: z.enum(BACKDROP_VARIANTS).optional(),
        intensity: z.number().min(0).max(1).optional(),
      })
      .optional(),
    camera: z
      .strictObject({
        preset: z.enum(CAMERA_PRESETS),
        intensity: z.enum(["subtle", "normal", "strong"]).optional(),
      })
      .optional(),
    transitionIn: z
      .strictObject({
        preset: z.enum(TRANSITION_PRESETS),
        direction: z.enum(["left", "right", "up", "down"]).optional(),
      })
      .optional(),
    layers: z.array(FreeformLayerDraftSchema).min(2).max(12),
  })
  .superRefine((value, ctx) => {
    const anchorProblem = visualAnchorProblem(value.layers);
    if (anchorProblem) ctx.addIssue({ code: "custom", message: anchorProblem, path: ["layers"] });
    const contrast = contrastProblem(value.layers);
    if (contrast) ctx.addIssue({ code: "custom", message: contrast, path: ["layers"] });
  });
export type FreeformShotDraft = z.infer<typeof FreeformShotDraftSchema>;

export const FreeformSceneDraftSchema = z.strictObject({
  shots: z.array(FreeformShotDraftSchema).min(1).max(120),
});
export type FreeformSceneDraft = z.infer<typeof FreeformSceneDraftSchema>;

export const ScenePlanPatchSchema = z
  .strictObject({
    label: z.string().min(1).max(24).optional(),
    ghost: z.string().min(1).max(12).optional(),
    backdrop: SceneShotDraftSchema.shape.backdrop.optional(),
    camera: SceneShotDraftSchema.shape.camera.optional(),
    transitionIn: SceneShotDraftSchema.shape.transitionIn.optional(),
    layers: z.array(LayerDraftSchema).min(1).max(12).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "patch 至少改一个字段");
export type ScenePlanPatch = z.infer<typeof ScenePlanPatchSchema>;
