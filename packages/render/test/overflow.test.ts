import assert from "node:assert/strict";
import { test } from "node:test";
import { M1_BLOCK_EXAMPLES } from "../src/kit/examples";
import { validateScene } from "../src/kit/registry";
import type { Scene } from "../src/kit/types";

test("文本溢出：超长文本在窄槽位内放不下直接失败", () => {
  const scene: Scene = {
    archetype: "title-card",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "title",
        text: "短标题",
        size: "hero",
        motion: { preset: "mask-reveal" },
      },
      {
        id: "l02",
        kind: "text",
        slot: "logo",
        text: "这是一段故意写得非常非常长的标题用来检查槽位溢出保护是否生效并且必须失败",
        size: "hero",
        maxLines: 2,
        motion: { preset: "fade" },
      },
      {
        id: "l03",
        kind: "shape",
        slot: "block",
        shape: "rect",
        fill: "accent",
        alpha: 0.2,
        motion: { preset: "scale-in" },
      },
    ],
  };
  const result = validateScene(scene, { durationInFrames: 120 });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((issue) => issue.code === "SCENE_TEXT_OVERFLOW"));
});

test("文本溢出：6 个 golden 样例均不溢出", () => {
  for (const [id, scene] of Object.entries(M1_BLOCK_EXAMPLES)) {
    const result = validateScene(scene, { durationInFrames: 120 });
    assert.equal(
      result.errors.some((issue) => issue.code === "SCENE_TEXT_OVERFLOW"),
      false,
      `${id} 溢出: ${JSON.stringify(result.errors)}`,
    );
  }
});
