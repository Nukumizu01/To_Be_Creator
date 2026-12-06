/**
 * M1 六个 block 的 golden 样例与 6 镜故事板素材。
 *
 * 这里的 `atFrame` 是镜内相对帧；生产链路由 `fromSpec` 把 `atWord` 换算成同一种帧。
 * 每个样例都必须通过：scene schema + slots + 视觉锚点 + 文本溢出。
 */

import { M1_SCENE_ARCHETYPES } from "@video/spec";
import type { Props, ShotProps, SizeProps, ThemeProps, Word } from "../types";
import type { Scene } from "./types";

export type M1Archetype = (typeof M1_SCENE_ARCHETYPES)[number];

const THEME: ThemeProps = {
  palette: ["#0B0D12", "#F6F7FB", "#FFB020"],
  font: "Noto Sans SC",
  caption: {
    maxCharsPerLine: 12,
    maxLines: 2,
    safeBottomPx: 240,
    style: "brand",
    highlight: "phrase",
  },
  motion: "kit-v1.0",
};

export const M1_STORYBOARD_SIZE: SizeProps = { width: 1080, height: 1920 };

function makeWords(text: string, durationInFrames: number): Word[] {
  const chars = Array.from(text);
  const lead = 4;
  const tail = 10;
  const step = Math.max(
    4,
    Math.floor((durationInFrames - lead - tail) / Math.max(1, chars.length)),
  );
  return chars.map((t, index) => ({
    t,
    f: lead + index * step,
    n: Math.max(3, step - 1),
  }));
}

function at(words: readonly Word[], index: number): number {
  return words[Math.min(index, words.length - 1)]?.f ?? 0;
}

interface M1Template {
  archetype: M1Archetype;
  durationInFrames: number;
  caption: string;
  build: (words: readonly Word[]) => Scene;
}

const TEMPLATES: M1Template[] = [
  {
    archetype: "hero-statement",
    durationInFrames: 120,
    caption: "天才不是天赋，而是可以练出来的",
    build: (words) => ({
      archetype: "hero-statement",
      label: "01 · 金句",
      ghost: "01",
      backdrop: { variant: "rings", intensity: 0.8 },
      camera: { preset: "push-in", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "headline",
          text: "天才不是天赋",
          size: "hero",
          weight: "black",
          maxLines: 2,
          motion: {
            preset: "mask-reveal",
            atFrame: at(words, 0),
            emphasis: { preset: "underline", atFrame: at(words, 4) },
          },
        },
        {
          id: "l02",
          kind: "text",
          slot: "kicker",
          text: "第 01 章 · 反常识",
          size: "label",
          color: "muted",
          motion: { preset: "rise", atFrame: at(words, 1) },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "decoration",
          region: [0.52, 0.4, 0.4, 0.34],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: at(words, 2), loop: "float" },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "rule",
          region: [0.08, 0.655, 0.36, 0.012],
          shape: "line",
          fill: "accent",
          radius: "full",
          motion: { preset: "draw-path", atFrame: at(words, 6) },
        },
        {
          id: "l05",
          kind: "text",
          slot: "footnote",
          text: "可以练出来的",
          size: "body",
          color: "muted",
          motion: { preset: "rise", atFrame: at(words, 8) },
        },
      ],
    }),
  },
  {
    archetype: "stat-slam",
    durationInFrames: 120,
    caption: "只有百分之三的人坚持到第十年",
    build: (words) => ({
      archetype: "stat-slam",
      label: "02 · 数字",
      ghost: "03",
      backdrop: { variant: "halo", intensity: 0.9 },
      camera: { preset: "push-in", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "chart",
          slot: "stat",
          chart: { type: "counter", unit: "%", series: [{ label: "占比", value: 3 }] },
          motion: {
            preset: "count-up",
            atFrame: at(words, 2),
            speed: "slow",
            emphasis: { preset: "glow", atFrame: at(words, 7) },
          },
        },
        {
          id: "l02",
          kind: "text",
          slot: "label",
          text: "的人能坚持到第十年",
          size: "title",
          weight: "black",
          motion: { preset: "rise", atFrame: at(words, 7) },
        },
        {
          id: "l03",
          kind: "text",
          slot: "footnote",
          text: "来源：刻意练习研究",
          size: "label",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 10) },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "corner",
          region: [0.74, 0.11, 0.18, 0.12],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: at(words, 4), loop: "pulse" },
        },
      ],
    }),
  },
  {
    archetype: "split-compare",
    durationInFrames: 120,
    caption: "重复一万小时不如每次都加一点难度",
    build: (words) => ({
      archetype: "split-compare",
      label: "03 · 对比",
      ghost: "VS",
      backdrop: { variant: "bands", intensity: 0.8 },
      camera: { preset: "pan-right", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "leftPanel",
          shape: "rect",
          fill: "surface",
          alpha: 0.55,
          radius: "md",
          motion: { preset: "slide-left", atFrame: 0 },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "rightPanel",
          shape: "rect",
          fill: "accent",
          alpha: 0.12,
          radius: "md",
          motion: { preset: "slide-right", atFrame: at(words, 4) },
        },
        {
          id: "l03",
          kind: "text",
          slot: "leftTitle",
          text: "一万小时",
          size: "title",
          weight: "black",
          color: "muted",
          motion: { preset: "slide-left", atFrame: at(words, 0) },
        },
        {
          id: "l04",
          kind: "text",
          slot: "leftBody",
          text: "重复同一件事",
          size: "body",
          color: "muted",
          maxLines: 2,
          motion: { preset: "fade", atFrame: at(words, 3) },
        },
        {
          id: "l05",
          kind: "shape",
          slot: "divider",
          shape: "line",
          fill: "accent",
          motion: { preset: "draw-path", atFrame: at(words, 1) },
        },
        {
          id: "l06",
          kind: "text",
          slot: "rightTitle",
          text: "刻意练习",
          size: "title",
          weight: "black",
          color: "accent",
          motion: { preset: "slide-right", atFrame: at(words, 6) },
        },
        {
          id: "l07",
          kind: "text",
          slot: "rightBody",
          text: "每次都加一点难度",
          size: "body",
          maxLines: 2,
          motion: { preset: "rise", atFrame: at(words, 8) },
        },
        {
          id: "l08",
          kind: "icon",
          slot: "decoration",
          name: "target",
          strokeWidth: 1.6,
          motion: { preset: "draw-path", atFrame: at(words, 10), loop: "pulse" },
        },
      ],
    }),
  },
  {
    archetype: "list-reveal",
    durationInFrames: 120,
    caption: "四个开关目标反馈难度复盘",
    build: (words) => ({
      archetype: "list-reveal",
      label: "04 · 清单",
      ghost: "04",
      backdrop: { variant: "grid", intensity: 0.7 },
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "heading",
          text: "四个开关",
          size: "title",
          weight: "black",
          motion: { preset: "mask-reveal", atFrame: at(words, 0) },
        },
        {
          id: "l02",
          kind: "shape",
          slot: "rule",
          shape: "line",
          fill: "accent",
          motion: { preset: "draw-path", atFrame: at(words, 1) },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "rail",
          shape: "rect",
          fill: "accent",
          alpha: 0.18,
          radius: "full",
          motion: { preset: "scale-in", atFrame: at(words, 1) },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "num1",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 2) },
        },
        {
          id: "l05",
          kind: "text",
          slot: "item1",
          text: "01  目标：一个可验证的小结果",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 2) },
        },
        {
          id: "l06",
          kind: "shape",
          slot: "num2",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 4) },
        },
        {
          id: "l07",
          kind: "text",
          slot: "item2",
          text: "02  反馈：当天就知道对不对",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 4) },
        },
        {
          id: "l08",
          kind: "shape",
          slot: "num3",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 6) },
        },
        {
          id: "l09",
          kind: "text",
          slot: "item3",
          text: "03  难度：刚好够不着",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 6) },
        },
        {
          id: "l10",
          kind: "shape",
          slot: "num4",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 8) },
        },
        {
          id: "l11",
          kind: "text",
          slot: "item4",
          text: "04  复盘：把错误写成规则",
          size: "body",
          motion: {
            preset: "rise",
            atFrame: at(words, 8),
            emphasis: { preset: "glow", atFrame: at(words, 12) },
          },
        },
      ],
    }),
  },
  {
    archetype: "data-chart",
    durationInFrames: 120,
    caption: "蓝光的散射强度是红光的三倍",
    build: (words) => ({
      archetype: "data-chart",
      label: "05 · 数据",
      ghost: "3×",
      backdrop: { variant: "grid", intensity: 0.65 },
      camera: { preset: "push-in", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "heading",
          text: "散射强度对比",
          size: "title",
          weight: "black",
          motion: { preset: "mask-reveal", atFrame: at(words, 0) },
        },
        {
          id: "l02",
          kind: "chart",
          slot: "chart",
          chart: {
            type: "bar",
            unit: "相对值",
            series: [
              { label: "红光", value: 33 },
              { label: "绿光", value: 62 },
              { label: "蓝光", value: 100 },
            ],
          },
          motion: { preset: "draw-path", atFrame: at(words, 2), speed: "slow" },
        },
        {
          id: "l03",
          kind: "text",
          slot: "takeaway",
          text: "蓝光散射最强",
          size: "title",
          color: "accent",
          motion: {
            preset: "rise",
            atFrame: at(words, 6),
            emphasis: { preset: "underline", atFrame: at(words, 9) },
          },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "underline",
          shape: "line",
          fill: "accent",
          motion: { preset: "draw-path", atFrame: at(words, 9) },
        },
        {
          id: "l05",
          kind: "text",
          slot: "source",
          text: "来源：瑞利散射",
          size: "label",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 10) },
        },
      ],
    }),
  },
  {
    archetype: "title-card",
    durationInFrames: 120,
    caption: "第一章反常识",
    build: (words) => ({
      archetype: "title-card",
      label: "06 · 章节",
      ghost: "01",
      backdrop: { variant: "bands", intensity: 0.85 },
      camera: { preset: "pull-out", intensity: "subtle" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "block",
          shape: "rect",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          radius: "md",
          motion: { preset: "mask-reveal", atFrame: 0 },
        },
        {
          id: "l02",
          kind: "text",
          slot: "chapterNo",
          text: "第一章",
          size: "label",
          color: "accent",
          motion: { preset: "mask-reveal", atFrame: at(words, 1) },
        },
        {
          id: "l03",
          kind: "text",
          slot: "title",
          text: "反常识",
          size: "hero",
          weight: "black",
          motion: {
            preset: "mask-reveal",
            atFrame: at(words, 2),
            emphasis: { preset: "pop", atFrame: at(words, 6) },
          },
        },
        {
          id: "l04",
          kind: "text",
          slot: "subtitle",
          text: "为什么努力常常没有回报",
          size: "body",
          color: "muted",
          motion: { preset: "rise", atFrame: at(words, 4) },
        },
        {
          id: "l05",
          kind: "icon",
          slot: "logo",
          name: "spark",
          style: "line",
          motion: { preset: "pop", atFrame: at(words, 6) },
        },
      ],
    }),
  },
];

export const M1_BLOCK_EXAMPLES: Record<M1Archetype, Scene> = Object.fromEntries(
  TEMPLATES.map((template) => {
    const words = makeWords(template.caption, template.durationInFrames);
    return [template.archetype, template.build(words)];
  }),
) as Record<M1Archetype, Scene>;

/** 6 镜 / 24s / 9:16 的 M1 故事板素材。 */
export function buildM1Props(options?: { size?: SizeProps }): Props {
  const size = options?.size ?? M1_STORYBOARD_SIZE;
  if (size.width > size.height) {
    throw new Error("M1 只验收 9:16 × 1080p；16:9 在 M2");
  }

  let cursor = 0;
  const shots: ShotProps[] = TEMPLATES.map((template, index) => {
    const words = makeWords(template.caption, template.durationInFrames);
    const shot: ShotProps = {
      id: `sh${String(index + 1).padStart(2, "0")}`,
      from: cursor,
      durationInFrames: template.durationInFrames,
      recipe: template.archetype === "stat-slam" ? "keyword" : "talking-card",
      title: template.caption,
      words,
      cues: [],
      scene: template.build(words),
    };
    cursor += template.durationInFrames;
    return shot;
  });

  return {
    fps: 30,
    durationInFrames: cursor,
    size,
    theme: THEME,
    audio: null,
    bgm: null,
    targetLufs: -14,
    shots,
  };
}

export const M1_STORYBOARD_THEME = THEME;
