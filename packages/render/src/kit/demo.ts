/**
 * Kit 演示片：4 个镜头，4 种版式，覆盖「金句 / 数字 / 对比 / 清单」。
 *
 * 用途：
 * - `pnpm --filter @video/render kit -- list|describe`
 * - `pnpm --filter @video/render kit -- stills` 出接触表，肉眼验收动效
 * - 作为 skill few-shot 的输入样例
 *
 * 这里的 atFrame 是**镜内相对帧**；生产链路在 spec 适配层用 atWord 换算。
 */

import type { Props, ShotProps, SizeProps, ThemeProps, Word } from "../types";
import type { Scene } from "./types";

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
  motion: "kit-v0.2",
};

function makeWords(text: string, durationInFrames: number): Word[] {
  const chars = Array.from(text);
  const lead = 8;
  const tail = 14;
  const step = Math.max(4, Math.floor((durationInFrames - lead - tail) / Math.max(1, chars.length)));
  return chars.map((t, index) => ({
    t,
    f: lead + index * step,
    n: Math.max(3, step - 1),
  }));
}

function at(words: readonly Word[], index: number): number {
  const word = words[Math.min(index, words.length - 1)];
  return word?.f ?? 0;
}

interface DemoTemplate {
  id: string;
  durationInFrames: number;
  caption: string;
  build: (words: Word[], durationInFrames: number) => Scene;
}

const DEMOS: DemoTemplate[] = [
  {
    id: "sh01",
    durationInFrames: 150,
    caption: "天才不是天赋而是可以练出来的",
    build: (words) => ({
      archetype: "hero-statement",
      label: "01 · 反常识",
      ghost: "01",
      backdrop: { variant: "rings", intensity: 0.8 },
      camera: { preset: "push-in", intensity: "normal" },
      layers: [
        {
          id: "l02",
          kind: "text",
          slot: "headline",
          text: "天才不是天赋",
          size: "hero",
          weight: "black",
          maxLines: 2,
          motion: {
            preset: "mask-reveal",
            atFrame: at(words, 0),
            speed: "normal",
            emphasis: { preset: "underline", atFrame: at(words, 3) },
          },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "rule",
          shape: "line",
          fill: "accent",
          radius: "full",
          motion: { preset: "draw-path", atFrame: at(words, 6) },
        },
        {
          id: "l05",
          kind: "shape",
          slot: "decoration",
          region: [0.56, 0.38, 0.4, 0.225],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: at(words, 2), loop: "float" },
        },
        {
          id: "l06",
          kind: "shape",
          slot: "decoration",
          region: [0.64, 0.45, 0.16, 0.09],
          shape: "circle",
          fill: "accent",
          alpha: 0.16,
          motion: { preset: "scale-in", atFrame: at(words, 3), loop: "pulse" },
        },
      ],
    }),
  },
  {
    id: "sh02",
    durationInFrames: 150,
    caption: "只有百分之三的人能坚持到第十年",
    build: (words) => ({
      archetype: "stat-slam",
      label: "02 · 证据",
      ghost: "03",
      backdrop: { variant: "halo", intensity: 0.9 },
      camera: { preset: "push-in", intensity: "subtle" },
      transitionIn: { preset: "whip-pan", direction: "left" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "backdrop",
          region: [0.34, 0.06, 0.8, 0.46],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow", loop: "pulse" },
        },
        {
          id: "l02",
          kind: "chart",
          slot: "stat",
          chart: {
            type: "counter",
            unit: "%",
            series: [{ label: "占比", value: 3 }],
          },
          motion: {
            preset: "count-up",
            atFrame: at(words, 2),
            speed: "slow",
            emphasis: { preset: "glow", atFrame: at(words, 7) },
          },
        },
        {
          id: "l03",
          kind: "text",
          slot: "label",
          text: "的人能坚持到第十年",
          size: "title",
          weight: "black",
          motion: { preset: "rise", atFrame: at(words, 7) },
        },
        {
          id: "l04",
          kind: "text",
          slot: "footnote",
          text: "来源：刻意练习研究 · 样本一二零零人",
          size: "label",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 12) },
        },
        {
          id: "l05",
          kind: "icon",
          slot: "corner",
          name: "trend-down",
          style: "line",
          strokeWidth: 1.4,
          motion: {
            preset: "draw-path",
            atFrame: at(words, 10),
            emphasis: { preset: "shake", atFrame: at(words, 13) },
          },
        },
      ],
    }),
  },
  {
    id: "sh03",
    durationInFrames: 150,
    caption: "重复一万小时不如每次都加一点难度",
    build: (words) => ({
      archetype: "split-compare",
      label: "03 · 对比",
      ghost: "VS",
      backdrop: { variant: "bands", intensity: 0.8 },
      camera: { preset: "pan-right", intensity: "subtle" },
      transitionIn: { preset: "mask-wipe", direction: "left" },
      layers: [
        {
          id: "l06",
          kind: "shape",
          slot: "leftPanel",
          shape: "rect",
          fill: "surface",
          alpha: 0.55,
          radius: "md",
          motion: { preset: "slide-left", atFrame: 0 },
        },
        {
          id: "l07",
          kind: "shape",
          slot: "rightPanel",
          shape: "rect",
          fill: "accent",
          alpha: 0.12,
          radius: "md",
          motion: { preset: "slide-right", atFrame: at(words, 5) },
        },
        {
          id: "l01",
          kind: "text",
          slot: "leftTitle",
          text: "一万小时",
          size: "title",
          weight: "black",
          color: "muted",
          motion: { preset: "slide-left", atFrame: at(words, 0) },
        },
        {
          id: "l02",
          kind: "text",
          slot: "leftBody",
          text: "重复同一件事，直到不用想",
          size: "body",
          color: "muted",
          maxLines: 3,
          motion: { preset: "fade", atFrame: at(words, 3) },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "divider",
          shape: "line",
          fill: "fg",
          alpha: 0.4,
          motion: { preset: "draw-path", atFrame: at(words, 1) },
        },
        {
          id: "l04",
          kind: "text",
          slot: "rightTitle",
          text: "刻意练习",
          size: "title",
          weight: "black",
          color: "accent",
          motion: { preset: "slide-right", atFrame: at(words, 7) },
        },
        {
          id: "l05",
          kind: "text",
          slot: "rightBody",
          text: "每次都加一点难度，立刻要反馈",
          size: "body",
          maxLines: 3,
          motion: { preset: "rise", atFrame: at(words, 9) },
        },
      ],
    }),
  },
  {
    id: "sh04",
    durationInFrames: 150,
    caption: "目标反馈难度复盘四个开关",
    build: (words) => ({
      archetype: "list-reveal",
      label: "04 · 方法",
      ghost: "04",
      backdrop: { variant: "grid", intensity: 0.7 },
      camera: { preset: "none" },
      transitionIn: { preset: "fade" },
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
          id: "l07",
          kind: "shape",
          slot: "num1",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 2) },
        },
        {
          id: "l08",
          kind: "shape",
          slot: "num2",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 5) },
        },
        {
          id: "l09",
          kind: "shape",
          slot: "num3",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 8) },
        },
        {
          id: "l10",
          kind: "shape",
          slot: "num4",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 10) },
        },
        {
          id: "l03",
          kind: "text",
          slot: "item1",
          text: "01  目标：一个可验证的小结果",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 2), stagger: { unit: "line" } },
        },
        {
          id: "l04",
          kind: "text",
          slot: "item2",
          text: "02  反馈：当天就知道对不对",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 5), stagger: { unit: "line" } },
        },
        {
          id: "l05",
          kind: "text",
          slot: "item3",
          text: "03  难度：刚好够不着",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 8), stagger: { unit: "line" } },
        },
        {
          id: "l06",
          kind: "text",
          slot: "item4",
          text: "04  复盘：把错误写成规则",
          size: "body",
          motion: {
            preset: "rise",
            atFrame: at(words, 10),
            stagger: { unit: "line" },
            emphasis: { preset: "glow", atFrame: at(words, 14) },
          },
        },
      ],
    }),
  },
];

/**
 * 32s「预期效果」样片：8 个镜头，把 v0.2 设计里的信息型动效走一遍。
 *
 * 覆盖：开场 / 数字 / 对比 / 清单 / 引用 / 条形图 / 复利 / 收尾。
 * 不覆盖（P1）：真正的 bridge 转场、代码演示、时间线、图片主视觉。
 */
const FILM: DemoTemplate[] = [
  {
    id: "sh01",
    durationInFrames: 120,
    caption: "普通人如何成为天才",
    build: (words) => ({
      archetype: "hero-statement",
      label: "00 · 开场",
      ghost: "?",
      backdrop: { variant: "rings", intensity: 0.85 },
      camera: { preset: "push-in", intensity: "normal" },
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "headline",
          text: "如何成为天才？",
          size: "hero",
          weight: "black",
          maxLines: 1,
          motion: {
            preset: "mask-reveal",
            atFrame: at(words, 0),
            emphasis: { preset: "underline", atFrame: at(words, 5) },
          },
        },
        {
          id: "l02",
          kind: "text",
          slot: "footnote",
          text: "普通人也可以",
          size: "body",
          color: "muted",
          motion: { preset: "rise", atFrame: at(words, 8) },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "decoration",
          region: [0.55, 0.36, 0.42, 0.236],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: at(words, 2), loop: "float" },
        },
        {
          id: "l05",
          kind: "shape",
          slot: "decoration",
          region: [0.64, 0.44, 0.16, 0.09],
          shape: "circle",
          fill: "accent",
          alpha: 0.16,
          motion: { preset: "scale-in", atFrame: at(words, 4), loop: "pulse" },
        },
      ],
    }),
  },
  {
    id: "sh02",
    durationInFrames: 120,
    caption: "只有百分之一的人每天练习九十分钟",
    build: (words) => ({
      archetype: "stat-slam",
      label: "01 · 门槛",
      ghost: "01",
      backdrop: { variant: "halo", intensity: 0.9 },
      camera: { preset: "push-in", intensity: "subtle" },
      transitionIn: { preset: "whip-pan", direction: "left" },
      layers: [
        {
          id: "l01",
          kind: "shape",
          slot: "backdrop",
          region: [0.34, 0.06, 0.8, 0.46],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: 0, speed: "slow", loop: "pulse" },
        },
        {
          id: "l02",
          kind: "chart",
          slot: "stat",
          chart: {
            type: "counter",
            unit: "%",
            series: [{ label: "占比", value: 1 }],
          },
          motion: {
            preset: "count-up",
            atFrame: at(words, 2),
            speed: "slow",
            emphasis: { preset: "glow", atFrame: at(words, 7) },
          },
        },
        {
          id: "l03",
          kind: "text",
          slot: "label",
          text: "的人每天练九十分钟",
          size: "title",
          weight: "black",
          motion: { preset: "rise", atFrame: at(words, 7) },
        },
        {
          id: "l04",
          kind: "text",
          slot: "footnote",
          text: "示意数据 · 非真实统计",
          size: "label",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 12) },
        },
        {
          id: "l05",
          kind: "icon",
          slot: "corner",
          name: "clock",
          style: "line",
          strokeWidth: 1.4,
          motion: { preset: "draw-path", atFrame: at(words, 10) },
        },
      ],
    }),
  },
  {
    id: "sh03",
    durationInFrames: 120,
    caption: "天赋决定起点练习决定终点",
    build: (words) => ({
      archetype: "split-compare",
      label: "02 · 变量",
      ghost: "VS",
      backdrop: { variant: "bands", intensity: 0.8 },
      camera: { preset: "pan-right", intensity: "subtle" },
      transitionIn: { preset: "mask-wipe", direction: "left" },
      layers: [
        {
          id: "l07",
          kind: "shape",
          slot: "leftPanel",
          shape: "rect",
          fill: "surface",
          alpha: 0.55,
          radius: "md",
          motion: { preset: "slide-left", atFrame: 0 },
        },
        {
          id: "l08",
          kind: "shape",
          slot: "rightPanel",
          shape: "rect",
          fill: "accent",
          alpha: 0.12,
          radius: "md",
          motion: { preset: "slide-right", atFrame: at(words, 5) },
        },
        {
          id: "l01",
          kind: "text",
          slot: "leftTitle",
          text: "天赋",
          size: "title",
          weight: "black",
          color: "muted",
          motion: { preset: "slide-left", atFrame: at(words, 0) },
        },
        {
          id: "l02",
          kind: "text",
          slot: "leftBody",
          text: "决定你从哪里开始",
          size: "body",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 2) },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "divider",
          shape: "line",
          fill: "fg",
          alpha: 0.4,
          motion: { preset: "draw-path", atFrame: at(words, 1) },
        },
        {
          id: "l04",
          kind: "text",
          slot: "rightTitle",
          text: "练习",
          size: "title",
          weight: "black",
          color: "accent",
          motion: { preset: "slide-right", atFrame: at(words, 6) },
        },
        {
          id: "l05",
          kind: "text",
          slot: "rightBody",
          text: "决定你能走多远",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 8) },
        },
        {
          id: "l06",
          kind: "icon",
          slot: "decoration",
          name: "trend-up",
          motion: { preset: "draw-path", atFrame: at(words, 10) },
        },
      ],
    }),
  },
  {
    id: "sh04",
    durationInFrames: 140,
    caption: "目标反馈难度复盘",
    build: (words) => ({
      archetype: "list-reveal",
      label: "03 · 方法",
      ghost: "04",
      backdrop: { variant: "grid", intensity: 0.7 },
      transitionIn: { preset: "fade" },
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
          id: "l07",
          kind: "shape",
          slot: "num1",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 2) },
        },
        {
          id: "l08",
          kind: "shape",
          slot: "num2",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 5) },
        },
        {
          id: "l09",
          kind: "shape",
          slot: "num3",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 8) },
        },
        {
          id: "l10",
          kind: "shape",
          slot: "num4",
          shape: "circle",
          fill: "accent",
          alpha: 0.2,
          stroke: "accent",
          motion: { preset: "pop", atFrame: at(words, 10) },
        },
        {
          id: "l03",
          kind: "text",
          slot: "item1",
          text: "01  目标：一个可验证的小结果",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 2), stagger: { unit: "line" } },
        },
        {
          id: "l04",
          kind: "text",
          slot: "item2",
          text: "02  反馈：当天就知道对不对",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 5), stagger: { unit: "line" } },
        },
        {
          id: "l05",
          kind: "text",
          slot: "item3",
          text: "03  难度：刚好够不着",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 8), stagger: { unit: "line" } },
        },
        {
          id: "l06",
          kind: "text",
          slot: "item4",
          text: "04  复盘：把错误写成规则",
          size: "body",
          motion: {
            preset: "rise",
            atFrame: at(words, 10),
            stagger: { unit: "line" },
            emphasis: { preset: "glow", atFrame: at(words, 14) },
          },
        },
      ],
    }),
  },
  {
    id: "sh05",
    durationInFrames: 120,
    caption: "不是更聪明，是更早重复",
    build: (words) => ({
      archetype: "hero-statement",
      label: "04 · 引用",
      ghost: "“",
      backdrop: { variant: "rings", intensity: 0.7 },
      camera: { preset: "push-in", intensity: "subtle" },
      transitionIn: { preset: "fade" },
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "headline",
          text: "更早开始重复",
          size: "hero",
          weight: "black",
          maxLines: 1,
          motion: {
            preset: "blur-in",
            atFrame: at(words, 0),
            emphasis: { preset: "underline", atFrame: at(words, 6) },
          },
        },
        {
          id: "l02",
          kind: "text",
          slot: "footnote",
          text: "不是更聪明，而是更早开始重复 — 刻意练习研究",
          size: "label",
          color: "muted",
          motion: { preset: "rise", atFrame: at(words, 10) },
        },
        {
          id: "l03",
          kind: "icon",
          slot: "decoration",
          region: [0.72, 0.24, 0.14, 0.09],
          name: "spark",
          motion: { preset: "draw-path", atFrame: at(words, 4), loop: "float" },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "decoration",
          region: [0.6, 0.2, 0.34, 0.22],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: at(words, 2), loop: "float" },
        },
      ],
    }),
  },
  {
    id: "sh06",
    durationInFrames: 120,
    caption: "第十年差距是三十七倍",
    build: (words) => ({
      archetype: "stat-slam",
      label: "05 · 复利",
      ghost: "37×",
      backdrop: { variant: "halo", intensity: 0.85 },
      camera: { preset: "push-in", intensity: "normal" },
      transitionIn: { preset: "flash" },
      layers: [
        {
          id: "l01",
          kind: "chart",
          slot: "stat",
          chart: {
            type: "bar",
            series: [
              { label: "普通人", value: 1 },
              { label: "练习者", value: 37 },
            ],
          },
          motion: { preset: "draw-path", atFrame: at(words, 1), speed: "slow" },
        },
        {
          id: "l02",
          kind: "text",
          slot: "label",
          text: "十年，三十七倍",
          size: "title",
          weight: "black",
          motion: { preset: "rise", atFrame: at(words, 5) },
        },
        {
          id: "l03",
          kind: "text",
          slot: "footnote",
          text: "示意数据 · 仅用于版式演示",
          size: "label",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 9) },
        },
      ],
    }),
  },
  {
    id: "sh07",
    durationInFrames: 120,
    caption: "一万小时不如一万次反馈",
    build: (words) => ({
      archetype: "split-compare",
      label: "06 · 纠偏",
      ghost: "1×",
      backdrop: { variant: "bands", intensity: 0.85 },
      camera: { preset: "pan-left", intensity: "subtle" },
      transitionIn: { preset: "whip-pan", direction: "right" },
      layers: [
        {
          id: "l07",
          kind: "shape",
          slot: "leftPanel",
          shape: "rect",
          fill: "surface",
          alpha: 0.55,
          radius: "md",
          motion: { preset: "slide-left", atFrame: 0 },
        },
        {
          id: "l08",
          kind: "shape",
          slot: "rightPanel",
          shape: "rect",
          fill: "accent",
          alpha: 0.12,
          radius: "md",
          motion: { preset: "slide-right", atFrame: at(words, 5) },
        },
        {
          id: "l01",
          kind: "text",
          slot: "leftTitle",
          text: "一万小时",
          size: "title",
          weight: "black",
          color: "muted",
          motion: { preset: "slide-left", atFrame: at(words, 0) },
        },
        {
          id: "l02",
          kind: "text",
          slot: "leftBody",
          text: "重复同一件事",
          size: "body",
          color: "muted",
          motion: { preset: "fade", atFrame: at(words, 2) },
        },
        {
          id: "l03",
          kind: "shape",
          slot: "divider",
          shape: "line",
          fill: "fg",
          alpha: 0.4,
          motion: { preset: "draw-path", atFrame: at(words, 1) },
        },
        {
          id: "l04",
          kind: "text",
          slot: "rightTitle",
          text: "一万次反馈",
          size: "title",
          weight: "black",
          color: "accent",
          motion: { preset: "slide-right", atFrame: at(words, 5) },
        },
        {
          id: "l05",
          kind: "text",
          slot: "rightBody",
          text: "每次都修正一点",
          size: "body",
          motion: { preset: "rise", atFrame: at(words, 7) },
        },
        {
          id: "l06",
          kind: "icon",
          slot: "decoration",
          name: "target",
          motion: { preset: "draw-path", atFrame: at(words, 9), loop: "pulse" },
        },
      ],
    }),
  },
  {
    id: "sh08",
    durationInFrames: 120,
    caption: "从今天开始选一件小事",
    build: (words) => ({
      archetype: "hero-statement",
      label: "07 · 行动",
      ghost: "→",
      backdrop: { variant: "grid", intensity: 0.8 },
      camera: { preset: "pull-out", intensity: "normal" },
      transitionIn: { preset: "zoom-through" },
      layers: [
        {
          id: "l01",
          kind: "text",
          slot: "headline",
          text: "选一件小事",
          size: "hero",
          weight: "black",
          maxLines: 1,
          motion: {
            preset: "mask-reveal",
            atFrame: at(words, 0),
            emphasis: { preset: "underline", atFrame: at(words, 4) },
          },
        },
        {
          id: "l02",
          kind: "text",
          slot: "footnote",
          text: "从今天开始，然后重复一万次",
          size: "body",
          color: "muted",
          motion: { preset: "rise", atFrame: at(words, 7) },
        },
        {
          id: "l04",
          kind: "shape",
          slot: "decoration",
          region: [0.6, 0.4, 0.32, 0.18],
          shape: "ring",
          stroke: "accent",
          motion: { preset: "scale-in", atFrame: at(words, 2), loop: "pulse" },
        },
      ],
    }),
  },
];

function buildProps(templates: readonly DemoTemplate[], size: SizeProps): Props {
  if (size.width > size.height) {
    throw new Error("kit 样片目前只提供 9:16；16:9 待 P1 验收");
  }

  let cursor = 0;
  const shots: ShotProps[] = templates.map((demo) => {
    const words = makeWords(demo.caption, demo.durationInFrames);
    const scene = demo.build(words, demo.durationInFrames);
    const shot: ShotProps = {
      id: demo.id,
      from: cursor,
      durationInFrames: demo.durationInFrames,
      recipe: scene.archetype === "stat-slam" ? "keyword" : "talking-card",
      title: demo.caption,
      words,
      cues: [],
      scene,
    };
    cursor += demo.durationInFrames;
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

export function buildKitDemo(options?: { size?: SizeProps }): Props {
  return buildProps(DEMOS, options?.size ?? { width: 1080, height: 1920 });
}

/** 32s / 8 镜「预期效果」样片。 */
export function buildKitFilm(options?: { size?: SizeProps }): Props {
  return buildProps(FILM, options?.size ?? { width: 1080, height: 1920 });
}

export const KIT_DEMO_THEME = THEME;
