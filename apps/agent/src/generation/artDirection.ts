/**
 * ArtDirection：整片只定一次的视觉规格。
 *
 * 这是 v1.1 生成层的第一道“视觉预算”：
 * - 由 brief / outline / 稿子选一个 mood，不逐镜生成；
 * - 只映射到 Spec 已有字段（theme.palette / caption / motion），不扩 schema；
 * - 真正的光、粒子、颗粒、暗角由 @video/render 按 mood/backdrop 展开。
 *
 * 目的不是“让模型写得更漂亮”，而是让每一镜共享同一套配色、主光和母题，
 * 从源头消掉“每镜换一套色、用大色块凑锚点”的 PPT 感。
 */

import type { Scene, Theme } from "@video/spec";
import {
  chooseStylePack,
  compileStyle,
  getStylePack,
  selectStylePack,
  type StylePack,
  type StylePackId,
} from "@video/style";
import type { Brief, Outline } from "../schemas.js";

export type ArtDirectionMood =
  | "void-spotlight"
  | "night-gold"
  | "parchment-ink"
  | "dusk-chronicle";

export type BackdropVariant = "rings" | "grid" | "bands" | "halo";

export interface ArtDirection {
  mood: ArtDirectionMood;
  /** 选中的 Style Pack；存在时 palette/font/caption/motion 以 pack 为准。 */
  styleId?: StylePackId;
  palette: {
    bg: [string, string, string];
    ink: string;
    accent: string;
  };
  /** 与 @video/spec BACKDROP_VARIANTS 对齐；由代码写入 scene.backdrop。 */
  backdrop: BackdropVariant;
  /** 镜头默认运动；模型仍可在 scenePlan 里覆盖。 */
  camera: "none" | "push-in" | "pull-out";
  /** 给 prompt 用的一句话母题；不直接进 Spec。 */
  motif: string;
  /** 给 prompt 用的约束；不直接进 Spec。 */
  constraints: {
    maxSolidBlockArea: number;
    maxTextLayers: number;
    maxTextChars: number;
    accentArea: number;
  };
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function collect(input: {
  brief?: Brief | null;
  outline?: Outline | null;
  scriptText?: string;
}): string {
  return [input.brief?.topic, input.brief?.tone, input.brief?.audience, textOf(input.outline), input.scriptText]
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .join("\n");
}

/**
 * 关键词只做“风格锚点”，不做语义理解：
 * 命中哪个 mood 就整体换皮；都没命中用 night-gold。
 */
export function chooseMood(input: {
  brief?: Brief | null;
  outline?: Outline | null;
  scriptText?: string;
}): ArtDirectionMood {
  const text = collect(input);
  if (/历史|年代|古代|三万|战争|时间线|编年|朝代|世纪/u.test(text)) return "dusk-chronicle";
  if (/书|引用|哲学|纸|墨|印章|古文|典故/u.test(text)) return "parchment-ink";
  if (/为什么|真相|反常识|秘密|误区|错|不是|反而|陷阱/u.test(text)) return "void-spotlight";
  return "night-gold";
}

const PRESETS: Record<ArtDirectionMood, ArtDirection> = {
  "void-spotlight": {
    mood: "void-spotlight",
    palette: { bg: ["#070604", "#100B07", "#1A1109"], ink: "#F2E9DC", accent: "#E8B45A" },
    backdrop: "halo",
    camera: "push-in",
    motif: "近黑房间里的一束光，主体被光照亮，其余压暗",
    constraints: { maxSolidBlockArea: 0.1, maxTextLayers: 2, maxTextChars: 22, accentArea: 0.1 },
  },
  "night-gold": {
    mood: "night-gold",
    palette: { bg: ["#05070F", "#0A1024", "#111A35"], ink: "#F4EAD6", accent: "#E8B45A" },
    backdrop: "rings",
    camera: "push-in",
    motif: "夜空/月亮/轨道，金色只给当前镜最重要的信息",
    constraints: { maxSolidBlockArea: 0.12, maxTextLayers: 2, maxTextChars: 24, accentArea: 0.12 },
  },
  "parchment-ink": {
    mood: "parchment-ink",
    palette: { bg: ["#EFE4CB", "#E9DCC0", "#E3D2B0"], ink: "#1D2B53", accent: "#B3321F" },
    backdrop: "grid",
    camera: "none",
    motif: "纸张、墨色与一枚朱红印章；信息像被写在纸上",
    constraints: { maxSolidBlockArea: 0.14, maxTextLayers: 2, maxTextChars: 24, accentArea: 0.1 },
  },
  "dusk-chronicle": {
    mood: "dusk-chronicle",
    palette: { bg: ["#0A0812", "#2A1520", "#5A2A18"], ink: "#F6E8CC", accent: "#E0723A" },
    backdrop: "bands",
    camera: "push-in",
    motif: "黄昏、篝火与时间轴；画面像在回看一段历史",
    constraints: { maxSolidBlockArea: 0.12, maxTextLayers: 2, maxTextChars: 24, accentArea: 0.12 },
  },
};

function directionFromPack(pack: StylePack): ArtDirection {
  const compiled = compileStyle(pack);
  // 浅色 pack 复用 parchment-ink 的浅色舞台语义；深色 pack 用 night-gold。
  const mood: ArtDirectionMood =
    pack.id === "parchment" || pack.id === "whiteboard-handdrawn"
      ? "parchment-ink"
      : "night-gold";
  const [middle, ink, accent] = pack.palette;
  const low = pack.backgroundTones?.[0] ?? middle;
  const high = pack.backgroundTones?.[1] ?? middle;
  return {
    mood,
    styleId: pack.id,
    palette: { bg: [low, middle, high], ink, accent },
    backdrop: compiled.scene.backdrop,
    camera: compiled.scene.camera,
    motif: pack.prompt,
    constraints: {
      maxSolidBlockArea: pack.constraints.maxSolidBlockArea,
      maxTextLayers: pack.constraints.maxTextLayers,
      maxTextChars: pack.constraints.maxTextChars,
      accentArea: pack.constraints.accentArea,
    },
  };
}

export function deriveArtDirection(input: {
  brief?: Brief | null;
  outline?: Outline | null;
  scriptText?: string;
  mood?: ArtDirectionMood;
  /** Style Pack id；显式传 else 读 AGENT_STYLE_PACK。 */
  stylePack?: string | null;
}): ArtDirection {
  const pack = selectStylePack(input.stylePack);
  if (pack) return directionFromPack(pack);
  if (input.mood) return PRESETS[input.mood];
  // 默认按内容自动选 pack；AGENT_STYLE_AUTO=0 回落到旧 mood 预设。
  if (process.env["AGENT_STYLE_AUTO"] !== "0") return directionFromPack(chooseStylePack(input));
  return PRESETS[chooseMood(input)];
}

/**
 * 只写 Spec 已有字段：
 * - palette = [背景中间色, 墨色, 强调色]；
 * - caption 改 plain（参考片是安静白字，不是底板卡片）；
 * - motion 写一个可读的 mood 标签，渲染层不依赖它做语义判断。
 */
export function applyArtDirectionToTheme(theme: Theme, direction: ArtDirection): Theme {
  if (direction.styleId) {
    const compiled = compileStyle(getStylePack(direction.styleId));
    return {
      ...theme,
      palette: compiled.theme.palette,
      font: compiled.theme.font,
      caption: {
        ...theme.caption,
        ...compiled.theme.caption,
      },
      motion: compiled.theme.motion,
    };
  }
  return {
    ...theme,
    palette: [direction.palette.bg[1], direction.palette.ink, direction.palette.accent],
    caption: {
      ...theme.caption,
      // 单行字幕是全局默认；风格只负责样式，不再把行数写回 2。
      style: "plain",
    },
    motion: `${direction.mood}-slow`,
  };
}

/**
 * 给 scenePlan / freeform prompt 的紧凑描述。
 *
 * 不写帧、毫秒、字号像素；只写“风格 + 约束”，让模型自己把语义放进槽位。
 */
/**
 * 把整片视觉规格落到单镜：统一 backdrop，补默认 camera 与首镜 fade。
 *
 * backdrop 由 ArtDirection 统一控制（同一章一个氛围），模型只在 prompt 里
 * 描述“主体/光/结构”，不负责换背景母题；camera / transition 仍可被模型覆盖。
 */
export function applyArtDirectionToScene(
  scene: Scene,
  input: { index: number; total: number; direction: ArtDirection },
): Scene {
  const { index, total, direction } = input;
  const backdrop = {
    variant: direction.backdrop,
    intensity: scene.backdrop?.intensity ?? (index === total - 1 ? 0.95 : 0.78),
  };
  const camera =
    scene.camera ??
    (direction.camera === "none"
      ? undefined
      : { preset: direction.camera, intensity: "subtle" as const });
  // 只在首镜做一次从黑场入画；其余镜头默认硬切，由 shotPlan 决定是否加转场。
  const transitionIn = scene.transitionIn ?? (index === 0 ? { preset: "fade" as const } : undefined);
  return {
    ...scene,
    backdrop,
    ...(camera ? { camera } : {}),
    ...(transitionIn ? { transitionIn } : {}),
  };
}

export function artDirectionPrompt(direction: ArtDirection): string {
  const styleId = direction.styleId;
  const packLine = styleId
    ? (() => {
        const pack = getStylePack(styleId);
        return `风格包：${pack.label}（${pack.id}@${pack.version}）\n${pack.prompt}`;
      })()
    : "";
  return [
    packLine,
    `mood：${direction.mood}`,
    `主色：背景 ${direction.palette.bg.join(" → ")}，墨色 ${direction.palette.ink}，强调色 ${direction.palette.accent}`,
    `主光/背景：${direction.backdrop}；默认镜头运动：${direction.camera}`,
    `母题：${direction.motif}`,
    `视觉预算：单镜实心块面积 ≤${(direction.constraints.maxSolidBlockArea * 100).toFixed(0)}%；` +
      `非字幕文本层 ≤${direction.constraints.maxTextLayers}；` +
      `非字幕文字 ≤${direction.constraints.maxTextChars} 字；` +
      `强调色面积 ≤${(direction.constraints.accentArea * 100).toFixed(0)}%。`,
    "整片只用一个母题；每镜只改变母题的动作（rise / orbit / split / fill / collapse / drift），不要换风格。",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}
