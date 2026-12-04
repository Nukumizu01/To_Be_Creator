/**
 * Motion Kit 的数据模型（渲染侧物理形态）。
 *
 * 与 `docs/visual-modules-v0.2.md` 对应：
 * - kit 只描述「版式 / 图层 / 运动 / 转场」；
 * - 时间在渲染侧只有帧，`atFrame` 是**镜内相对帧**；
 * - spec 层的 `atWord → atFrame` 换算由适配器完成，模型永远不写帧。
 *
 * 原型阶段只实现 4 个版式与 12 个运动预设，但类型与注册表按可扩展方式设计：
 * 新增模块 = 新增 manifest + 组件 + golden，不改 DSL。
 */

export const ARCHETYPES = [
  "hero-statement",
  "stat-slam",
  "split-compare",
  "list-reveal",
] as const;
export type ArchetypeId = (typeof ARCHETYPES)[number];

export const LAYER_KINDS = ["text", "shape", "icon", "chart", "image"] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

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

/** 归一化区域：[x, y, w, h]，以整帧为基准，0–1。 */
export type Region = readonly [number, number, number, number];

export type TextSize = "hero" | "stat" | "title" | "body" | "label";
export type TextColor = "fg" | "muted" | "accent";
export type TextAlign = "left" | "center" | "right";
export type TextWeight = "regular" | "bold" | "black";

export interface StaggerSpec {
  unit: "char" | "line";
  /** 相邻元素的延迟帧；不写则按镜头帧数派生。 */
  stepFrames?: number;
}

export interface EmphasisSpec {
  preset: EmphasisPreset;
  atFrame: number;
}

export interface MotionSpec {
  preset: MotionPreset;
  /** 镜内相对帧；默认 0。 */
  atFrame?: number;
  speed?: "fast" | "normal" | "slow";
  stagger?: StaggerSpec;
  /** 出场（镜头尾部）：preset 复用入场表。 */
  exitAtFrame?: number;
  exitPreset?: MotionPreset;
  /** 持续循环；相位由 layer id 哈希派生，保证确定性。 */
  loop?: LoopPreset | null;
  emphasis?: EmphasisSpec;
}

export interface BaseLayer {
  id: string;
  slot: string;
  /** 0–9；默认 content=3 / decoration=1 / background=0。 */
  z?: number;
  opacity?: number;
  region?: Region;
  motion: MotionSpec;
}

export interface TextLayer extends BaseLayer {
  kind: "text";
  text: string;
  size: TextSize;
  color?: TextColor;
  align?: TextAlign;
  weight?: TextWeight;
  maxLines?: number;
}

export interface ShapeLayer extends BaseLayer {
  kind: "shape";
  shape: "rect" | "circle" | "ring" | "line" | "triangle" | "blob";
  fill?: "accent" | "surface" | "fg" | "none";
  alpha?: number;
  stroke?: "none" | "line" | "accent";
  radius?: "none" | "sm" | "md" | "full";
}

export type IconName =
  | "arrow-up"
  | "arrow-right"
  | "arrow-down"
  | "check"
  | "close"
  | "clock"
  | "brain"
  | "target"
  | "spark"
  | "book"
  | "chart"
  | "users"
  | "warning"
  | "lightbulb"
  | "heart"
  | "globe"
  | "play"
  | "trend-up"
  | "trend-down"
  | "link"
  | "lock"
  | "search";

export interface IconLayer extends BaseLayer {
  kind: "icon";
  name: IconName;
  style?: "line" | "solid";
  strokeWidth?: number;
}

export interface ChartSeriesItem {
  label: string;
  value: number;
}

export interface ChartLayer extends BaseLayer {
  kind: "chart";
  chart: {
    type: "bar" | "line" | "pie" | "counter";
    unit?: string;
    series: ChartSeriesItem[];
  };
}

export interface ImageLayer extends BaseLayer {
  kind: "image";
  /** public/ 下的绝对 src，由 AssetResolver 在适配层给出。 */
  src: string;
  fit?: "cover" | "contain";
  focalPoint?: { x: number; y: number };
}

export type Layer = TextLayer | ShapeLayer | IconLayer | ChartLayer | ImageLayer;

export interface SceneCamera {
  preset: CameraPreset;
  intensity?: "subtle" | "normal" | "strong";
}

export interface SceneTransition {
  preset: TransitionPreset;
  direction?: "left" | "right" | "up" | "down";
}

export const BACKDROP_VARIANTS = ["rings", "grid", "bands", "halo"] as const;
export type BackdropVariant = (typeof BACKDROP_VARIANTS)[number];

export interface SceneBackdrop {
  variant?: BackdropVariant;
  /** 0–1，默认 0.7。 */
  intensity?: number;
}

export interface Scene {
  archetype: ArchetypeId;
  layers: Layer[];
  camera?: SceneCamera;
  transitionIn?: SceneTransition;
  backdrop?: SceneBackdrop;
  /** 角标：章节 / 序号 / 栏目名，纯装饰。 */
  label?: string;
  /** 大字幽灵（如 “01”“3%”），放在背景层。 */
  ghost?: string;
}
