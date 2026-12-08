/**
 * Scene 契约（Spec 0.4.0）。
 *
 * 唯一真相源：`docs/design-v1.0.md` v1.5 §5 / §9。
 * 渲染侧不得再维护一份 Scene 字段表；适配器只做 `atWord → atFrame` 换算。
 *
 * 三条硬边界：
 * 1. 时间锚点只有 `atWord`（章内绝对词下标），没有 `atFrame` / 毫秒 / 采样点。
 * 2. 图层 1–12，kind 固定为 text / shape / icon / chart / image。
 * 3. 枚举全部穷举：未知 block / slot 之外的枚举值直接失败，不静默降级。
 */

import { z } from "zod";
import { AssetIdSchema } from "./primitives.js";

/* ------------------------------------------------------------------ *
 * block（archetype）
 * ------------------------------------------------------------------ */

/**
 * 10 个视觉 block（design §9.3）。
 * M1 交付 6 个；其余 4 个先允许进 schema，渲染在 M2 补齐。
 */
export const SCENE_ARCHETYPES = [
  "hero-statement",
  "stat-slam",
  "split-compare",
  "list-reveal",
  "data-chart",
  "process",
  "diagram",
  "image-focus",
  "quote",
  "title-card",
  "freeform",
] as const;

export type SceneArchetype = (typeof SCENE_ARCHETYPES)[number];

/** M1 的 6 个 block（design §18：M1 先保 6 个核心 block × 2 比例）。 */
export const M1_SCENE_ARCHETYPES = [
  "hero-statement",
  "stat-slam",
  "split-compare",
  "list-reveal",
  "data-chart",
  "title-card",
] as const satisfies readonly SceneArchetype[];

/** M2 补齐的 4 个 block。 */
export const M2_SCENE_ARCHETYPES = [
  "process",
  "diagram",
  "image-focus",
  "quote",
] as const satisfies readonly SceneArchetype[];

/* ------------------------------------------------------------------ *
 * 图层与运动
 * ------------------------------------------------------------------ */

export const SCENE_LAYER_KINDS = ["text", "shape", "icon", "chart", "image"] as const;
export type SceneLayerKind = (typeof SCENE_LAYER_KINDS)[number];

/** 12 个入场预设（design §9.4）。 */
export const MOTION_PRESETS = [
  "fade",
  "rise",
  "drop",
  "slide-left",
  "slide-right",
  "scale-in",
  "mask-reveal",
  "blur-in",
  "type-on",
  "count-up",
  "draw-path",
  "pop",
] as const;
export type MotionPreset = (typeof MOTION_PRESETS)[number];

export const LOOP_PRESETS = ["float", "pulse", "drift"] as const;
export type LoopPreset = (typeof LOOP_PRESETS)[number];

export const EMPHASIS_PRESETS = ["pop", "shake", "glow", "underline"] as const;
export type EmphasisPreset = (typeof EMPHASIS_PRESETS)[number];

export const TRANSITION_PRESETS = [
  "cut",
  "fade",
  "mask-wipe",
  "whip-pan",
  "zoom-through",
  "flash",
] as const;
export type TransitionPreset = (typeof TRANSITION_PRESETS)[number];

export const CAMERA_PRESETS = ["none", "push-in", "pull-out", "pan-left", "pan-right"] as const;
export type CameraPreset = (typeof CAMERA_PRESETS)[number];

export const BACKDROP_VARIANTS = ["rings", "grid", "bands", "halo"] as const;
export type BackdropVariant = (typeof BACKDROP_VARIANTS)[number];

/** 归一化区域：[x, y, w, h]，0–1。渲染侧换算成像素，spec 不写死分辨率。 */
export const RegionSchema = z
  .tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
  ])
  .superRefine((value, ctx) => {
    if (value[2] <= 0 || value[3] <= 0) {
      ctx.addIssue({ code: "custom", message: "region 的宽高必须 > 0" });
    }
  });
export type Region = z.infer<typeof RegionSchema>;

/**
 * 图层运动。
 *
 * 只接受 `atWord`：章内绝对词下标，必须落在本镜 [fromWord, toWord]。
 * 不提供 `atFrame` / `exitAtFrame` / `stepFrames`；帧数由适配器派生。
 */
export const MotionSchema = z.strictObject({
  preset: z.enum(MOTION_PRESETS),
  /** 入场锚点；省略时视为本镜首字（atWord = shot.fromWord）。 */
  atWord: z.number().int().min(0).optional(),
  speed: z.enum(["fast", "normal", "slow"]).optional(),
  /** 逐字 / 逐行揭示；延迟帧由代码按镜头时长派生，spec 不写帧。 */
  stagger: z
    .strictObject({
      unit: z.enum(["char", "line"]),
    })
    .optional(),
  /** 只允许装饰 / 背景循环；相位由 layer.id 哈希派生。 */
  loop: z.enum(LOOP_PRESETS).nullable().optional(),
  /** 每镜最多 1 次强调（由 Verify 检查，schema 只约束结构）。 */
  emphasis: z
    .strictObject({
      preset: z.enum(EMPHASIS_PRESETS),
      atWord: z.number().int().min(0),
    })
    .optional(),
});
export type Motion = z.infer<typeof MotionSchema>;

const BaseLayerShape = {
  id: z.string().regex(/^l\d{2}$/, "layer.id 必须是 l01 形式"),
  /** 版式槽位；具体合法值由 block manifest 提供，spec 不做版式校验。 */
  slot: z.string().min(1).max(32),
  /** 0–9；默认 content=3 / decoration=1 / background=0。 */
  z: z.number().int().min(0).max(9).optional(),
  opacity: z.number().min(0).max(1).optional(),
  region: RegionSchema.optional(),
  motion: MotionSchema,
};

export const TextLayerSchema = z.strictObject({
  ...BaseLayerShape,
  kind: z.literal("text"),
  text: z.string().min(1).max(40),
  size: z.enum(["hero", "stat", "title", "body", "label"]),
  color: z.enum(["fg", "muted", "accent"]).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  weight: z.enum(["regular", "bold", "black"]).optional(),
  maxLines: z.number().int().min(1).max(4).optional(),
});
export type TextLayer = z.infer<typeof TextLayerSchema>;

export const ShapeLayerSchema = z.strictObject({
  ...BaseLayerShape,
  kind: z.literal("shape"),
  shape: z.enum(["rect", "circle", "ring", "line", "triangle", "blob"]),
  fill: z.enum(["accent", "surface", "fg", "none"]).optional(),
  alpha: z.number().min(0).max(1).optional(),
  stroke: z.enum(["none", "line", "accent"]).optional(),
  radius: z.enum(["none", "sm", "md", "full"]).optional(),
});
export type ShapeLayer = z.infer<typeof ShapeLayerSchema>;

export const ICON_NAMES = [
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
] as const;
export type IconName = (typeof ICON_NAMES)[number];

export const IconLayerSchema = z.strictObject({
  ...BaseLayerShape,
  kind: z.literal("icon"),
  name: z.enum(ICON_NAMES),
  style: z.enum(["line", "solid"]).optional(),
  strokeWidth: z.number().min(0.5).max(6).optional(),
});
export type IconLayer = z.infer<typeof IconLayerSchema>;

export const SceneChartSchema = z.strictObject({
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
});
export type SceneChart = z.infer<typeof SceneChartSchema>;

export const ChartLayerSchema = z.strictObject({
  ...BaseLayerShape,
  kind: z.literal("chart"),
  chart: SceneChartSchema,
});
export type ChartLayer = z.infer<typeof ChartLayerSchema>;

/** 图片层只存内容寻址 assetId；AssetResolver 在适配层给 src。 */
export const ImageLayerSchema = z.strictObject({
  ...BaseLayerShape,
  kind: z.literal("image"),
  assetId: AssetIdSchema,
  fit: z.enum(["cover", "contain"]).optional(),
  focalPoint: z
    .strictObject({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    })
    .optional(),
});
export type ImageLayer = z.infer<typeof ImageLayerSchema>;

export const LayerSchema = z.discriminatedUnion("kind", [
  TextLayerSchema,
  ShapeLayerSchema,
  IconLayerSchema,
  ChartLayerSchema,
  ImageLayerSchema,
]);
export type SceneLayer = z.infer<typeof LayerSchema>;

/* ------------------------------------------------------------------ *
 * Scene
 * ------------------------------------------------------------------ */

export const SceneSchema = z
  .strictObject({
    archetype: z.enum(SCENE_ARCHETYPES),
    layers: z.array(LayerSchema).min(1).max(12),
    /** 镜头内推拉摇移；不改变帧数，只改变画面取景。 */
    camera: z
      .strictObject({
        preset: z.enum(CAMERA_PRESETS),
        intensity: z.enum(["subtle", "normal", "strong"]).optional(),
      })
      .optional(),
    /** M1 只做镜头内入场模拟；M2 才是真 bridge（仍不改变总帧数）。 */
    transitionIn: z
      .strictObject({
        preset: z.enum(TRANSITION_PRESETS),
        direction: z.enum(["left", "right", "up", "down"]).optional(),
      })
      .optional(),
    backdrop: z
      .strictObject({
        variant: z.enum(BACKDROP_VARIANTS).optional(),
        intensity: z.number().min(0).max(1).optional(),
      })
      .optional(),
    /** 角标：章节 / 序号 / 栏目名，纯装饰。 */
    label: z.string().min(1).max(24).optional(),
    /** 大字幽灵（如 “01” / “3%”），放背景层。 */
    ghost: z.string().min(1).max(12).optional(),
  })
  .superRefine((scene, ctx) => {
    if (scene.archetype !== "freeform") return;
    scene.layers.forEach((layer, index) => {
      if (!layer.region) {
        ctx.addIssue({
          code: "custom",
          path: ["layers", index, "region"],
          message: "freeform scene 的每个图层都必须有 region",
        });
      }
      if (!/^(free|stage)-/.test(layer.slot)) {
        ctx.addIssue({
          code: "custom",
          path: ["layers", index, "slot"],
          message: "freeform scene 的 slot 必须使用 free- 或 stage- 前缀（不参与版式槽位）",
        });
      }
    });
  });
export type Scene = z.infer<typeof SceneSchema>;

/* ------------------------------------------------------------------ *
 * 生成元数据（不进渲染，只给 verify / trace / 预览用）
 * ------------------------------------------------------------------ */

/** 8 类 beat（design §4.5）。 */
export const BEAT_TYPES = [
  "hook",
  "claim",
  "evidence",
  "mechanism",
  "contrast",
  "process",
  "example",
  "payoff",
] as const;
export type BeatType = (typeof BEAT_TYPES)[number];
export const BeatTypeSchema = z.enum(BEAT_TYPES);

/* ------------------------------------------------------------------ *
 * 只读便利函数
 * ------------------------------------------------------------------ */

export type SceneAtWordRef = {
  layerId: string;
  /** 指向 motion.atWord 或 motion.emphasis.atWord 的 spec 路径片段。 */
  path: readonly string[];
  atWord: number;
  kind: "enter" | "emphasis";
};

/** 枚举一个 scene 里所有 atWord 锚点（不含默认值；省略的 atWord 不返回）。 */
export function collectSceneAtWords(scene: Scene): SceneAtWordRef[] {
  const refs: SceneAtWordRef[] = [];
  scene.layers.forEach((layer, index) => {
    if (layer.motion.atWord !== undefined) {
      refs.push({
        layerId: layer.id,
        path: ["layers", String(index), "motion", "atWord"],
        atWord: layer.motion.atWord,
        kind: "enter",
      });
    }
    if (layer.motion.emphasis !== undefined) {
      refs.push({
        layerId: layer.id,
        path: ["layers", String(index), "motion", "emphasis", "atWord"],
        atWord: layer.motion.emphasis.atWord,
        kind: "emphasis",
      });
    }
  });
  return refs;
}
