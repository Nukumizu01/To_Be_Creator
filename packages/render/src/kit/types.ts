/**
 * 渲染层物理模型（Motion Kit）。
 *
 * 与 Spec 的关系（design §9.1）：
 * - **Scene 契约唯一真相源是 `@video/spec`**（`packages/spec/src/scene.ts`）；
 * - 本文件不复制第二份 schema / 枚举，只用 `import type` 派生；
 * - 本地唯一的差异是时间字段：Spec 写 `motion.atWord`，渲染层只认 `motion.atFrame`；
 *   这个换算只发生在 `src/adapters/fromSpec.ts`。
 *
 * 因此这里出现 `atFrame` 是**物理形态**，不是第二份 Spec。
 */

import type {
  CameraPreset,
  ChartLayer as SpecChartLayer,
  EmphasisPreset,
  IconLayer as SpecIconLayer,
  IconName,
  ImageLayer as SpecImageLayer,
  SceneLayerKind as SpecLayerKind,
  LoopPreset,  Motion as SpecMotion,
  MotionPreset,
  Region,
  Scene as SpecScene,
  SceneArchetype,
  ShapeLayer as SpecShapeLayer,
  TextLayer as SpecTextLayer,
  TransitionPreset,
} from "@video/spec";

/** 版式 id（10 个 block 的联合；M1 只注册 6 个）。 */
export type ArchetypeId = SceneArchetype;

/** 图层类型（text / shape / icon / chart / image）。 */
export type LayerKind = SpecLayerKind;

export type { CameraPreset, EmphasisPreset, IconName, LoopPreset, MotionPreset, Region, TransitionPreset };

export type TextSize = SpecTextLayer["size"];
export type TextColor = NonNullable<SpecTextLayer["color"]>;
export type TextAlign = NonNullable<SpecTextLayer["align"]>;
export type TextWeight = NonNullable<SpecTextLayer["weight"]>;

/**
 * 物理运动：Spec 的 Motion 去掉 atWord，换成镜内相对帧 atFrame。
 * stagger 的 stepFrames 不来自 Spec，由代码按镜头时长派生，所以这里也不接收。
 */
export interface PhysicalMotion {
  preset: MotionPreset;
  /** 镜内相对帧；默认 0。 */
  atFrame?: number;
  speed?: SpecMotion["speed"];
  stagger?: {
    unit: "char" | "line";
  };
  /** 只允许背景 / 装饰循环；相位由 layer.id 哈希派生。 */
  loop?: LoopPreset | null;
  /** 每镜最多 1 次强调（由 Verify 检查；schema 只约束结构）。 */
  emphasis?: {
    preset: EmphasisPreset;
    atFrame: number;
  };
}

/** 兼容旧内部命名：运动 spec 就是物理运动。 */
export type MotionSpec = PhysicalMotion;
export type EmphasisSpec = NonNullable<PhysicalMotion["emphasis"]>;
export type StaggerSpec = NonNullable<PhysicalMotion["stagger"]>;

type WithPhysicalMotion<T extends { motion: unknown }> = Omit<T, "motion"> & {
  motion: PhysicalMotion;
};

export type TextLayer = WithPhysicalMotion<SpecTextLayer>;
export type ShapeLayer = WithPhysicalMotion<SpecShapeLayer>;
export type IconLayer = WithPhysicalMotion<SpecIconLayer>;
export type ChartLayer = WithPhysicalMotion<SpecChartLayer>;

/**
 * 图片层在渲染侧只认 `src`：
 * Spec 的 `assetId` 由 `AssetResolver` 在适配层解析成 `src`，渲染器不接触存储。
 */
export type ImageLayer = Omit<SpecImageLayer, "motion" | "assetId"> & {
  motion: PhysicalMotion;
  src: string;
};

export type Layer = TextLayer | ShapeLayer | IconLayer | ChartLayer | ImageLayer;

/** 物理 Scene：Spec Scene 的 layers 换成物理 layers。 */
export type Scene = Omit<SpecScene, "layers"> & {
  layers: Layer[];
};

export type SceneCamera = NonNullable<SpecScene["camera"]>;
export type SceneTransition = NonNullable<SpecScene["transitionIn"]>;
export type SceneBackdrop = NonNullable<SpecScene["backdrop"]>;

/** 图层默认层级：content=3 / decoration=1 / background=0。 */
const LAYER_ROLE_Z: Record<Layer["kind"], number> = {
  shape: 1,
  text: 3,
  icon: 2,
  chart: 3,
  image: 2,
};

export function layerZ(layer: Layer): number {
  return layer.z ?? LAYER_ROLE_Z[layer.kind];
}
