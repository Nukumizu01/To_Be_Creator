/**
 * Scene 的运行时校验（zod strict）。
 *
 * 规则（design §10）：
 * - 未知字段 / 未知枚举一律拒绝，不静默降级；
 * - 图层 1–12，文本 1–40 字，chart.series 1–12；
 * - region 必须是 4 个 0–1 的数，宽高 > 0。
 */

import { z } from "zod";
import {
  ARCHETYPES,
  BACKDROP_VARIANTS,
  CAMERA_PRESETS,
  EMPHASIS_PRESETS,
  LOOP_PRESETS,
  MOTION_PRESETS,
  TRANSITION_PRESETS,
} from "./types";

const ratio = z.number().min(0).max(1);

const RegionSchema = z.tuple([ratio, ratio, ratio, ratio]).superRefine((value, ctx) => {
  if (value[2] <= 0 || value[3] <= 0) {
    ctx.addIssue({ code: "custom", message: "region 的宽高必须 > 0" });
  }
});

const MotionSchema = z.strictObject({
  preset: z.enum(MOTION_PRESETS),
  atFrame: z.number().int().min(0).optional(),
  speed: z.enum(["fast", "normal", "slow"]).optional(),
  stagger: z
    .strictObject({
      unit: z.enum(["char", "line"]),
      stepFrames: z.number().int().min(1).max(120).optional(),
    })
    .optional(),
  exitAtFrame: z.number().int().min(0).optional(),
  exitPreset: z.enum(MOTION_PRESETS).optional(),
  loop: z.enum(LOOP_PRESETS).nullable().optional(),
  emphasis: z
    .strictObject({
      preset: z.enum(EMPHASIS_PRESETS),
      atFrame: z.number().int().min(0),
    })
    .optional(),
});

const BaseShape = {
  id: z.string().regex(/^l\d{2}$/, "layer.id 必须是 l01 形式"),
  slot: z.string().min(1),
  z: z.number().int().min(0).max(9).optional(),
  opacity: ratio.optional(),
  region: RegionSchema.optional(),
  motion: MotionSchema,
};

const TextLayerSchema = z.strictObject({
  ...BaseShape,
  kind: z.literal("text"),
  text: z.string().min(1).max(40),
  size: z.enum(["hero", "stat", "title", "body", "label"]),
  color: z.enum(["fg", "muted", "accent"]).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  weight: z.enum(["regular", "bold", "black"]).optional(),
  maxLines: z.number().int().min(1).max(4).optional(),
});

const ShapeLayerSchema = z.strictObject({
  ...BaseShape,
  kind: z.literal("shape"),
  shape: z.enum(["rect", "circle", "ring", "line", "triangle", "blob"]),
  fill: z.enum(["accent", "surface", "fg", "none"]).optional(),
  alpha: ratio.optional(),
  stroke: z.enum(["none", "line", "accent"]).optional(),
  radius: z.enum(["none", "sm", "md", "full"]).optional(),
});

const IconLayerSchema = z.strictObject({
  ...BaseShape,
  kind: z.literal("icon"),
  name: z.enum([
    "arrow-up",
    "arrow-right",
    "arrow-down",
    "check",
    "close",
    "clock",
    "brain",
    "target",
    "spark",
    "book",
    "chart",
    "users",
    "warning",
    "lightbulb",
    "heart",
    "globe",
    "play",
    "trend-up",
    "trend-down",
    "link",
    "lock",
    "search",
  ]),
  style: z.enum(["line", "solid"]).optional(),
  strokeWidth: z.number().min(0.5).max(6).optional(),
});

const ChartLayerSchema = z.strictObject({
  ...BaseShape,
  kind: z.literal("chart"),
  chart: z.strictObject({
    type: z.enum(["bar", "line", "pie", "counter"]),
    unit: z.string().min(1).max(8).optional(),
    series: z
      .array(
        z.strictObject({
          label: z.string().min(1).max(24),
          value: z.number(),
        }),
      )
      .min(1)
      .max(12),
  }),
});

const ImageLayerSchema = z.strictObject({
  ...BaseShape,
  kind: z.literal("image"),
  src: z.string().min(1),
  fit: z.enum(["cover", "contain"]).optional(),
  focalPoint: z.strictObject({ x: ratio, y: ratio }).optional(),
});

export const LayerSchema = z.discriminatedUnion("kind", [
  TextLayerSchema,
  ShapeLayerSchema,
  IconLayerSchema,
  ChartLayerSchema,
  ImageLayerSchema,
]);

export const SceneSchema = z.strictObject({
  archetype: z.enum(ARCHETYPES),
  layers: z.array(LayerSchema).min(1).max(12),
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
  backdrop: z
    .strictObject({
      variant: z.enum(BACKDROP_VARIANTS).optional(),
      intensity: ratio.optional(),
    })
    .optional(),
  label: z.string().min(1).max(24).optional(),
  ghost: z.string().min(1).max(12).optional(),
});
