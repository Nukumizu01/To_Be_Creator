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

export const FreeformShotDraftSchema = z.strictObject({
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
