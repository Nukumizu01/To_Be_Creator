/**
 * M1 分镜场景（mock 数据）。
 *
 * 这里是**内容**：12 个镜头的 6 种 block 填槽。Scene 语义字段与 Spec 0.4.0 一致：
 * 只有 `atWord`（章内绝对词下标），没有帧号/毫秒；帧号由 render-adapter 统一换算。
 *
 * 槽位、图层上限、锚点由 packages/render 的 manifest 定义；本文件不复制规则，
 * 是否合法由 `test/render-parity.test.ts` 调 render 的 `validateScene` 复核。
 */

import type { Scene } from "../contracts";

export type M1Block =
  | "hero-statement"
  | "stat-slam"
  | "split-compare"
  | "list-reveal"
  | "data-chart"
  | "title-card";

export interface SceneSeed {
  /** 镜头标题（与 spec.shot.title 同源）。 */
  title: string;
  kicker: string;
  block: M1Block;
  /** 章节序号，title-card 用。 */
  chapterNo?: string;
  /** 数字镜的主数字与单位。 */
  stat?: { value: number; unit?: string; label: string };
  /** 清单镜的条目（3–4 条）。 */
  items?: string[];
  /** 对比镜左右两侧。 */
  compare?: { left: string; leftBody: string; right: string; rightBody: string };
  /** 图表镜的结论与数据来源说明。 */
  chartScene?: { headline: string; takeaway: string; source: string; series: { label: string; value: number }[] };
  /** 金句镜的副句。 */
  footnote?: string;
}

const TRANSITIONS = ["fade", "mask-wipe", "whip-pan"] as const;

export function buildShotScene(
  seed: SceneSeed,
  options: {
    fromWord: number;
    toWord: number;
    /** 镜头序号：只用于 label / ghost 与转场轮换。 */
    index: number;
    label: string;
  },
): Scene {
  const span = Math.max(1, options.toWord - options.fromWord + 1);
  /** 相对词位 → 章内绝对词下标；越界收敛在镜头内，绝不写帧。 */
  const w = (offset: number) => options.fromWord + Math.min(Math.max(0, offset), span - 1);
  const transitionIn = { preset: TRANSITIONS[options.index % TRANSITIONS.length]! };
  const base = {
    label: options.label,
    ghost: String(options.index + 1).padStart(2, "0"),
    transitionIn,
  };

  switch (seed.block) {
    case "hero-statement":
      return {
        ...base,
        archetype: "hero-statement",
        backdrop: { variant: "rings", intensity: 0.8 },
        camera: { preset: "push-in", intensity: "subtle" },
        layers: [
          {
            id: "l01",
            kind: "text",
            slot: "headline",
            text: seed.title,
            size: "hero",
            weight: "black",
            maxLines: 3,
            motion: {
              preset: "mask-reveal",
              atWord: w(0),
              emphasis: { preset: "underline", atWord: w(Math.floor(span * 0.4)) },
            },
          },
          {
            id: "l02",
            kind: "text",
            slot: "kicker",
            text: seed.kicker,
            size: "label",
            color: "muted",
            motion: { preset: "rise", atWord: w(1) },
          },
          {
            id: "l03",
            kind: "shape",
            slot: "decoration",
            region: [0.52, 0.4, 0.4, 0.34],
            shape: "ring",
            stroke: "accent",
            motion: { preset: "scale-in", atWord: w(2), loop: "float" },
          },
          {
            id: "l04",
            kind: "shape",
            slot: "rule",
            shape: "line",
            fill: "accent",
            radius: "full",
            motion: { preset: "draw-path", atWord: w(3) },
          },
          {
            id: "l05",
            kind: "text",
            slot: "footnote",
            text: seed.footnote ?? "继续说下去",
            size: "body",
            color: "muted",
            motion: { preset: "rise", atWord: w(6) },
          },
        ],
      };

    case "stat-slam": {
      const stat = seed.stat ?? { value: 11, unit: "分钟", label: "末班车还有" };
      return {
        ...base,
        archetype: "stat-slam",
        backdrop: { variant: "halo", intensity: 0.9 },
        camera: { preset: "push-in", intensity: "subtle" },
        layers: [
          {
            id: "l01",
            kind: "chart",
            slot: "stat",
            chart: {
              type: "counter",
              ...(stat.unit ? { unit: stat.unit } : {}),
              series: [{ label: "数值", value: stat.value }],
            },
            motion: {
              preset: "count-up",
              atWord: w(2),
              speed: "slow",
              emphasis: { preset: "glow", atWord: w(Math.floor(span * 0.5)) },
            },
          },
          {
            id: "l02",
            kind: "text",
            slot: "label",
            text: stat.label,
            size: "title",
            weight: "black",
            motion: { preset: "rise", atWord: w(4) },
          },
          {
            id: "l03",
            kind: "text",
            slot: "footnote",
            text: seed.footnote ?? "表还没停",
            size: "label",
            color: "muted",
            motion: { preset: "fade", atWord: w(6) },
          },
          {
            id: "l04",
            kind: "shape",
            slot: "corner",
            shape: "ring",
            stroke: "accent",
            motion: { preset: "scale-in", atWord: w(1), loop: "pulse" },
          },
        ],
      };
    }

    case "split-compare": {
      const compare = seed.compare ?? {
        left: "等",
        leftBody: "留在站台",
        right: "走",
        rightBody: "上车离开",
      };
      return {
        ...base,
        archetype: "split-compare",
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
            motion: { preset: "slide-left", atWord: w(0) },
          },
          {
            id: "l02",
            kind: "shape",
            slot: "rightPanel",
            shape: "rect",
            fill: "accent",
            alpha: 0.12,
            radius: "md",
            motion: { preset: "slide-right", atWord: w(2) },
          },
          {
            id: "l03",
            kind: "text",
            slot: "leftTitle",
            text: compare.left,
            size: "title",
            weight: "black",
            color: "muted",
            motion: { preset: "slide-left", atWord: w(0) },
          },
          {
            id: "l04",
            kind: "text",
            slot: "leftBody",
            text: compare.leftBody,
            size: "body",
            color: "muted",
            maxLines: 2,
            motion: { preset: "fade", atWord: w(1) },
          },
          {
            id: "l05",
            kind: "shape",
            slot: "divider",
            shape: "line",
            fill: "accent",
            motion: { preset: "draw-path", atWord: w(1) },
          },
          {
            id: "l06",
            kind: "text",
            slot: "rightTitle",
            text: compare.right,
            size: "title",
            weight: "black",
            color: "accent",
            motion: { preset: "slide-right", atWord: w(3) },
          },
          {
            id: "l07",
            kind: "text",
            slot: "rightBody",
            text: compare.rightBody,
            size: "body",
            maxLines: 2,
            motion: { preset: "rise", atWord: w(4) },
          },
          {
            id: "l08",
            kind: "icon",
            slot: "decoration",
            name: "target",
            strokeWidth: 1.6,
            motion: { preset: "draw-path", atWord: w(5), loop: "pulse" },
          },
        ],
      };
    }

    case "list-reveal": {
      const items = (seed.items ?? ["先说清楚", "再做一次", "最后复盘"]).slice(0, 3);
      const numbered = ["01", "02", "03"];
      return {
        ...base,
        archetype: "list-reveal",
        backdrop: { variant: "grid", intensity: 0.7 },
        layers: [
          {
            id: "l01",
            kind: "text",
            slot: "heading",
            text: seed.title,
            size: "title",
            weight: "black",
            motion: { preset: "mask-reveal", atWord: w(0) },
          },
          {
            id: "l02",
            kind: "shape",
            slot: "rule",
            shape: "line",
            fill: "accent",
            motion: { preset: "draw-path", atWord: w(1) },
          },
          {
            id: "l03",
            kind: "shape",
            slot: "rail",
            shape: "rect",
            fill: "accent",
            alpha: 0.18,
            radius: "full",
            motion: { preset: "scale-in", atWord: w(1) },
          },
          ...[0, 1, 2].flatMap((index) => {
            const n = index + 1;
            const at = w(2 + index * 2);
            return [
              {
                id: `l0${4 + index * 2}`,
                kind: "shape" as const,
                slot: `num${n}`,
                shape: "circle" as const,
                fill: "accent" as const,
                alpha: 0.2,
                stroke: "accent" as const,
                motion: { preset: "pop" as const, atWord: at },
              },
              {
                id: `l0${5 + index * 2}`,
                kind: "text" as const,
                slot: `item${n}`,
                text: `${numbered[index]}  ${items[index]}`,
                size: "body" as const,
                motion: { preset: "rise" as const, atWord: at },
              },
            ];
          }),
        ],
      };
    }

    case "data-chart": {
      const chart = seed.chartScene ?? {
        headline: seed.title,
        takeaway: seed.title,
        source: "数据来自信里的记录",
        series: [{ label: "样本", value: 1 }],
      };
      return {
        ...base,
        archetype: "data-chart",
        backdrop: { variant: "grid", intensity: 0.65 },
        camera: { preset: "push-in", intensity: "subtle" },
        layers: [
          {
            id: "l01",
            kind: "text",
            slot: "heading",
            text: chart.headline,
            size: "title",
            weight: "black",
            motion: { preset: "mask-reveal", atWord: w(0) },
          },
          {
            id: "l02",
            kind: "chart",
            slot: "chart",
            chart: { type: "bar", unit: "次", series: chart.series },
            motion: { preset: "draw-path", atWord: w(2), speed: "slow" },
          },
          {
            id: "l03",
            kind: "text",
            slot: "takeaway",
            text: chart.takeaway,
            size: "title",
            color: "accent",
            motion: {
              preset: "rise",
              atWord: w(4),
              emphasis: { preset: "underline", atWord: w(6) },
            },
          },
          {
            id: "l04",
            kind: "shape",
            slot: "underline",
            shape: "line",
            fill: "accent",
            motion: { preset: "draw-path", atWord: w(6) },
          },
          {
            id: "l05",
            kind: "text",
            slot: "source",
            text: chart.source,
            size: "label",
            color: "muted",
            motion: { preset: "fade", atWord: w(7) },
          },
        ],
      };
    }

    case "title-card":
      return {
        ...base,
        archetype: "title-card",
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
            motion: { preset: "mask-reveal", atWord: w(0) },
          },
          {
            id: "l02",
            kind: "text",
            slot: "chapterNo",
            text: seed.chapterNo ?? "第 1 章",
            size: "label",
            color: "accent",
            motion: { preset: "mask-reveal", atWord: w(1) },
          },
          {
            id: "l03",
            kind: "text",
            slot: "title",
            text: seed.title,
            size: "hero",
            weight: "black",
            motion: {
              preset: "mask-reveal",
              atWord: w(2),
              emphasis: { preset: "pop", atWord: w(4) },
            },
          },
          {
            id: "l04",
            kind: "text",
            slot: "subtitle",
            text: seed.kicker,
            size: "body",
            color: "muted",
            motion: { preset: "rise", atWord: w(3) },
          },
          {
            id: "l05",
            kind: "icon",
            slot: "logo",
            name: "spark",
            style: "line",
            motion: { preset: "pop", atWord: w(5) },
          },
        ],
      };
  }
}
