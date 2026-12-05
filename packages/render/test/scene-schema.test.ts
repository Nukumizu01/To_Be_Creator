import assert from "node:assert/strict";
import { test } from "node:test";
import { SceneSchema } from "@video/spec";
import { SceneSchema as CompatibilitySceneSchema } from "../src/kit/schema";
import { validatePhysicalScene } from "../src/kit/sceneTime";
import { M1_BLOCK_EXAMPLES, buildM1Props } from "../src/kit/examples";
import { assertPhysicalProps, findForbiddenKeys } from "../src/props";

test("SceneSchema 唯一来源是 @video/spec，本地只是兼容再导出", () => {
  assert.equal(CompatibilitySceneSchema, SceneSchema);
});

test("Spec schema 只接受 atWord，不接受 atFrame", () => {
  const result = SceneSchema.safeParse({
    archetype: "hero-statement",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "headline",
        text: "标题",
        size: "hero",
        motion: { preset: "fade", atFrame: 0 },
      },
    ],
  });
  assert.equal(result.success, false);
});

test("6 个 M1 golden 全部通过物理 scene → Spec schema", () => {
  for (const [id, scene] of Object.entries(M1_BLOCK_EXAMPLES)) {
    const result = validatePhysicalScene(scene, []);
    assert.equal(result.ok, true, `${id}: ${JSON.stringify(result.errors)}`);
  }
});

test("未知字段仍被 Spec strict schema 拒绝", () => {
  const scene = structuredClone(M1_BLOCK_EXAMPLES["hero-statement"]) as Record<string, unknown>;
  scene.unexpected = true;
  const result = validatePhysicalScene(scene, []);
  assert.equal(result.ok, false);
});

test("物理 props 不得出现 atWord / assetId / 语义字段", () => {
  const props = structuredClone(buildM1Props());
  const layer = props.shots[0]!.scene!.layers[0]!;
  (layer.motion as unknown as Record<string, unknown>).atWord = 0;
  assert.throws(() => assertPhysicalProps(props), /atWord/);

  const copy = structuredClone(buildM1Props());
  (copy.shots[0]!.scene!.layers[0] as Record<string, unknown>).assetId =
    `sha256:${"a".repeat(64)}`;
  assert.throws(() => assertPhysicalProps(copy), /assetId/);

  assert.equal(findForbiddenKeys(buildM1Props()).length, 0);
});

test("物理 props 不得夹带 M1 未注册 block（process）", () => {
  const props = structuredClone(buildM1Props());
  props.shots[0]!.scene!.archetype = "process";
  assert.throws(() => assertPhysicalProps(props), /M1 不渲染 block process/);
});
