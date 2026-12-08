/**
 * 版式布局表：archetype + 画幅 → 槽位区域（归一化）。
 *
 * 规则（design §14）：
 * - 全部用相对单位，不写死像素；
 * - 内容区避开底部字幕安全区；
 * - 槽位是「唯一合法落点」，模型只在槽位里填内容，不自由拖拽。
 *
 * M1 只验收 9:16 × 1080p；16:9 仍是原型表，data-chart / title-card 的 16:9
 * 布局留到 M2，请求时明确失败而不是静默回退。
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
 * 9:16（竖屏，M1 唯一验收画幅）
 * ------------------------------------------------------------------ */

const PORTRAIT: Record<ArchetypeId, SlotTable> = {
  "hero-statement": slots({
    kicker: { region: [0.08, 0.19, 0.84, 0.06], accepts: ["text", "icon"] },
    headline: { region: [0.08, 0.28, 0.84, 0.34], accepts: ["text"], required: true },
    rule: { region: [0.08, 0.655, 0.36, 0.012], accepts: ["shape"] },
    footnote: { region: [0.08, 0.7, 0.84, 0.05], accepts: ["text", "icon"] },
    decoration: { region: [0.52, 0.4, 0.4, 0.36], accepts: ["shape", "icon"] },
  }),
  "stat-slam": slots({
    backdrop: { region: [0.0, 0.0, 1.0, 1.0], accepts: ["shape", "image"] },
    stat: { region: [0.08, 0.24, 0.84, 0.24], accepts: ["text", "chart"], required: true },
    label: { region: [0.08, 0.52, 0.84, 0.16], accepts: ["text"], required: true },
    footnote: { region: [0.08, 0.665, 0.84, 0.05], accepts: ["text"] },
    corner: { region: [0.74, 0.11, 0.18, 0.12], accepts: ["icon", "shape"] },
  }),
  "split-compare": slots({
    leftPanel: { region: [0.06, 0.18, 0.4, 0.38], accepts: ["shape"] },
    rightPanel: { region: [0.54, 0.18, 0.4, 0.38], accepts: ["shape"] },
    leftTitle: { region: [0.08, 0.21, 0.36, 0.1], accepts: ["text"], required: true },
    leftBody: { region: [0.08, 0.32, 0.36, 0.2], accepts: ["text"] },
    divider: { region: [0.49, 0.2, 0.012, 0.34], accepts: ["shape"] },
    rightTitle: { region: [0.56, 0.21, 0.36, 0.1], accepts: ["text"], required: true },
    rightBody: { region: [0.56, 0.32, 0.36, 0.2], accepts: ["text"] },
    decoration: { region: [0.46, 0.63, 0.08, 0.06], accepts: ["shape", "icon"] },
  }),
  "list-reveal": slots({
    heading: { region: [0.07, 0.14, 0.86, 0.1], accepts: ["text"], required: true },
    rule: { region: [0.07, 0.255, 0.3, 0.01], accepts: ["shape"] },
    rail: { region: [0.07, 0.32, 0.014, 0.405], accepts: ["shape"] },
    num1: { region: [0.07, 0.32, 0.11, 0.075], accepts: ["shape", "icon"], required: true },
    num2: { region: [0.07, 0.43, 0.11, 0.075], accepts: ["shape", "icon"], required: true },
    num3: { region: [0.07, 0.54, 0.11, 0.075], accepts: ["shape", "icon"], required: true },
    num4: { region: [0.07, 0.65, 0.11, 0.075], accepts: ["shape", "icon"] },
    item1: { region: [0.21, 0.32, 0.72, 0.08], accepts: ["text"], required: true },
    item2: { region: [0.21, 0.43, 0.72, 0.08], accepts: ["text"], required: true },
    item3: { region: [0.21, 0.54, 0.72, 0.08], accepts: ["text"], required: true },
    item4: { region: [0.21, 0.65, 0.72, 0.08], accepts: ["text"] },
    decoration: { region: [0.62, 0.75, 0.3, 0.1], accepts: ["shape", "icon"] },
  }),
  "data-chart": slots({
    heading: { region: [0.08, 0.12, 0.84, 0.1], accepts: ["text"] },
    chart: { region: [0.08, 0.25, 0.84, 0.4], accepts: ["chart"], required: true },
    takeaway: { region: [0.08, 0.67, 0.84, 0.08], accepts: ["text"] },
    unit: { region: [0.08, 0.2, 0.3, 0.04], accepts: ["text"] },
    source: { region: [0.08, 0.76, 0.84, 0.04], accepts: ["text"] },
    underline: { region: [0.08, 0.745, 0.4, 0.008], accepts: ["shape"] },
    decoration: { region: [0.72, 0.12, 0.2, 0.08], accepts: ["shape", "icon"] },
  }),
  "title-card": slots({
    block: { region: [0.06, 0.18, 0.88, 0.16], accepts: ["shape"] },
    chapterNo: { region: [0.08, 0.2, 0.84, 0.12], accepts: ["text", "chart"] },
    title: { region: [0.08, 0.4, 0.84, 0.18], accepts: ["text"], required: true },
    subtitle: { region: [0.08, 0.6, 0.84, 0.07], accepts: ["text"] },
    decoration: { region: [0.06, 0.63, 0.88, 0.08], accepts: ["shape", "icon"] },
    logo: { region: [0.08, 0.72, 0.2, 0.05], accepts: ["icon", "image"] },
  }),
  /* M2：未实现，不允许进入 M1 注册表；这里保留类型完整性。 */
  process: {},
  diagram: {},
  "image-focus": {},
  quote: {},
  freeform: {},
};

/* ------------------------------------------------------------------ *
 * 16:9（原型表；M1 不验收，M2 补齐新 block）
 * ------------------------------------------------------------------ */

const LANDSCAPE: Partial<Record<ArchetypeId, SlotTable>> = {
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
    leftPanel: { region: [0.06, 0.17, 0.4, 0.4], accepts: ["shape"] },
    rightPanel: { region: [0.54, 0.17, 0.4, 0.4], accepts: ["shape"] },
    leftTitle: { region: [0.08, 0.2, 0.36, 0.12], accepts: ["text"], required: true },
    leftBody: { region: [0.08, 0.32, 0.36, 0.2], accepts: ["text"] },
    divider: { region: [0.49, 0.2, 0.012, 0.38], accepts: ["shape"] },
    rightTitle: { region: [0.56, 0.2, 0.36, 0.12], accepts: ["text"], required: true },
    rightBody: { region: [0.56, 0.32, 0.36, 0.2], accepts: ["text"] },
    decoration: { region: [0.46, 0.62, 0.08, 0.06], accepts: ["shape", "icon"] },
  }),
  "list-reveal": slots({
    heading: { region: [0.07, 0.14, 0.6, 0.12], accepts: ["text"], required: true },
    rule: { region: [0.07, 0.275, 0.22, 0.01], accepts: ["shape"] },
    rail: { region: [0.07, 0.32, 0.012, 0.3], accepts: ["shape"] },
    num1: { region: [0.07, 0.32, 0.06, 0.06], accepts: ["shape", "icon"], required: true },
    num2: { region: [0.07, 0.4, 0.06, 0.06], accepts: ["shape", "icon"], required: true },
    num3: { region: [0.07, 0.48, 0.06, 0.06], accepts: ["shape", "icon"], required: true },
    num4: { region: [0.07, 0.56, 0.06, 0.06], accepts: ["shape", "icon"] },
    item1: { region: [0.15, 0.32, 0.78, 0.06], accepts: ["text"], required: true },
    item2: { region: [0.15, 0.4, 0.78, 0.06], accepts: ["text"], required: true },
    item3: { region: [0.15, 0.48, 0.78, 0.06], accepts: ["text"], required: true },
    item4: { region: [0.15, 0.56, 0.78, 0.06], accepts: ["text"] },
    decoration: { region: [0.72, 0.3, 0.2, 0.3], accepts: ["shape", "icon"] },
  }),
};

const BACKDROP: Record<ArchetypeId, ArchetypeLayout["backdrop"]> = {
  "hero-statement": "rings",
  "stat-slam": "halo",
  "split-compare": "bands",
  "list-reveal": "grid",
  "data-chart": "grid",
  "title-card": "bands",
  process: "grid",
  diagram: "grid",
  "image-focus": "halo",
  quote: "bands",
  freeform: "halo",
};

export class LayoutNotImplementedError extends Error {
  override name = "LayoutNotImplementedError";
  readonly code = "LAYOUT_NOT_IMPLEMENTED";
  readonly archetype: string;
  readonly size: { width: number; height: number };

  constructor(archetype: string, size: { width: number; height: number }) {
    super(
      `LAYOUT_NOT_IMPLEMENTED: ${archetype} 没有 ${size.width}×${size.height} 布局；M1 只验收 9:16 × 1080p`,
    );
    this.archetype = archetype;
    this.size = size;
  }
}

export function resolveLayout(
  archetype: ArchetypeId,
  size: { width: number; height: number },
): ArchetypeLayout {
  const portrait = size.width <= size.height;
  const table = portrait ? PORTRAIT[archetype] : LANDSCAPE[archetype];
  if (!table || Object.keys(table).length === 0) {
    throw new LayoutNotImplementedError(archetype, size);
  }
  return { id: archetype, slots: table, backdrop: BACKDROP[archetype] };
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
