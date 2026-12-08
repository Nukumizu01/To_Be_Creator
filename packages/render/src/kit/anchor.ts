/**
 * 视觉锚点几何校验（design §9.3 / visual-system-v1.0 §3）。
 *
 * 三条路径，满足任意一条即合格：
 * A. 单个非文字层与安全区交集 ≥ 6% 安全区；
 * B. 可见 chart / image；
 * C. ≥3 个独立形状/箭头，各自 ≥0.3% 安全区，联合 bbox ≥6%。
 *
 * 不计：text、字幕、背景/backdrop、单独 logo、ghost/label、1px 细线。
 */

import type { Layer, Scene } from "./types";
import { resolveLayout } from "./layout";

/** 9:16 安全区：x ∈ [6%, 94%]，y ∈ [8%, 87.5%]。 */
export const SAFE_AREA = { x: 0.06, y: 0.08, width: 0.88, height: 0.795 } as const;
export const SAFE_AREA_SHARE = SAFE_AREA.width * SAFE_AREA.height;

export const ANCHOR_MIN_SHARE = 0.06;
export const GROUP_LAYER_MIN_SHARE = 0.003;
export const GROUP_MIN_LAYERS = 3;
/** 最小可见边：1px 级别的细线不算锚点（1080 基准下 8px）。 */
export const MIN_VISIBLE_EDGE_PX = 8;

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnchorCandidate {
  layerId: string;
  slot: string;
  kind: Layer["kind"];
  rect: NormalizedRect;
  clipped: NormalizedRect | null;
  /** 与安全区交集面积 / 安全区面积。 */
  areaShare: number;
  eligible: boolean;
  reason?: "text" | "background" | "logo" | "thin" | "hidden";
}

export type AnchorPath = "single" | "group" | "chart" | "image" | "none";

export interface AnchorCheck {
  ok: boolean;
  path: AnchorPath;
  /** 满足路径的面积（0–1，分母 = 安全区面积）。 */
  area: number;
  areaPct: number;
  candidates: AnchorCandidate[];
  /** 实际承担锚点的 layer.id。 */
  anchors: string[];
  issue?: {
    code: "SCENE_TEXT_ONLY" | "SCENE_NO_ANCHOR";
    path: string;
    message: string;
  };
}

export function rectFromRegion(region: readonly [number, number, number, number]): NormalizedRect {
  return { x: region[0], y: region[1], width: region[2], height: region[3] };
}

export function intersectRect(a: NormalizedRect, b: NormalizedRect): NormalizedRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function rectArea(rect: NormalizedRect): number {
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

function unionRect(rects: readonly NormalizedRect[]): NormalizedRect | null {
  if (rects.length === 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function edgePx(rect: NormalizedRect, size: { width: number; height: number }): number {
  return Math.min(rect.width * size.width, rect.height * size.height);
}

function exclusionReason(
  layer: Layer,
  rect: NormalizedRect,
  size: { width: number; height: number },
): AnchorCandidate["reason"] | undefined {
  if (layer.kind === "text") return "text";
  if (layer.slot === "backdrop" || layer.slot === "background") return "background";
  // 星尘/时间轴 HUD 是氛围层，不能单独承担锚点；月亮/轨道/人物/光柱可以。
  if (
    layer.slot.startsWith("stage-stars") ||
    layer.slot.startsWith("stage-hud") ||
    layer.slot.startsWith("stage-paper") ||
    layer.slot.startsWith("stage-dusk")
  ) {
    return "background";
  }
  if (layer.slot.includes("logo")) return "logo";
  if ((layer.opacity ?? 1) <= 0.05) return "hidden";
  if (layer.kind === "shape" && layer.shape === "line" && edgePx(rect, size) < MIN_VISIBLE_EDGE_PX) {
    return "thin";
  }
  return undefined;
}

/** 测量一个 scene 的锚点；调用方应先保证 archetype / slot 合法。 */
export function checkAnchor(
  scene: Scene,
  options: { size?: { width: number; height: number } } = {},
): AnchorCheck {
  const size = options.size ?? { width: 1080, height: 1920 };
  const freeform = scene.archetype === "freeform" || scene.layers.every((layer) => layer.region);
  const layout = freeform ? null : resolveLayout(scene.archetype, size);
  const safeRect = rectFromRegion([SAFE_AREA.x, SAFE_AREA.y, SAFE_AREA.width, SAFE_AREA.height]);

  const candidates: AnchorCandidate[] = scene.layers.map((layer) => {
    const slot = layout?.slots[layer.slot];
    const region = layer.region ?? slot?.region;
    const rect = region ? rectFromRegion(region) : { x: 0, y: 0, width: 0, height: 0 };
    const clipped = intersectRect(rect, safeRect);
    const areaShare = clipped ? rectArea(clipped) / SAFE_AREA_SHARE : 0;
    const reason = exclusionReason(layer, rect, size);
    return {
      layerId: layer.id,
      slot: layer.slot,
      kind: layer.kind,
      rect,
      clipped,
      areaShare,
      eligible: reason === undefined && areaShare > 0,
      ...(reason === undefined ? {} : { reason }),
    };
  });

  const nonText = candidates.filter((candidate) => candidate.kind !== "text");

  // B. chart / image：可见即合格（背景/logo 已在 eligible 里排除）。
  const visual = candidates.find(
    (candidate) => candidate.eligible && (candidate.kind === "chart" || candidate.kind === "image"),
  );
  if (visual) {
    return {
      ok: true,
      path: visual.kind === "chart" ? "chart" : "image",
      area: visual.areaShare,
      areaPct: visual.areaShare * 100,
      candidates,
      anchors: [visual.layerId],
    };
  }

  // A. 单层大面积。
  const single = candidates
    .filter((candidate) => candidate.eligible && candidate.kind !== "chart" && candidate.kind !== "image")
    .sort((a, b) => b.areaShare - a.areaShare)[0];
  if (single && single.areaShare >= ANCHOR_MIN_SHARE) {
    return {
      ok: true,
      path: "single",
      area: single.areaShare,
      areaPct: single.areaShare * 100,
      candidates,
      anchors: [single.layerId],
    };
  }

  // C. 形状/箭头组。
  const group = candidates.filter(
    (candidate) =>
      candidate.eligible &&
      (candidate.kind === "shape" || candidate.kind === "icon") &&
      candidate.areaShare >= GROUP_LAYER_MIN_SHARE,
  );
  if (group.length >= GROUP_MIN_LAYERS) {
    const clipped = group.flatMap((candidate) => (candidate.clipped ? [candidate.clipped] : []));
    const union = unionRect(clipped);
    const clippedUnion = union ? intersectRect(union, safeRect) : null;
    const unionShare = clippedUnion ? rectArea(clippedUnion) / SAFE_AREA_SHARE : 0;
    if (unionShare >= ANCHOR_MIN_SHARE) {
      return {
        ok: true,
        path: "group",
        area: unionShare,
        areaPct: unionShare * 100,
        candidates,
        anchors: group.map((candidate) => candidate.layerId),
      };
    }
  }

  const textOnly = nonText.length === 0;
  return {
    ok: false,
    path: "none",
    area: 0,
    areaPct: 0,
    candidates,
    anchors: [],
    issue: textOnly
      ? {
          code: "SCENE_TEXT_ONLY",
          path: "scene.layers",
          message: "纯文字镜头：所有可见层都是 text（字幕/logo 不算视觉层）",
        }
      : {
          code: "SCENE_NO_ANCHOR",
          path: "scene.layers",
          message:
            "没有合格视觉锚点：需要单层 ≥6% 安全区、chart/image，或 ≥3 形状/箭头合计 ≥6%",
        },
  };
}
