/**
 * Motion Kit 注册表：模块的**唯一真相源**。
 *
 * 一份模块 = manifest（可发现、可校验、可生成 prompt/skill）+ 实现 + golden。
 * Agent 的 `kit.list` / `kit.describe` 工具和 `motion-director` skill 都从这里生成，
 * 不允许再手写一份 prompt 里的模块清单（会漂移）。
 */

import { resolveLayout } from "./layout";
import { enterFrames } from "./motion";
import {
  ARCHETYPES,
  MOTION_PRESETS,
  TRANSITION_PRESETS,
  type ArchetypeId,
  type Layer,
  type LayerKind,
  type MotionPreset,
  type Scene,
  type TransitionPreset,
} from "./types";
import { SceneSchema } from "./schema";

export interface ModuleManifest {
  id: string;
  name: string;
  /** 一句话：什么时候用它。 */
  when: string;
  tags: string[];
  since: string;
}

export interface SlotManifest {
  name: string;
  required: boolean;
  accepts: LayerKind[];
}

export interface BlockManifest extends ModuleManifest {
  tier: "block";
  archetype: ArchetypeId;
  slots: SlotManifest[];
  recommends: MotionPreset[];
  /** 常见误用，直接进 skill 的“不要这样用”。 */
  avoids: string[];
  example: string;
}

export interface MotionManifest extends ModuleManifest {
  tier: "motion";
  effect: string;
  fits: LayerKind[];
  /** 在 150 帧镜头里的默认时长（帧），由代码常量派生，仅供参考。 */
  defaultFrames: number;
}

export interface TransitionManifest extends ModuleManifest {
  tier: "transition";
  framesAt30: number;
  bridge: boolean;
  useWhen: string;
}

export interface BackdropManifest extends ModuleManifest {
  tier: "backdrop";
  variant: "rings" | "grid" | "bands" | "halo";
}

export type KitManifest =
  | BlockManifest
  | MotionManifest
  | TransitionManifest
  | BackdropManifest;

/* ------------------------------------------------------------------ *
 * 版式（blocks）
 * ------------------------------------------------------------------ */

const BLOCK_DETAIL: Record<
  ArchetypeId,
  Pick<BlockManifest, "name" | "when" | "tags" | "recommends" | "avoids" | "example">
> = {
  "hero-statement": {
    name: "全屏金句 / 反常识结论",
    when: "开场抛结论、章节转折、一句话主张；一个镜头只放一句话。",
    tags: ["开场", "金句", "观点", "章节"],
    recommends: ["mask-reveal", "rise", "blur-in", "pop"],
    avoids: ["不要塞超过 2 行标题", "不要同时放 3 个以上装饰层"],
    example: "「天才不是天赋」+ kicker「第 01 章 · 反常识」+ 一条强调线",
  },
  "stat-slam": {
    name: "数字冲击",
    when: "出现百分比、金额、年份、人数等关键数字；数字要能被记住。",
    tags: ["数据", "数字", "证据", "冲击"],
    recommends: ["count-up", "scale-in", "rise"],
    avoids: ["不要一个镜头放两个主角数字", "数字必须有单位或解释标签"],
    example: "「3%」+「的人能坚持一万小时」+ 来源脚注",
  },
  "split-compare": {
    name: "左右对比",
    when: "两个概念、前后状态、误区 vs 真相；左右必须对仗。",
    tags: ["对比", "误区", "前后", "二元"],
    recommends: ["slide-left", "slide-right", "rise", "scale-in"],
    avoids: ["左右字数不要差太多", "不要在对比镜里再塞第三个观点"],
    example: "左「一万小时 · 重复同一件事」/ 右「刻意练习 · 每次都加难度」",
  },
  "list-reveal": {
    name: "列表逐条揭示",
    when: "3–4 个并列要点；每条只讲一个信息增量。",
    tags: ["清单", "步骤", "要点", "方法"],
    recommends: ["rise", "fade", "type-on"],
    avoids: ["不要超过 4 条", "每条不超过 14 字"],
    example: "「四个开关」+ 目标 / 反馈 / 难度 / 复盘",
  },
};

function buildBlockManifests(): BlockManifest[] {
  return ARCHETYPES.map((archetype) => {
    const layout = resolveLayout(archetype, { width: 1080, height: 1920 });
    const slots = Object.entries(layout.slots).map(([name, slot]) => ({
      name,
      required: slot.required === true,
      accepts: slot.accepts,
    }));
    const detail = BLOCK_DETAIL[archetype];
    return {
      id: archetype,
      tier: "block",
      archetype,
      ...detail,
      slots,
      since: "0.2.0",
    } satisfies BlockManifest;
  });
}

export const BLOCKS: readonly BlockManifest[] = buildBlockManifests();

/* ------------------------------------------------------------------ *
 * 运动
 * ------------------------------------------------------------------ */

const MOTION_DETAIL: Record<
  MotionPreset,
  { name: string; effect: string; fits: LayerKind[]; when: string }
> = {
  fade: {
    name: "淡入",
    effect: "透明度 0→1",
    fits: ["text", "shape", "icon", "chart", "image"],
    when: "最稳的默认；不需要位移时",
  },
  rise: {
    name: "上浮",
    effect: "上移 + 淡入",
    fits: ["text", "icon", "chart"],
    when: "标题、要点、图表依次出现",
  },
  drop: {
    name: "下落",
    effect: "下移 + 淡入",
    fits: ["text", "icon"],
    when: "从上方压下来的结论",
  },
  "slide-left": {
    name: "左滑入",
    effect: "从右向左滑入",
    fits: ["text", "shape", "image"],
    when: "对比镜左侧、横向节奏",
  },
  "slide-right": {
    name: "右滑入",
    effect: "从左向右滑入",
    fits: ["text", "shape", "image"],
    when: "对比镜右侧、反向节奏",
  },
  "scale-in": {
    name: "缩放进入",
    effect: "0.86→1 + 淡入",
    fits: ["shape", "image", "chart"],
    when: "图形、图片、图表主视觉",
  },
  "mask-reveal": {
    name: "遮罩揭示",
    effect: "从左到右擦出",
    fits: ["text", "image"],
    when: "金句、章节标题；比淡入更有设计感",
  },
  "blur-in": {
    name: "模糊聚焦",
    effect: "模糊→清晰",
    fits: ["text", "image"],
    when: "强调“看清楚”的结论",
  },
  "type-on": {
    name: "逐字打字",
    effect: "按字逐个出现",
    fits: ["text"],
    when: "定义、代码、需要跟着读的短句",
  },
  "count-up": {
    name: "数字滚动",
    effect: "0→目标值",
    fits: ["text", "chart"],
    when: "stat 镜的主角数字",
  },
  "draw-path": {
    name: "路径描边",
    effect: "线条/图标逐步画出",
    fits: ["icon", "shape", "chart"],
    when: "时间线、箭头、趋势",
  },
  pop: {
    name: "弹入",
    effect: "带回弹的缩放",
    fits: ["shape", "icon", "text"],
    when: "卡点强调、贴纸感",
  },
};

export const MOTIONS: readonly MotionManifest[] = MOTION_PRESETS.map((preset) => {
  const detail = MOTION_DETAIL[preset];
  return {
    id: preset,
    tier: "motion",
    name: detail.name,
    effect: detail.effect,
    fits: detail.fits,
    when: detail.when,
    tags: ["motion"],
    defaultFrames: enterFrames(150, preset),
    since: "0.2.0",
  } satisfies MotionManifest;
});

/* ------------------------------------------------------------------ *
 * 转场与背景
 * ------------------------------------------------------------------ */

const TRANSITION_DETAIL: Record<
  TransitionPreset,
  { name: string; framesAt30: number; bridge: boolean; when: string }
> = {
  cut: { name: "硬切", framesAt30: 0, bridge: false, when: "默认；同一论点内部" },
  fade: { name: "交叉淡化", framesAt30: 8, bridge: true, when: "情绪转折、章节过渡" },
  "mask-wipe": { name: "遮罩擦除", framesAt30: 10, bridge: true, when: "并列结构、左右对比" },
  "whip-pan": { name: "甩镜", framesAt30: 8, bridge: true, when: "节奏加快、观点切换" },
  "zoom-through": { name: "推穿", framesAt30: 12, bridge: true, when: "章节切换、进入下一层" },
  flash: { name: "闪白", framesAt30: 6, bridge: true, when: "卡点、重音" },
};

export const TRANSITIONS: readonly TransitionManifest[] = TRANSITION_PRESETS.map((preset) => {
  const detail = TRANSITION_DETAIL[preset];
  return {
    id: preset,
    tier: "transition",
    name: detail.name,
    framesAt30: detail.framesAt30,
    bridge: detail.bridge,
    useWhen: detail.when,
    when: detail.when,
    tags: ["transition"],
    since: "0.2.0",
  } satisfies TransitionManifest;
});

export const BACKDROPS: readonly BackdropManifest[] = [
  { id: "rings", tier: "backdrop", variant: "rings", name: "轨道环", when: "观点、章节标题", tags: ["背景"], since: "0.2.0" },
  { id: "halo", tier: "backdrop", variant: "halo", name: "聚光晕", when: "数字、主角信息", tags: ["背景"], since: "0.2.0" },
  { id: "bands", tier: "backdrop", variant: "bands", name: "斜切色带", when: "对比、冲突", tags: ["背景"], since: "0.2.0" },
  { id: "grid", tier: "backdrop", variant: "grid", name: "网格", when: "清单、方法、理性内容", tags: ["背景"], since: "0.2.0" },
];

export const ALL_MODULES: readonly KitManifest[] = [...BLOCKS, ...MOTIONS, ...TRANSITIONS, ...BACKDROPS];

export function listModules(tier?: KitManifest["tier"]): KitManifest[] {
  return tier ? ALL_MODULES.filter((module) => module.tier === tier) : [...ALL_MODULES];
}

export function describeModule(id: string): KitManifest | undefined {
  return ALL_MODULES.find((module) => module.id === id);
}

/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

export interface SceneIssue {
  code: string;
  path: string;
  message: string;
}

export interface SceneCheckResult {
  ok: boolean;
  errors: SceneIssue[];
  warnings: string[];
}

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

export function validateScene(
  scene: Scene,
  options: { durationInFrames: number },
): SceneCheckResult {
  const errors: SceneIssue[] = [];
  const warnings: string[] = [];

  const parsed = SceneSchema.safeParse(scene);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: "SCENE_SCHEMA",
        path: `scene.${issue.path.join(".")}`,
        message: issue.message,
      });
    }
    return { ok: false, errors, warnings };
  }

  const layout = resolveLayout(scene.archetype, { width: 1080, height: 1920 });
  const used = new Set<string>();

  scene.layers.forEach((layer, index) => {
    const path = `scene.layers[${index}]`;
    const slot = layout.slots[layer.slot];
    if (!slot) {
      errors.push({
        code: "SCENE_SLOT_MISSING",
        path: `${path}.slot`,
        message: `版式 ${scene.archetype} 没有槽位 ${layer.slot}`,
      });
      return;
    }
    if (!slot.accepts.includes(layer.kind)) {
      errors.push({
        code: "SCENE_SLOT_KIND",
        path: `${path}.kind`,
        message: `槽位 ${layer.slot} 不接受 ${layer.kind}`,
      });
    }
    // 槽位默认唯一；带 region 覆盖的装饰层允许叠放（设计里的「微调」）。
    if (used.has(layer.slot) && !layer.region) {
      errors.push({
        code: "SCENE_SLOT_DUPLICATE",
        path: `${path}.slot`,
        message: `槽位 ${layer.slot} 被多个图层占用`,
      });
    }
    used.add(layer.slot);

    const at = layer.motion.atFrame ?? 0;
    if (at >= options.durationInFrames) {
      errors.push({
        code: "SCENE_ANCHOR",
        path: `${path}.motion.atFrame`,
        message: `atFrame ${at} 越界（镜头 ${options.durationInFrames} 帧）`,
      });
    }
    if (layer.motion.emphasis && layer.motion.emphasis.atFrame >= options.durationInFrames) {
      errors.push({
        code: "SCENE_ANCHOR",
        path: `${path}.motion.emphasis.atFrame`,
        message: `emphasis.atFrame 越界`,
      });
    }
    if (layer.kind === "text" && layer.text.length > 40) {
      errors.push({
        code: "SCENE_TEXT_LIMIT",
        path: `${path}.text`,
        message: "单层文本不得超过 40 字",
      });
    }
  });

  for (const [name, slot] of Object.entries(layout.slots)) {
    if (slot.required && !used.has(name)) {
      errors.push({
        code: "SCENE_REQUIRED_SLOT",
        path: `scene.layers`,
        message: `版式 ${scene.archetype} 缺少必有槽位 ${name}`,
      });
    }
  }

  const kinds = scene.layers.map((layer) => layer.kind);
  if (kinds.length > 8) warnings.push("单镜图层超过 8 个，渲染与可读性都会下降");

  return { ok: errors.length === 0, errors, warnings };
}

export class SceneValidationError extends Error {
  override name = "SceneValidationError";
  readonly code = "SCENE_INVALID";
  readonly errors: SceneIssue[];

  constructor(errors: SceneIssue[]) {
    super(`SCENE_INVALID: ${errors.map((issue) => `${issue.code} ${issue.message}`).join("; ")}`);
    this.errors = errors;
  }
}

export function assertScene(
  scene: Scene,
  options: { durationInFrames: number },
): Scene {
  const result = validateScene(scene, options);
  if (!result.ok) throw new SceneValidationError(result.errors);
  return scene;
}

/* ------------------------------------------------------------------ *
 * Skill 生成：注册表 → 可被 Agent 加载的知识
 * ------------------------------------------------------------------ */

export function skillMarkdown(): string {
  const blocks = BLOCKS.map((block) => {
    const list = block.slots
      .map((slot) => `\`${slot.name}\`${slot.required ? "（必填）" : ""} [${slot.accepts.join("/")}]`)
      .join("、");
    return [
      `### ${block.id} — ${block.name}`,
      `- 什么时候用：${block.when}`,
      `- 槽位：${list}`,
      `- 推荐运动：${block.recommends.join(" / ")}`,
      `- 不要：${block.avoids.join("；")}`,
      `- 例子：${block.example}`,
    ].join("\n");
  }).join("\n\n");

  const motions = MOTIONS.map(
    (motion) =>
      `- \`${motion.id}\`（${motion.name}）：${motion.effect}；适合 ${motion.fits.join("/")}；${motion.when}`,
  ).join("\n");

  const transitions = TRANSITIONS.map(
    (transition) =>
      `- \`${transition.id}\`（${transition.name}）：${transition.framesAt30} 帧 @30fps；${transition.useWhen}`,
  ).join("\n");

  return `# Skill：motion-director（由 kit 注册表生成，勿手改）

## 你的工作
把口播词流变成「版式 + 图层 + 运动 + 转场」的镜头序列。你只写内容、槽位、锚点与预设名；
帧号、时长、缓动、像素由渲染器决定。

## 硬规则
1. 每个镜头只表达一个信息点。
2. 一层一个槽位；必填槽位不能空。
3. 只写 \`atWord\`（章内绝对词下标），禁止写帧、毫秒、startFrame、durationInFrames。
4. 同一章同一个 archetype 连续不超过 3 次。
5. 转场只在语义变化时用，不要每个切点都加。
6. 图层 3–6 个最佳，超过 8 个会降质。

## 版式目录
${blocks}

## 运动预设
${motions}

## 转场
${transitions}

## 工作流
1. 先写 6 行以内的 visual plan：母题（rings/grid/bands/halo）、每个镜头一句话、节奏。
2. 输出 scene 数组；先跑 \`kit.validate\`，再渲 3 张 still（20% / 55% / 85%）。
3. 看 still：是否有主体、层级是否清楚、是否连续两镜同构。
4. 只改被指出的最小单元；不要重写整章。
`;
}
