/**
 * 渲染层物理 props（唯一输入）。
 *
 * 这里没有任何语义字段：没有毫秒、没有稿件、没有 fromWord/toWord。
 * 时间只有一种单位——整数帧。
 *
 * design §9.1 / T2 §6.4 的最小集合是
 *   { fps, durationInFrames, audio, shots: [{ id, from, durationInFrames,
 *     recipe, title, words: [{ t, f, n }], cues }] }
 * 本文件在此之上只补了三类**物理展示参数**（仍然零语义）：
 * - size：画幅像素
 * - theme：品牌套件（颜色 / 字体 / logo 位置 / 字幕样式）
 * - bgm + targetLufs：终混的音频参数（dB / LUFS）
 */

import type { Scene } from "./kit/types";

export const RECIPES = ["talking-card", "keyword"] as const;
export type Recipe = (typeof RECIPES)[number];

export const CUE_ACTIONS = ["highlight", "reveal", "zoom", "emphasize"] as const;
export type CueAction = (typeof CUE_ACTIONS)[number];

/** 一个字/词：t=文本，f=镜内相对起始帧，n=持续帧数。 */
export interface Word {
  t: string;
  f: number;
  n: number;
}

/** cue 的 atFrame 是**镜内相对帧**，不是毫秒。 */
export interface Cue {
  atFrame: number;
  action: CueAction;
}

export interface ShotProps {
  id: string;
  /** 章内起始帧（含）。 */
  from: number;
  durationInFrames: number;
  recipe: Recipe;
  title: string;
  kicker?: string;
  bullets?: string[];
  words: Word[];
  cues: Cue[];
  /** 视觉 block 身份；freeform 展开后仍保留，verify / 故事板用它计多样性。 */
  block?: string;
  /**
   * 新版视觉（可选）：存在时走 SceneRenderer，recipe 只作粗分类标签。
   * 这是渲染层的物理形态；spec 层仍只写 atWord，由适配器换算成 atFrame。
   */
  scene?: Scene;
}

export type LogoPlacement = "intro" | "outro" | "watermark";
export type CaptionStyle = "brand" | "plain" | "boxed";

/**
 * 字幕高亮粒度。
 * - char：逐字（卡拉 OK，旧默认）
 * - phrase：按标点 / 最多 N 字分组
 * - line：整行
 * - none：不高亮
 */
export const CAPTION_HIGHLIGHT_MODES = ["char", "phrase", "line", "none"] as const;
export type CaptionHighlightMode = (typeof CAPTION_HIGHLIGHT_MODES)[number];

export interface ThemeLogo {
  /** public/ 下的相对路径，由 Renderer 准备；组件只用 staticFile 读。 */
  src: string;
  placement: LogoPlacement;
  opacity: number;
}

export interface ThemeCaption {
  maxCharsPerLine: number;
  maxLines: number;
  /** 1920 高基准下的安全区像素；模板按画面高度换算成相对单位。 */
  safeBottomPx: number;
  style: CaptionStyle;
  /** 不写时由渲染层回落 "char"，保证旧 Spec 行为不变。 */
  highlight?: CaptionHighlightMode;
}

export interface ThemeProps {
  /** 2–3 色：背景 / 前景 / 强调色。 */
  palette: string[];
  font: string;
  logo?: ThemeLogo;
  caption: ThemeCaption;
  motion?: string;
}

export interface BgmProps {
  src: string;
  /** ffmpeg 直接读的绝对路径（与 src 指向同一个文件）。 */
  file?: string;
  gainDb: number;
  loop: boolean;
  duckingDb: number;
}

export interface SizeProps {
  width: number;
  height: number;
}

export interface AudioProps {
  /** 整章人声轨（public/ 相对路径，Remotion 预览用）。 */
  src: string;
  /** ffmpeg 直接读的绝对路径（与 src 指向同一个文件）。 */
  file?: string;
}

export interface Props {
  fps: number;
  durationInFrames: number;
  size: SizeProps;
  theme: ThemeProps;
  audio: AudioProps | null;
  bgm: BgmProps | null;
  targetLufs: number;
  shots: ShotProps[];
}

export type ShotSceneProps = {
  fps: number;
  size: SizeProps;
  theme: ThemeProps;
  /** 整个章的帧数，用来判断首镜/末镜（logo intro/outro 用）。 */
  chapterDurationInFrames: number;
  shot: ShotProps;
};

export type ChapterSceneProps = {
  fps: number;
  size: SizeProps;
  theme: ThemeProps;
  audio: AudioProps | null;
  durationInFrames: number;
  shots: ShotProps[];
};
