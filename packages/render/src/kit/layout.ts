/**
 * 版式布局表：archetype + 画幅 → 槽位区域（归一化）。
 *
 * 规则（design §14）：
 * - 全部用相对单位，9:16 与 16:9 各一套；不写死像素；
 * - 内容区避开底部字幕安全区；
 * - 槽位是「唯一合法落点」，模型只在槽位里填内容，不自由拖拽。
 */

import type { ArchetypeId, LayerKind, Region } from "./types";

export interface LayoutSlot {
  region: Region;
  accepts: LayerKind[];
  required?: boolean;
}

export interface ArchetypeLayout {
  id: ArchetypeId;
  slots: Record<string, LayoutSlot>;
  /** 默认背景母题。 */
  backdrop: "rings" | "grid" | "bands" | "halo";
}

type SlotTable = Record<string, LayoutSlot>;

const acceptsAll: LayerKind[] = ["text", "shape", "icon", "chart", "image"];

function slots(
  entries: Record<string, { region: Region; accepts?: LayerKind[]; required?: boolean }>,
): SlotTable {
  return Object.fromEntries(
    Object.entries(entries).map(([name, value]) => [
      name,
      { region: value.region, accepts: value.accepts ?? acceptsAll, required: value.required },
    ]),
  );
}

/* ------------------------------------------------------------------ *
 * 9:16（竖屏）
 * ------------------------------------------------------------------ */

const PORTRAIT: Record<ArchetypeId, SlotTable> = {
  "hero-statement": slots({
    kicker: { region: [0.08, 0.19, 0.84, 0.06], accepts: ["text", "icon"] },
    headline: { region: [0.08, 0.28, 0.84, 0.34], accepts: ["text"], required: true },
    rule: { region: [0.08, 0.655, 0.36, 0.012], accepts: ["shape"] },
    footnote: { region: [0.08, 0.7, 0.84, 0.05], accepts: ["text", "icon"] },
    decoration: { region: [0.52, 0.42, 0.5, 0.34], accepts: ["shape", "icon"] },
  }),
  "stat-slam": slots({
    backdrop: { region: [0.0, 0.0, 1.0, 1.0], accepts: ["shape", "image"] },
    stat: { region: [0.08, 0.24, 0.84, 0.24], accepts: ["text", "chart"], required: true },
    label: { region: [0.08, 0.52, 0.84, 0.16], accepts: ["text"], required: true },
    footnote: { region: [0.08, 0.665, 0.84, 0.05], accepts: ["text"] },
    corner: { region: [0.74, 0.11, 0.18, 0.12], accepts: ["icon", "shape"] },
  }),
  "split-compare": slots({
    leftTitle: { region: [0.06, 0.21, 0.4, 0.12], accepts: ["text"], required: true },
    leftBody: { region: [0.06, 0.33, 0.4, 0.2], accepts: ["text"], required: true },
    divider: { region: [0.49, 0.21, 0.006, 0.44], accepts: ["shape"] },
    rightTitle: { region: [0.54, 0.21, 0.4, 0.12], accepts: ["text"], required: true },
    rightBody: { region: [0.54, 0.33, 0.4, 0.2], accepts: ["text"], required: true },
    decoration: { region: [0.44, 0.64, 0.12, 0.07], accepts: ["shape", "icon"] },
  }),
  "list-reveal": slots({
    heading: { region: [0.07, 0.15, 0.86, 0.12], accepts: ["text"], required: true },
    rule: { region: [0.07, 0.285, 0.3, 0.01], accepts: ["shape"] },
    item1: { region: [0.07, 0.33, 0.86, 0.1], accepts: ["text", "icon"], required: true },
    item2: { region: [0.07, 0.435, 0.86, 0.1], accepts: ["text", "icon"], required: true },
    item3: { region: [0.07, 0.54, 0.86, 0.1], accepts: ["text", "icon"], required: true },
    item4: { region: [0.07, 0.645, 0.86, 0.1], accepts: ["text", "icon"] },
    decoration: { region: [0.62, 0.72, 0.34, 0.1], accepts: ["shape", "icon"] },
  }),
};

/* ------------------------------------------------------------------ *
 * 16:9（横屏）
 * ------------------------------------------------------------------ */

const LANDSCAPE: Record<ArchetypeId, SlotTable> = {
  "hero-statement": slots({
    kicker: { region: [0.07, 0.17, 0.5, 0.08], accepts: ["text", "icon"] },
    headline: { region: [0.07, 0.26, 0.72, 0.32], accepts: ["text"], required: true },
    rule: { region: [0.07, 0.615, 0.24, 0.012], accepts: ["shape"] },
    footnote: { region: [0.07, 0.67, 0.6, 0.06], accepts: ["text", "icon"] },
    decoration: { region: [0.68, 0.18, 0.3, 0.52], accepts: ["shape", "icon"] },
  }),
  "stat-slam": slots({
    backdrop: { region: [0.0, 0.0, 1.0, 1.0], accepts: ["shape", "image"] },
    stat: { region: [0.07, 0.2, 0.46, 0.28], accepts: ["text", "chart"], required: true },
    label: { region: [0.07, 0.51, 0.5, 0.16], accepts: ["text"], required: true },
    footnote: { region: [0.07, 0.68, 0.6, 0.05], accepts: ["text"] },
    corner: { region: [0.8, 0.12, 0.14, 0.16], accepts: ["icon", "shape"] },
  }),
  "split-compare": slots({
    leftTitle: { region: [0.06, 0.2, 0.4, 0.12], accepts: ["text"], required: true },
    leftBody: { region: [0.06, 0.32, 0.4, 0.2], accepts: ["text"], required: true },
    divider: { region: [0.49, 0.2, 0.006, 0.45], accepts: ["shape"] },
    rightTitle: { region: [0.54, 0.2, 0.4, 0.12], accepts: ["text"], required: true },
    rightBody: { region: [0.54, 0.32, 0.4, 0.2], accepts: ["text"], required: true },
    decoration: { region: [0.46, 0.62, 0.08, 0.06], accepts: ["shape", "icon"] },
  }),
  "list-reveal": slots({
    heading: { region: [0.07, 0.14, 0.6, 0.12], accepts: ["text"], required: true },
    rule: { region: [0.07, 0.275, 0.22, 0.01], accepts: ["shape"] },
    item1: { region: [0.07, 0.32, 0.86, 0.085], accepts: ["text", "icon"], required: true },
    item2: { region: [0.07, 0.42, 0.86, 0.085], accepts: ["text", "icon"], required: true },
    item3: { region: [0.07, 0.52, 0.86, 0.085], accepts: ["text", "icon"], required: true },
    item4: { region: [0.07, 0.62, 0.86, 0.085], accepts: ["text", "icon"] },
    decoration: { region: [0.72, 0.3, 0.2, 0.3], accepts: ["shape", "icon"] },
  }),
};

const BACKDROP: Record<ArchetypeId, ArchetypeLayout["backdrop"]> = {
  "hero-statement": "rings",
  "stat-slam": "halo",
  "split-compare": "bands",
  "list-reveal": "grid",
};

export function resolveLayout(
  archetype: ArchetypeId,
  size: { width: number; height: number },
): ArchetypeLayout {
  const table = size.width > size.height ? LANDSCAPE : PORTRAIT;
  return { id: archetype, slots: table[archetype], backdrop: BACKDROP[archetype] };
}

export interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function regionPx(
  region: Region,
  size: { width: number; height: number },
): PixelRect {
  return {
    left: Math.round(region[0] * size.width),
    top: Math.round(region[1] * size.height),
    width: Math.round(region[2] * size.width),
    height: Math.round(region[3] * size.height),
  };
}
