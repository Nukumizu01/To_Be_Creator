import assert from "node:assert/strict";
import { test } from "node:test";
import { buildM1Props } from "../src/kit/examples";
import {
  buildStoryboardManifest,
  stillFrame,
  verifyStoryboard,
} from "../src/pipeline/storyboard";

test("storyboard：每镜恰好 3 still，帧号取 10% / 50% / 85%", () => {
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props);
  assert.equal(manifest.pass, true);
  for (const shot of manifest.shots) {
    assert.equal(shot.stills.length, 3);
    assert.deepEqual(
      shot.stills.map((still) => still.fraction),
      [0.1, 0.5, 0.85],
    );
    const source = props.shots.find((item) => item.id === shot.shotId)!;
    for (const still of shot.stills) {
      assert.equal(still.frame, stillFrame(source.durationInFrames, still.fraction));
      assert.ok(still.frame >= 0 && still.frame < source.durationInFrames);
    }
  }
});

test("storyboard@1 形状不变：字段集合稳定", () => {
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props);
  assert.deepEqual(Object.keys(manifest).sort(), [
    "acceptedWithWarnings",
    "blockManifestVersion",
    "chapterId",
    "durationInFrames",
    "fps",
    "pass",
    "propsHash",
    "schemaVersion",
    "shots",
    "size",
  ]);
  assert.deepEqual(Object.keys(manifest.shots[0]!).sort(), [
    "anchorLayers",
    "anchorPath",
    "anchorPct",
    "block",
    "durationInFrames",
    "errors",
    "pass",
    "shotId",
    "stills",
    "warnings",
  ]);
});

test("storyboard 门：没有 manifest / 未 pass / props 变化 / still 缺失都拒绝出片", () => {
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props);

  assert.equal(verifyStoryboard(null, props).ok, false);
  assert.equal(verifyStoryboard(manifest, props).ok, true);

  const changed = { ...props, durationInFrames: props.durationInFrames + 1 };
  assert.equal(verifyStoryboard(manifest, changed).ok, false);

  const failed = structuredClone(manifest);
  failed.shots[0]!.pass = false;
  failed.pass = false;
  assert.equal(verifyStoryboard(failed, props).ok, false);

  const missing = verifyStoryboard(manifest, props, { fileExists: () => false });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((error) => error.includes("still 文件不存在")));
});

test("storyboard block：优先取 shot.block，不被 scene.archetype 覆盖", () => {
  const props = buildM1Props();
  props.shots[0]!.block = "hero-statement";
  const manifest = buildStoryboardManifest(props);
  assert.equal(manifest.shots[0]!.block, "hero-statement");
  const second = props.shots[1]!;
  assert.equal(manifest.shots[1]!.block, second.scene?.archetype ?? "missing");
});
