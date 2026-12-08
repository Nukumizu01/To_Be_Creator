import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnchor, SAFE_AREA_SHARE } from "../src/kit/anchor";
import { M1_BLOCK_EXAMPLES } from "../src/kit/examples";
import type { Scene } from "../src/kit/types";

test("锚点：hero 大圆环走单层大面积路径", () => {
  const result = checkAnchor(M1_BLOCK_EXAMPLES["hero-statement"]);
  assert.equal(result.ok, true);
  assert.equal(result.path, "single");
  assert.ok(result.areaPct >= 6);
  assert.deepEqual(result.anchors, ["l03"]);
});

test("锚点：data-chart 的 chart 本身即锚点", () => {
  const result = checkAnchor(M1_BLOCK_EXAMPLES["data-chart"]);
  assert.equal(result.ok, true);
  assert.equal(result.path, "chart");
});

test("锚点：list-reveal 走 ≥3 形状组，联合 bbox ≥6%", () => {
  const result = checkAnchor(M1_BLOCK_EXAMPLES["list-reveal"]);
  assert.equal(result.ok, true);
  assert.equal(result.path, "group");
  assert.ok(result.anchors.length >= 3);
  assert.ok(result.areaPct >= 6);
});

test("锚点：纯文字直接失败（SCENE_TEXT_ONLY）", () => {
  const scene: Scene = {
    archetype: "hero-statement",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "headline",
        text: "只有文字",
        size: "hero",
        motion: { preset: "fade" },
      },
    ],
  };
  const result = checkAnchor(scene);
  assert.equal(result.ok, false);
  assert.equal(result.issue?.code, "SCENE_TEXT_ONLY");
});

test("锚点：1px / 细线装饰不算锚点", () => {
  const scene: Scene = {
    archetype: "hero-statement",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "headline",
        text: "只有标题",
        size: "hero",
        motion: { preset: "fade" },
      },
      {
        id: "l02",
        kind: "shape",
        slot: "rule",
        region: [0.08, 0.65, 0.36, 0.002],
        shape: "line",
        fill: "accent",
        motion: { preset: "draw-path" },
      },
    ],
  };
  const result = checkAnchor(scene);
  assert.equal(result.ok, false);
  assert.equal(result.issue?.code, "SCENE_NO_ANCHOR");
  const line = result.candidates.find((candidate) => candidate.layerId === "l02");
  assert.equal(line?.reason, "thin");
});

test("锚点：背景 / 单独 logo 不算锚点", () => {
  const backdrop: Scene = {
    archetype: "stat-slam",
    layers: [
      {
        id: "l01",
        kind: "shape",
        slot: "backdrop",
        shape: "rect",
        fill: "accent",
        motion: { preset: "fade" },
      },
      {
        id: "l02",
        kind: "text",
        slot: "stat",
        text: "3%",
        size: "stat",
        motion: { preset: "fade" },
      },
    ],
  };
  assert.equal(checkAnchor(backdrop).ok, false);
  assert.equal(
    checkAnchor(backdrop).candidates.find((candidate) => candidate.layerId === "l01")?.reason,
    "background",
  );

  const logo: Scene = {
    archetype: "title-card",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "title",
        text: "章节",
        size: "hero",
        motion: { preset: "fade" },
      },
      {
        id: "l02",
        kind: "icon",
        slot: "logo",
        name: "spark",
        style: "solid",
        motion: { preset: "pop" },
      },
    ],
  };
  const result = checkAnchor(logo);
  assert.equal(result.ok, false);
  assert.equal(
    result.candidates.find((candidate) => candidate.layerId === "l02")?.reason,
    "logo",
  );
});

test("锚点：image 层算锚点（src 已由 AssetResolver 解析）", () => {
  const scene: Scene = {
    archetype: "title-card",
    layers: [
      {
        id: "l01",
        kind: "image",
        slot: "title",
        src: "assets/photo.png",
        fit: "cover",
        motion: { preset: "fade" },
      },
    ],
  };
  const result = checkAnchor(scene);
  assert.equal(result.ok, true);
  assert.equal(result.path, "image");
  assert.deepEqual(result.anchors, ["l01"]);
});

test("锚点：安全区面积分母是 0.88 × 0.795", () => {
  assert.ok(Math.abs(SAFE_AREA_SHARE - 0.6996) < 1e-9);
});
