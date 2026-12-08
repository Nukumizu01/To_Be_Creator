/**
 * Style Pack：整片视觉规格的“合同”。
 *
 * 它只描述视觉决策，不生成像素、不写时间轴：
 * - 配色 / 字体层级 / 背景语法 / 母题白名单 / 运动 / 约束 / 参考帧；
 * - 由 Agent 选择一次，编译成 Spec 的 theme + scene 默认值；
 * - 由渲染层按母题展开，LLM 只写语义。
 */

export const STYLE_PACK_IDS = [
  "noir-cinema",
  "parchment",
  "whiteboard-handdrawn",
  "vox-collage",
  "blueprint",
  "minimal-editorial",
] as const;
export type StylePackId = (typeof STYLE_PACK_IDS)[number];

export const STYLE_BACKGROUNDS = ["atmosphere", "paper", "grid", "collage"] as const;
export type StyleBackground = (typeof STYLE_BACKGROUNDS)[number];

export const STYLE_BACKDROPS = ["rings", "grid", "bands", "halo"] as const;
export type StyleBackdrop = (typeof STYLE_BACKDROPS)[number];

export const STYLE_CAMERAS = ["none", "push-in", "pull-out"] as const;
export type StyleCamera = (typeof STYLE_CAMERAS)[number];

export interface StyleConstraints {
  /** 单镜实心块面积上限（安全区占比 0–1）。 */
  maxSolidBlockArea: number;
  /** 非字幕文本层上限。 */
  maxTextLayers: number;
  /** 非字幕文本总字数上限。 */
  maxTextChars: number;
  /** 强调色面积上限（0–1）。 */
  accentArea: number;
  /** 墨色与背景的最小对比度（WCAG）。 */
  minContrast: number;
}

export interface StyleTypeScale {
  font: string;
  /** 标题字号占画面短边比例。 */
  titleScale: number;
  /** 主视觉字号占画面短边比例。 */
  heroScale: number;
}

export interface StylePack {
  id: StylePackId;
  version: string;
  label: string;
  bestFor: string[];
  /** [背景中间色, 墨色, 强调色]。 */
  palette: [string, string, string];
  /** 背景三段渐变的另外两档（可选；编译时只用中间色）。 */
  backgroundTones?: [string, string];
  type: StyleTypeScale;
  background: StyleBackground;
  /** 允许的 stage-* 母题；空数组表示由渲染层默认母题决定。 */
  motifs: string[];
  backdrop: StyleBackdrop;
  camera: StyleCamera;
  motion: string;
  captionStyle: "plain" | "brand" | "boxed";
  constraints: StyleConstraints;
  /** 3 张参考帧（仓库内相对路径；v1 先留空，Phase 0 后补图）。 */
  references: string[];
  /** 给 LLM 的风格说明，不直接写入 Spec。 */
  prompt: string;
}

export interface CompiledStyle {
  theme: {
    palette: [string, string, string];
    font: string;
    caption: {
      maxCharsPerLine: number;
      maxLines: 1;
      safeBottomPx: number;
      style: "plain" | "brand" | "boxed";
    };
    motion: string;
  };
  scene: {
    backdrop: StyleBackdrop;
    camera: StyleCamera;
    /** 首镜入场；其余镜头默认硬切。 */
    transitionIn: "fade";
  };
}
