import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildStyleBaseline,
  compareStyleBaseline,
  type StyleBaselinePack,
} from "../src/styleBaseline";

const pack: StyleBaselinePack = {
  id: "noir-cinema",
  sha256: "a".repeat(64),
  bytes: 100,
  averageRgb: [32, 34, 47],
  font: "Noto Sans SC",
  motion: "noir-cinema-slow",
  palette: ["#0A1024", "#F4EAD6", "#E8B45A"],
};

test("style baseline：相同输入通过", () => {
  const baseline = buildStyleBaseline({
    spec: "spec-scene-60s.json",
    shotId: "sh01",
    frame: 30,
    results: [pack],
  });
  assert.deepEqual(compareStyleBaseline(baseline, [pack]), { ok: true, diffs: [] });
});

test("style baseline：hash / 字体 / 调色板变化能定位", () => {
  const baseline = buildStyleBaseline({
    spec: "spec-scene-60s.json",
    shotId: "sh01",
    frame: 30,
    results: [pack],
  });
  const changed: StyleBaselinePack = {
    ...pack,
    sha256: "b".repeat(64),
    font: "Noto Serif SC",
    palette: ["#FFFFFF", "#000000", "#FF0000"],
    averageRgb: [240, 240, 240],
  };
  const result = compareStyleBaseline(baseline, [changed]);
  assert.equal(result.ok, false);
  assert.ok(result.diffs.some((diff) => diff.includes("sha256")));
  assert.ok(result.diffs.some((diff) => diff.includes("font")));
  assert.ok(result.diffs.some((diff) => diff.includes("palette")));
  assert.ok(result.diffs.some((diff) => diff.includes("averageRgb")));
});

test("style baseline：新增 / 缺少 pack 都会失败", () => {
  const baseline = buildStyleBaseline({
    spec: "spec-scene-60s.json",
    shotId: "sh01",
    frame: 30,
    results: [pack],
  });
  assert.ok(compareStyleBaseline(baseline, []).diffs.some((diff) => diff.includes("缺少 pack")));
  assert.ok(
    compareStyleBaseline(baseline, [pack, { ...pack, id: "parchment" }]).diffs.some((diff) =>
      diff.includes("新增 pack"),
    ),
  );
});
