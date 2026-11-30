import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeSpec } from "../src/lib/api/http.ts";
import { buildSpec, VOICES } from "../src/lib/api/fixtures.ts";

/** 模拟真接口：spec 里还没有 renderRecipe / degraded（出片侧字段）。 */
function asWireSpec(spec: ReturnType<typeof buildSpec>) {
  return {
    ...spec,
    chapters: spec.chapters.map((chapter) => ({
      ...chapter,
      shots: chapter.shots.map((shot) => {
        const { renderRecipe, degraded, ...wire } = shot;
        void renderRecipe;
        void degraded;
        return wire;
      }),
    })),
  };
}

test("真接口 spec 缺 renderRecipe/degraded 时，适配层按 M1 策略补齐", () => {
  const spec = buildSpec({ id: "sp_wire01", title: "线上形状", ratio: "9:16", voice: VOICES[0]! });
  const normalized = normalizeSpec(asWireSpec(spec) as unknown as typeof spec);
  assert.ok(normalized);

  const shots = normalized.chapters[0]!.shots;
  assert.equal(shots.length, 12);
  for (const shot of shots) {
    assert.equal(typeof shot.renderRecipe, "string");
    assert.equal(typeof shot.degraded, "boolean");
    assert.equal(shot.degraded, shot.renderRecipe !== shot.recipe);
  }

  const dataShot = shots.find((shot) => shot.recipe === "data-viz")!;
  assert.equal(dataShot.renderRecipe, "keyword");
  assert.equal(dataShot.degraded, true);

  const native = shots.find((shot) => shot.recipe === "talking-card")!;
  assert.equal(native.renderRecipe, "talking-card");
  assert.equal(native.degraded, false);
});

test("补齐逻辑幂等：已经带字段的 spec 原样通过", () => {
  const spec = buildSpec({ id: "sp_wire02", title: "已是投影", ratio: "16:9", voice: VOICES[0]! });
  const once = normalizeSpec(spec);
  assert.ok(once);
  assert.deepEqual(once, spec);
});

test("空 spec 不产生伪数据", () => {
  assert.equal(normalizeSpec(null), null);
  assert.equal(normalizeSpec(undefined), null);
});
