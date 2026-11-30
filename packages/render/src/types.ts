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
}

export type LogoPlacement = "intro" | "outro" | "watermark";
export type CaptionStyle = "brand" | "plain" | "boxed";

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
