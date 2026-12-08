import type { StylePack } from "./types.ts";

/**
 * 首批 3 个 Style Pack。
 * 规则：palette / 字体 / 背景 / 母题 / 运动 / 约束一次定死；LLM 不再逐镜猜。
 */
export const STYLE_PACKS: readonly StylePack[] = [
  {
    id: "noir-cinema",
    version: "1.0.0",
    label: "夜金电影感",
    bestFor: ["认知反差", "为什么类科普", "悬念解释"],
    palette: ["#0A1024", "#F4EAD6", "#E8B45A"],
    backgroundTones: ["#05070F", "#111A35"],
    type: { font: "Noto Sans SC", titleScale: 0.09, heroScale: 0.145 },
    background: "atmosphere",
    motifs: ["stage-stars", "stage-moon", "stage-orbit", "stage-halo", "stage-figure"],
    backdrop: "rings",
    camera: "push-in",
    motion: "noir-cinema-slow",
    captionStyle: "plain",
    constraints: {
      maxSolidBlockArea: 0.12,
      maxTextLayers: 2,
      maxTextChars: 24,
      accentArea: 0.12,
      minContrast: 4.5,
    },
    references: [],
    prompt: "近黑夜空、单一主光、金色只给当前镜最重要的信息；月/轨道/光晕是母题，不要大面积实心块。",
  },
  {
    id: "parchment",
    version: "1.0.0",
    label: "纸墨编年",
    bestFor: ["历史", "人文", "引用与典故"],
    palette: ["#E9DCC0", "#1D2B53", "#B3321F"],
    backgroundTones: ["#EFE4CB", "#E3D2B0"],
    type: { font: "Noto Serif SC", titleScale: 0.085, heroScale: 0.14 },
    background: "paper",
    motifs: ["stage-paper", "stage-seal", "stage-note", "stage-mountains"],
    backdrop: "grid",
    camera: "none",
    motion: "parchment-ink",
    captionStyle: "plain",
    constraints: {
      maxSolidBlockArea: 0.14,
      maxTextLayers: 2,
      maxTextChars: 24,
      accentArea: 0.1,
      minContrast: 4.5,
    },
    references: [],
    prompt: "纸张、墨色与一枚朱红印章；信息像被写在纸上，安静、留白、不要霓虹光效。",
  },
  {
    id: "whiteboard-handdrawn",
    version: "1.0.0",
    label: "白板手绘",
    bestFor: ["教程", "步骤拆解", "概念解释"],
    palette: ["#EFEADF", "#1F2328", "#D1495B"],
    backgroundTones: ["#F7F4EC", "#E7E0D2"],
    type: { font: "Noto Sans SC", titleScale: 0.1, heroScale: 0.13 },
    background: "grid",
    motifs: ["stage-note", "stage-seal", "stage-mountains", "stage-fire"],
    backdrop: "grid",
    camera: "none",
    motion: "hand-drawn",
    captionStyle: "plain",
    constraints: {
      maxSolidBlockArea: 0.1,
      maxTextLayers: 2,
      maxTextChars: 18,
      accentArea: 0.12,
      minContrast: 4.5,
    },
    references: [],
    prompt: "像白板手绘：线稿、箭头、手写标注优先，逐笔出现；不要渐变光晕和大色块。",
  },
];

export function listStylePacks(): readonly StylePack[] {
  return STYLE_PACKS;
}
