/**
 * Reference film：按 LearningGoodVideo 的视觉语法手写的 12s 样片。
 *
 * 目的不是替代生产 Spec，而是给「参考级画面」一个可执行基线：
 * - 近黑背景 + 星尘 + 月亮/轨道；
 * - 单一光源 + 发光人物 + 柔光光柱；
 * - 大字号 serif 标题，逐字上浮；
 * - 安静字幕、颗粒/暗角；
 * - 没有任何大面积实心色块。
 *
 * 所有 stage-* 槽位都走 `StageLayerView`，不依赖 Spec 新枚举。
 */

import type { Props, ShotProps, SizeProps, ThemeProps, Word } from "../types";
import type { Scene } from "./types";

const THEME: ThemeProps = {
  palette: ["#05070F", "#F4EAD6", "#E8B45A"],
  font: "Noto Serif SC",
  caption: {
    maxCharsPerLine: 12,
    maxLines: 2,
    safeBottomPx: 260,
    style: "plain",
    highlight: "phrase",
  },
  motion: "reference-v1",
};

function makeWords(text: string, durationInFrames: number): Word[] {
  const chars = Array.from(text);
  const lead = 8;
  const tail = 16;
  const step = Math.max(4, Math.floor((durationInFrames - lead - tail) / Math.max(1, chars.length)));
  return chars.map((t, index) => ({
    t,
    f: lead + index * step,
    n: Math.max(3, step - 1),
  }));
}

interface Template {
  id: string;
  durationInFrames: number;
  caption: string;
  build: () => Scene;
}

function titleLayer(
  id: string,
  text: string,
  region: [number, number, number, number],
  atFrame: number,
  color: "fg" | "accent" = "fg",
): Scene["layers"][number] {
  return {
    id,
    kind: "text",
    slot: `free-${id}`,
    region,
    text,
    size: "hero",
    color,
    weight: "black",
    maxLines: 1,
    motion: { preset: "rise", atFrame, speed: "normal", stagger: { unit: "char" } },
  };
}

const TEMPLATES: Template[] = [
  {
    id: "sh01",
    durationInFrames: 120,
    caption: "你今年 三万 岁",
    build: () => ({
      archetype: "freeform",
      backdrop: { variant: "rings", intensity: 0.85 },
      camera: { preset: "push-in", intensity: "subtle" },
      transitionIn: { preset: "fade" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "stage-stars",
          region: [0, 0, 1, 1],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "stage-orbit",
          region: [0.18, 0.1, 0.64, 0.24],
          shape: "ring",
          fill: "none",
          stroke: "accent",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "stage-moon",
          region: [0.28, 0.12, 0.44, 0.2475],
          shape: "circle",
          fill: "accent",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow" },
        },
        {
          id: "l04",
          kind: "text",
          slot: "free-kicker",
          region: [0.08, 0.08, 0.5, 0.04],
          text: "01 —— 04",
          size: "label",
          color: "muted",
          weight: "regular",
          maxLines: 1,
          motion: { preset: "fade", atFrame: 2 },
        },
        titleLayer("l05", "假如你", [0.08, 0.46, 0.84, 0.09], 0),
        titleLayer("l06", "从三万年前", [0.08, 0.56, 0.84, 0.09], 18, "accent"),
        titleLayer("l07", "一直活到今天", [0.06, 0.66, 0.88, 0.09], 36),
      ],
    }),
  },
  {
    id: "sh02",
    durationInFrames: 120,
    caption: "舞台灯亮起 她终于说出口",
    build: () => ({
      archetype: "freeform",
      backdrop: { variant: "halo", intensity: 0.9 },
      camera: { preset: "push-in", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "stage-stars",
          region: [0, 0, 1, 1],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "stage-halo",
          region: [0.3, 0.36, 0.4, 0.3],
          shape: "circle",
          fill: "none",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow" },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "stage-figure",
          region: [0.435, 0.46, 0.13, 0.18],
          shape: "rect",
          fill: "none",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow" },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "stage-note",
          region: [0.62, 0.3, 0.21, 0.065],
          shape: "rect",
          fill: "none",
          motion: { preset: "pop", atFrame: 18 },
        },
        {
          id: "l04",
          kind: "text",
          slot: "free-note",
          region: [0.645, 0.312, 0.16, 0.042],
          text: "＋3 年",
          size: "body",
          color: "fg",
          weight: "bold",
          maxLines: 1,
          motion: { preset: "pop", atFrame: 18 },
        },
        {
          id: "l05",
          kind: "text",
          slot: "free-line",
          region: [0.08, 0.66, 0.62, 0.1],
          text: "承认了怕",
          size: "title",
          color: "accent",
          weight: "black",
          maxLines: 1,
          motion: { preset: "rise", atFrame: 36, stagger: { unit: "char" } },
        },
      ],
    }),
  },
  {
    id: "sh03",
    durationInFrames: 120,
    caption: "先敢想 才走得到",
    build: () => ({
      archetype: "freeform",
      backdrop: { variant: "rings", intensity: 0.75 },
      camera: { preset: "pull-out", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "stage-stars",
          region: [0, 0, 1, 1],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "stage-orbit",
          region: [0.42, 0.06, 0.56, 0.22],
          shape: "ring",
          fill: "none",
          stroke: "accent",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "stage-moon",
          region: [0.55, 0.1, 0.28, 0.1575],
          shape: "circle",
          fill: "accent",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow" },
        },
        titleLayer("l05", "先妄想，", [0.08, 0.4, 0.84, 0.11], 0),
        titleLayer("l06", "再抵达", [0.08, 0.54, 0.84, 0.11], 18, "accent"),
        {
          id: "l04",
          kind: "shape",
          slot: "stage-hud",
          region: [0.06, 0.74, 0.88, 0.04],
          shape: "line",
          fill: "accent",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
      ],
    }),
  },
];

function buildFilm(templates: readonly Template[], theme: ThemeProps, size: SizeProps): Props {
  let cursor = 0;
  const shots: ShotProps[] = templates.map((template) => {
    const words = makeWords(template.caption, template.durationInFrames);
    const shot: ShotProps = {
      id: template.id,
      from: cursor,
      durationInFrames: template.durationInFrames,
      recipe: "talking-card",
      title: template.caption,
      words,
      cues: [],
      scene: template.build(),
    };
    cursor += template.durationInFrames;
    return shot;
  });

  return {
    fps: 30,
    durationInFrames: cursor,
    size,
    theme,
    audio: null,
    bgm: null,
    targetLufs: -14,
    shots,
  };
}

export function buildReferenceFilm(options?: { size?: SizeProps }): Props {
  const size = options?.size ?? { width: 1080, height: 1920 };
  if (size.width > size.height) throw new Error("reference film 目前只提供 9:16");
  return buildFilm(TEMPLATES, THEME, size);
}

const PARCHMENT_THEME: ThemeProps = {
  palette: ["#E9DCC0", "#1D2B53", "#B3321F"],
  font: "Noto Serif SC",
  caption: { maxCharsPerLine: 14, maxLines: 2, safeBottomPx: 260, style: "plain", highlight: "phrase" },
  motion: "reference-parchment",
};

const PARCHMENT: Template[] = [
  {
    id: "sh01",
    durationInFrames: 150,
    caption: "一页旧书 把答案留在空白里",
    build: () => ({
      archetype: "freeform",
      backdrop: { variant: "grid", intensity: 0.45 },
      camera: { preset: "none" },
      transitionIn: { preset: "fade" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "stage-paper",
          region: [0, 0, 1, 1],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "stage-seal",
          region: [0.63, 0.06, 0.25, 0.19],
          shape: "rect",
          fill: "none",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow" },
        },
        titleLayer("l05", "书里写着", [0.08, 0.3, 0.84, 0.1], 0),
        titleLayer("l06", "先看见", [0.08, 0.42, 0.84, 0.1], 18, "accent"),
        titleLayer("l07", "再相信", [0.08, 0.54, 0.84, 0.1], 36),
      ],
    }),
  },
];

const DUSK_THEME: ThemeProps = {
  palette: ["#2A1520", "#F6E8CC", "#E0723A"],
  font: "Noto Serif SC",
  caption: { maxCharsPerLine: 14, maxLines: 2, safeBottomPx: 260, style: "plain", highlight: "phrase" },
  motion: "reference-chronicle",
};

const CHRONICLE: Template[] = [
  {
    id: "sh01",
    durationInFrames: 150,
    caption: "火光里 时间一直往前",
    build: () => ({
      archetype: "freeform",
      backdrop: { variant: "grid", intensity: 0.2 },
      camera: { preset: "push-in", intensity: "subtle" },
      transitionIn: { preset: "fade" },
      layers: [
        {
          id: "l00",
          kind: "shape",
          slot: "stage-dusk",
          region: [0, 0, 1, 1],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l01",
          kind: "shape",
          slot: "stage-stars",
          region: [0, 0, 1, 0.7],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "stage-mountains",
          region: [0, 0.57, 1, 0.3],
          shape: "rect",
          fill: "none",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "stage-fire",
          region: [0.42, 0.61, 0.16, 0.17],
          shape: "rect",
          fill: "none",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow" },
        },
        titleLayer("l05", "三万年前", [0.08, 0.28, 0.84, 0.1], 0),
        titleLayer("l06", "篝火还亮着", [0.08, 0.4, 0.84, 0.1], 18, "accent"),
        titleLayer("l07", "你还在路上", [0.08, 0.52, 0.84, 0.1], 36),
        {
          id: "l04",
          kind: "shape",
          slot: "stage-hud",
          region: [0.06, 0.78, 0.88, 0.04],
          shape: "line",
          fill: "accent",
          motion: { preset: "fade", atFrame: 0, speed: "slow" },
        },
      ],
    }),
  },
];

export function buildParchmentFilm(options?: { size?: SizeProps }): Props {
  const size = options?.size ?? { width: 1080, height: 1920 };
  if (size.width > size.height) throw new Error("parchment film 目前只提供 9:16");
  return buildFilm(PARCHMENT, PARCHMENT_THEME, size);
}

export function buildChronicleFilm(options?: { size?: SizeProps }): Props {
  const size = options?.size ?? { width: 1080, height: 1920 };
  if (size.width > size.height) throw new Error("chronicle film 目前只提供 9:16");
  return buildFilm(CHRONICLE, DUSK_THEME, size);
}

export const REFERENCE_THEME = THEME;
