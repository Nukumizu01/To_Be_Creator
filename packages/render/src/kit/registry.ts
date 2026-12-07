/**
 * Motion Kit 注册表：模块的**唯一真相源**。
 *
 * 一份模块 = manifest（可发现、可校验、可生成 prompt/skill）+ 实现 + golden。
 * Agent 的 `kit.list` / `kit.describe` 工具和 `motion-director` skill 都从这里生成，
 * 不允许再手写一份 prompt 里的模块清单（会漂移）。
 *
 * M1 只注册 6 个 block；`process` / `diagram` / `image-focus` / `quote` 进 M2，
 * 未注册的 archetype 在 `validateScene` 与适配层都直接失败。
 */

import {
  BACKDROP_VARIANTS,
  M1_SCENE_ARCHETYPES,
  MOTION_PRESETS,
  TRANSITION_PRESETS,
  type MotionPreset,
} from "@video/spec";
import { checkAnchor, type AnchorCheck } from "./anchor";
import { M1_BLOCK_EXAMPLES, M1_STORYBOARD_THEME, type M1Archetype } from "./examples";
import { LayoutNotImplementedError, regionPx, resolveLayout } from "./layout";
import { enterFrames } from "./motion";
import { validatePhysicalScene } from "./sceneTime";
import { fitText } from "../text/fit";
import { resolveTheme } from "../theme";
import type { Layer, LayerKind, Scene } from "./types";

export const KIT_MANIFEST_VERSION = "1.0.0";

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
  archetype: M1Archetype;
  slots: SlotManifest[];
  /** 每个 scene 至少 1 个非文字层（纯文字 0 容忍）。 */
  minNonTextLayers: number;
  /** 可承担视觉锚点的槽位；最终仍以几何校验为准。 */
  anchorSlots: string[];
  recommends: MotionPreset[];
  /** 常见误用，直接进 skill 的“不要这样用”。 */
  avoids: string[];
  example: string;
  /** 可执行的 golden 样例（物理 Scene；atFrame 为镜内相对帧）。 */
  exampleScene: Scene;
  supportedSizes: Array<{ width: number; height: number }>;
}

export interface MotionManifest extends ModuleManifest {
  tier: "motion";
  name: string;
  effect: string;
  fits: LayerKind[];
  /** 在 150 帧镜头里的默认时长（帧），由代码常量派生，仅供参考。 */
  defaultFrames: number;
}

export interface TransitionManifest extends ModuleManifest {
  tier: "transition";
  name: string;
  framesAt30: number;
  bridge: boolean;
  when: string;
}

export interface BackdropManifest extends ModuleManifest {
  tier: "backdrop";
  name: string;
  variant: "rings" | "grid" | "bands" | "halo";
}

export type KitManifest = BlockManifest | MotionManifest | TransitionManifest | BackdropManifest;

/* ------------------------------------------------------------------ *
 * 版式（blocks）
 * ------------------------------------------------------------------ */

const M1_SIZES = [{ width: 1080, height: 1920 }] as const;

const BLOCK_DETAIL: Record<
  M1Archetype,
  Pick<
    BlockManifest,
    "name" | "when" | "tags" | "recommends" | "avoids" | "example" | "anchorSlots"
  >
> = {
  "hero-statement": {
    name: "全屏金句 / 反常识结论",
    when: "开场抛结论、章节转折、一句话主张；一个镜头只放一句话。",
    tags: ["开场", "金句", "观点", "章节"],
    anchorSlots: ["decoration", "rule"],
    recommends: ["mask-reveal", "rise", "blur-in", "pop"],
    avoids: [
      "不要只放一条 1px 下划线：细线不算锚点",
      "不要塞超过 2 行标题",
      "ghost / label 不算锚点",
    ],
    example: "「天才不是天赋」+ kicker「第 01 章」+ 粗环 / 大色块 + 一条强调线",
  },
  "stat-slam": {
    name: "数字冲击",
    when: "出现百分比、金额、年份、人数等关键数字；数字要能被记住。",
    tags: ["数据", "数字", "证据", "冲击"],
    anchorSlots: ["stat", "corner"],
    recommends: ["count-up", "scale-in", "rise"],
    avoids: ["不要一个镜头放两个主角数字", "数字必须有单位或解释标签", "不要只放数字文本：用 chart counter / 环"],
    example: "「3%」counter +「的人能坚持一万小时」+ 来源脚注 + 角标环",
  },
  "split-compare": {
    name: "左右对比",
    when: "两个概念、前后状态、误区 vs 真相；左右必须对仗。",
    tags: ["对比", "误区", "前后", "二元"],
    anchorSlots: ["leftPanel", "rightPanel", "divider", "decoration"],
    recommends: ["slide-left", "slide-right", "rise", "scale-in"],
    avoids: ["左右字数不要差太多", "不要在对比镜里再塞第三个观点", "只有中缝细线不算锚点"],
    example: "左「一万小时」/ 右「刻意练习」+ 两侧色块 + 中缝线",
  },
  "list-reveal": {
    name: "列表逐条揭示",
    when: "3–4 个并列要点；每条只讲一个信息增量。",
    tags: ["清单", "步骤", "要点", "方法"],
    anchorSlots: ["num1", "num2", "num3", "num4", "rail"],
    recommends: ["rise", "fade", "type-on"],
    avoids: ["不要超过 4 条", "每条不超过 14 字", "只放文字列表不算锚点：编号圆点必须可见"],
    example: "「四个开关」+ 01–04 编号圆点 + 目标 / 反馈 / 难度 / 复盘",
  },
  "data-chart": {
    name: "真实数据图表",
    when: "有 ≥2 组真实数据；数值来自稿子或用户提供的数据。",
    tags: ["图表", "数据", "证据", "趋势"],
    anchorSlots: ["chart"],
    recommends: ["draw-path", "rise"],
    avoids: ["无来源不画图", "不要伪造趋势", "不要 3D / 装饰化图表"],
    example: "柱状图「红光 33 / 绿光 62 / 蓝光 100」+ 来源「瑞利散射」",
  },
  "title-card": {
    name: "章节标题 / 转场卡",
    when: "章节开场、转场、收尾；一个镜头只放一个章节信息。",
    tags: ["章节", "转场", "标题", "结构"],
    anchorSlots: ["block", "chapterNo", "decoration"],
    recommends: ["mask-reveal", "pop"],
    avoids: ["只放 logo + 标题", "标题过长（>2 行）", "停留超过 2.5s"],
    example: "「第一章」+「反常识」+ 大色块 / 章节数字",
  },
};

function buildBlockManifests(): BlockManifest[] {
  return M1_SCENE_ARCHETYPES.map((archetype) => {
    const layout = resolveLayout(archetype, M1_SIZES[0]);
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
      minNonTextLayers: 1,
      exampleScene: M1_BLOCK_EXAMPLES[archetype],
      supportedSizes: [...M1_SIZES],
      since: "1.0.0",
    } satisfies BlockManifest;
  });
}

export const BLOCKS: readonly BlockManifest[] = buildBlockManifests();
export const KIT_BLOCK_IDS = BLOCKS.map((block) => block.archetype);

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
    since: "1.0.0",
  } satisfies MotionManifest;
});

/* ------------------------------------------------------------------ *
 * 转场与背景
 * ------------------------------------------------------------------ */

const TRANSITION_DETAIL: Record<
  (typeof TRANSITION_PRESETS)[number],
  { name: string; framesAt30: number; bridge: boolean; when: string }
> = {
  cut: { name: "硬切", framesAt30: 0, bridge: false, when: "默认；同一论点内部" },
  fade: { name: "交叉淡化", framesAt30: 8, bridge: false, when: "M1 镜头内入场模拟" },
  "mask-wipe": { name: "遮罩擦除", framesAt30: 10, bridge: false, when: "M1 镜头内入场模拟" },
  "whip-pan": { name: "甩镜", framesAt30: 8, bridge: false, when: "M1 镜头内入场模拟" },
  "zoom-through": { name: "推穿", framesAt30: 12, bridge: false, when: "M1 镜头内入场模拟" },
  flash: { name: "闪白", framesAt30: 6, bridge: false, when: "M1 镜头内入场模拟" },
};

export const TRANSITIONS: readonly TransitionManifest[] = TRANSITION_PRESETS.map((preset) => {
  const detail = TRANSITION_DETAIL[preset];
  return {
    id: preset,
    tier: "transition",
    name: detail.name,
    framesAt30: detail.framesAt30,
    bridge: detail.bridge,
    when: detail.when,
    tags: ["transition"],
    since: "1.0.0",
  } satisfies TransitionManifest;
});

export const BACKDROPS: readonly BackdropManifest[] = BACKDROP_VARIANTS.map((variant) => {
  const names: Record<(typeof BACKDROP_VARIANTS)[number], { name: string; when: string }> = {
    rings: { name: "轨道环", when: "观点、章节标题" },
    halo: { name: "聚光晕", when: "数字、主角信息" },
    bands: { name: "斜切色带", when: "对比、冲突" },
    grid: { name: "网格", when: "清单、方法、理性内容" },
  };
  return {
    id: variant,
    tier: "backdrop",
    variant,
    name: names[variant].name,
    when: names[variant].when,
    tags: ["背景"],
    since: "1.0.0",
  } satisfies BackdropManifest;
});

export const ALL_MODULES: readonly KitManifest[] = [...BLOCKS, ...MOTIONS, ...TRANSITIONS, ...BACKDROPS];

export function listModules(tier?: KitManifest["tier"]): KitManifest[] {
  return tier ? ALL_MODULES.filter((module) => module.tier === tier) : [...ALL_MODULES];
}

export function describeModule(id: string): KitManifest | undefined {
  return ALL_MODULES.find((module) => module.id === id);
}

export function blockManifest(id: string): BlockManifest | undefined {
  return BLOCKS.find((block) => block.id === id);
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
  anchor: AnchorCheck | null;
}

const TEXT_BASE: Record<"hero" | "stat" | "title" | "body" | "label", (minSide: number, height: number) => number> =
  {
    hero: (minSide) => Math.round(minSide * 0.108),
    stat: (minSide) => Math.round(minSide * 0.185),
    title: (minSide) => Math.round(minSide * 0.078),
    body: (minSide) => Math.round(minSide * 0.036),
    label: (minSide) => Math.round(minSide * 0.034),
  };

function checkTextOverflow(
  scene: Scene,
  layout: ReturnType<typeof resolveLayout> | null,
  size: { width: number; height: number },
): SceneIssue[] {
  const tokens = resolveTheme(M1_STORYBOARD_THEME, size);
  const issues: SceneIssue[] = [];
  scene.layers.forEach((layer, index) => {
    if (layer.kind !== "text") return;
    const slot = layout?.slots[layer.slot];
    const region = layer.region ?? slot?.region;
    if (!region) return;
    const rect = regionPx(region, size);
    const base = TEXT_BASE[layer.size](tokens.minSide, size.height);
    const maxLines =
      layer.maxLines ?? (layer.size === "hero" ? 3 : layer.size === "stat" ? 1 : 2);
    const fit = fitText({
      text: layer.text,
      maxWidth: rect.width,
      maxHeight: rect.height,
      maxLines,
      baseFontSize: base,
      minFontSize: Math.max(14, Math.round(base * 0.38)),
      lineHeight: 1.16,
    });
    if (!fit.fits) {
      issues.push({
        code: "SCENE_TEXT_OVERFLOW",
        path: `scene.layers[${index}].text`,
        message: `文本「${layer.text}」在槽位 ${layer.slot} 放不下（${maxLines} 行 / ${rect.width}×${rect.height}px）`,
      });
    }
  });
  return issues;
}

/** 一份 scene 的全部硬规则校验（schema / block / slots / overflow / anchor）。 */
export function validateScene(
  scene: Scene,
  options: {
    durationInFrames: number;
    /** 物理词流；用于把 atFrame 映射回 atWord 走 Spec schema。 */
    words?: SceneWords;
    /** 只做 9:16；省略时按 1080×1920。 */
    size?: { width: number; height: number };
  },
): SceneCheckResult {
  const errors: SceneIssue[] = [];
  const warnings: string[] = [];
  const size = options.size ?? { width: 1080, height: 1920 };
  const freeform = scene.archetype === "freeform";

  if (!freeform && !(KIT_BLOCK_IDS as readonly string[]).includes(scene.archetype)) {
    errors.push({
      code: "SCENE_BLOCK_NOT_IMPLEMENTED",
      path: "scene.archetype",
      message: `M1 未注册 block ${scene.archetype}；M1 只有 ${KIT_BLOCK_IDS.join(" / ")}`,
    });
    return { ok: false, errors, warnings, anchor: null };
  }

  const parsed = validatePhysicalScene(scene, options.words ?? []);
  if (!parsed.ok) {
    errors.push(...parsed.errors);
  }

  let layout: ReturnType<typeof resolveLayout> | null = null;
  if (!freeform) {
    try {
      layout = resolveLayout(scene.archetype, size);
    } catch (error) {
      if (error instanceof LayoutNotImplementedError) {
        errors.push({ code: error.code, path: "scene.archetype", message: error.message });
      } else {
        throw error;
      }
    }
    if (!layout) return { ok: false, errors, warnings, anchor: null };
  }

  const used = new Set<string>();
  scene.layers.forEach((layer, index) => {
    const path = `scene.layers[${index}]`;
    if (layout) {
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
    } else if (!layer.region) {
      errors.push({
        code: "SCENE_REGION_MISSING",
        path: `${path}.region`,
        message: "freeform scene 的图层必须有 region",
      });
    }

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

  if (layout) {
    for (const [name, slot] of Object.entries(layout.slots)) {
      if (slot.required && !used.has(name)) {
        errors.push({
          code: "SCENE_REQUIRED_SLOT",
          path: `scene.layers`,
          message: `版式 ${scene.archetype} 缺少必有槽位 ${name}`,
        });
      }
    }
  }

  if (scene.layers.length > 11) warnings.push("单镜图层接近上限 12，检查是否可合并");

  const nonText = scene.layers.filter((layer) => layer.kind !== "text").length;
  if (nonText < 1) {
    errors.push({
      code: "SCENE_TEXT_ONLY",
      path: "scene.layers",
      message: "纯文字镜头：至少需要 1 个非文字层（纯文字 0 容忍）",
    });
  }

  errors.push(...checkTextOverflow(scene, layout, size));

  let anchor: AnchorCheck | null = null;
  try {
    anchor = checkAnchor(scene, { size });
    if (!anchor.ok && anchor.issue) {
      errors.push({ code: anchor.issue.code, path: anchor.issue.path, message: anchor.issue.message });
    } else if (anchor.ok && anchor.area < 0.08) {
      warnings.push(`锚点面积 ${anchor.areaPct.toFixed(1)}% 接近下限 6%`);
    }
  } catch (error) {
    if (error instanceof LayoutNotImplementedError) {
      errors.push({ code: error.code, path: "scene.archetype", message: error.message });
    } else {
      throw error;
    }
  }

  return { ok: errors.length === 0, errors, warnings, anchor };
}

/** `validateScene` 的词流入参别名，避免与 Spec 的 Word 类型混淆。 */
export type SceneWords = ReadonlyArray<{ t: string; f: number; n: number }>;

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
  options: { durationInFrames: number; words?: SceneWords; size?: { width: number; height: number } },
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
      `- 锚点槽位：${block.anchorSlots.map((slot) => `\`${slot}\``).join("、")}`,
      `- 最少非文字层：${block.minNonTextLayers}`,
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
      `- \`${transition.id}\`（${transition.name}）：${transition.framesAt30} 帧 @30fps；${transition.when}`,
  ).join("\n");

  return `# Skill：motion-director（由 kit 注册表生成，勿手改）

## 你的工作
把口播词流变成「版式 + 图层 + 运动 + 转场」的镜头序列。你只写内容、槽位、锚点与预设名；
帧号、时长、缓动、像素由渲染器决定。

## 硬规则
1. 每个镜头只表达一个信息点。
2. 一层一个槽位；必填槽位不能空。
3. 只写 \`atWord\`（章内绝对词下标），禁止写帧、毫秒、startFrame、durationInFrames。
4. **每镜必须有合格视觉锚点**：单层 ≥6% 安全区，或 chart/image，或 ≥3 形状/箭头合计 ≥6%。
5. 纯文字 0 容忍；1px 细线、背景、单独 logo、ghost/label 都不算锚点。
6. M1 只有 6 个 block：${KIT_BLOCK_IDS.join(" / ")}；process/diagram/image-focus/quote 在 M2。
7. 图层 3–6 个最佳，超过 8 个会降质。

## 版式目录
${blocks}

## 运动预设
${motions}

## 转场
${transitions}

## 工作流
1. 先写 6 行以内的 visual plan：母题（rings/grid/bands/halo）、每个镜头一句话、节奏。
2. 输出 scene 数组；先跑 \`kit -- validate\`（含锚点），再跑 \`kit -- storyboard\`（每镜 3 still）。
3. 看 still：主体是否成立、锚点是否可见、是否连续两镜同构。
4. 只有 storyboard 全部 pass，才允许 \`kit -- video\`。
5. 只改被指出的最小单元；不要重写整章。
`;
}

/** 旧原型代码引用的层层级函数，统一从 types 导出。 */
