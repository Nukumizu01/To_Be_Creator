/**
 * Scene 的只读展示辅助。
 *
 * 只做**文案与摘要**，不做 block → 版式的映射：版式由 render 的 SceneRenderer 决定，
 * 这里只把 archetype / layer kind 翻译成中文，供检视面板显示。
 */

import type { IssueStage, Scene } from "./contracts";

export const BLOCK_LABEL: Record<Scene["archetype"], string> = {
  "hero-statement": "金句",
  "stat-slam": "数字冲击",
  "split-compare": "左右对比",
  "list-reveal": "清单揭示",
  "data-chart": "数据图",
  process: "流程",
  diagram: "关系图",
  "image-focus": "图片主视觉",
  quote: "引用",
  "title-card": "章节卡",
  freeform: "自由画面",
};

export function blockLabel(archetype: string | undefined | null): string {
  if (!archetype) return "未设置";
  return BLOCK_LABEL[archetype as Scene["archetype"]] ?? archetype;
}

export const LAYER_KIND_LABEL: Record<Scene["layers"][number]["kind"], string> = {
  text: "文字",
  shape: "形状",
  icon: "图标",
  chart: "图表",
  image: "图片",
};

export const STAGE_LABEL: Record<IssueStage, string> = {
  still: "静帧",
  video: "成片",
};

export interface LayerSummaryItem {
  id: string;
  kind: Scene["layers"][number]["kind"];
  kindLabel: string;
  slot: string;
  detail: string;
}

export interface LayerSummary {
  total: number;
  nonText: number;
  counts: Partial<Record<Scene["layers"][number]["kind"], number>>;
  items: LayerSummaryItem[];
}

/** 图层摘要：kind 计数 + 每层一行（槽位 / 内容），不判断锚点是否合格。 */
export function summarizeLayers(scene: Scene | undefined): LayerSummary | null {
  if (!scene) return null;
  const counts: LayerSummary["counts"] = {};
  const items: LayerSummaryItem[] = scene.layers.map((layer) => {
    counts[layer.kind] = (counts[layer.kind] ?? 0) + 1;
    let detail = "";
    switch (layer.kind) {
      case "text":
        detail = layer.text;
        break;
      case "shape":
        detail = layer.shape;
        break;
      case "icon":
        detail = layer.name;
        break;
      case "chart":
        detail = `${layer.chart.type} · ${layer.chart.series.length} 项`;
        break;
      case "image":
        detail = "素材";
        break;
    }
    return {
      id: layer.id,
      kind: layer.kind,
      kindLabel: LAYER_KIND_LABEL[layer.kind],
      slot: layer.slot,
      detail,
    };
  });

  return {
    total: scene.layers.length,
    nonText: scene.layers.filter((layer) => layer.kind !== "text").length,
    counts,
    items,
  };
}

/** 场景图层摘要的一句话版本：`5 层 · 文字 3 / 形状 2`。 */
export function layerSummaryLine(summary: LayerSummary): string {
  const parts = (Object.keys(summary.counts) as (keyof LayerSummary["counts"])[]).map(
    (kind) => `${LAYER_KIND_LABEL[kind]} ${summary.counts[kind]}`,
  );
  return `${summary.total} 层 · ${parts.join(" / ")}`;
}
