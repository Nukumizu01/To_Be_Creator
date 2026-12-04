import assert from "node:assert/strict";
import test from "node:test";
import { buildKitDemo, buildKitFilm } from "../src/kit/demo";
import { resolveLayout } from "../src/kit/layout";
import { enterFrames, motionVisual, progressAt, visibleChars } from "../src/kit/motion";
import { BLOCKS, describeModule, listModules, validateScene } from "../src/kit/registry";
import { ARCHETYPES, MOTION_PRESETS, type Scene } from "../src/kit/types";
import { assertPhysicalProps } from "../src/props";

test("每个 archetype 在 9:16 与 16:9 都有必有槽位", () => {
  for (const archetype of ARCHETYPES) {
    for (const size of [
      { width: 1080, height: 1920 },
      { width: 1920, height: 1080 },
    ]) {
      const layout = resolveLayout(archetype, size);
      const required = Object.entries(layout.slots).filter(([, slot]) => slot.required);
      assert.ok(required.length > 0, `${archetype} 没有必有槽位`);
      for (const [, slot] of Object.entries(layout.slots)) {
        const [x, y, w, h] = slot.region;
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0);
        assert.ok(x + w <= 1.2 && y + h <= 1.2, `${archetype} 槽位越界`);
      }
    }
  }
});

test("注册表：manifest 与 layout 槽位一致", () => {
  assert.equal(BLOCKS.length, ARCHETYPES.length);
  for (const block of BLOCKS) {
    const layout = resolveLayout(block.archetype, { width: 1080, height: 1920 });
    const names = block.slots.map((slot) => slot.name).sort();
    assert.deepEqual(names, Object.keys(layout.slots).sort());
    for (const slot of block.slots) {
      assert.ok(layout.slots[slot.name], `${block.id} manifest 槽位 ${slot.name} 不存在`);
      assert.equal(layout.slots[slot.name]!.required === true, slot.required);
    }
  }
  assert.equal(describeModule("stat-slam")?.tier, "block");
  assert.equal(listModules("motion").length, MOTION_PRESETS.length);
  assert.equal(describeModule("nope"), undefined);
});

test("运动：同输入同输出，时长在预设上下限内", () => {
  for (const preset of MOTION_PRESETS) {
    const a = motionVisual({
      frame: 20,
      durationInFrames: 150,
      motion: { preset, atFrame: 6 },
      minSide: 1080,
      seed: "l01",
    });
    const b = motionVisual({
      frame: 20,
      durationInFrames: 150,
      motion: { preset, atFrame: 6 },
      minSide: 1080,
      seed: "l01",
    });
    assert.deepEqual(a, b, `${preset} 不确定`);
    const frames = enterFrames(150, preset);
    assert.ok(frames >= 4 && frames <= 54, `${preset} 时长 ${frames} 超出上下限`);
  }
  assert.equal(progressAt(0, 0, 10), 0);
  assert.equal(progressAt(20, 0, 10), 1);
  assert.equal(visibleChars("天才不是天赋", 0.5), 3);
});

test("demo props 通过物理层校验", () => {
  const props = assertPhysicalProps(buildKitDemo());
  assert.equal(props.shots.length, 4);
  assert.equal(props.durationInFrames, 600);
  for (const shot of props.shots) {
    assert.ok(shot.scene, `${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, { durationInFrames: shot.durationInFrames });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  }
});

test("32s 预期效果样片：8 镜 / 980 帧 / 全部通过 scene 校验", () => {
  const props = assertPhysicalProps(buildKitFilm());
  assert.equal(props.shots.length, 8);
  assert.equal(props.durationInFrames, 980);
  for (const shot of props.shots) {
    assert.ok(shot.scene, `${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, { durationInFrames: shot.durationInFrames });
    assert.equal(result.ok, true, `${shot.id}: ${JSON.stringify(result.errors)}`);
  }
});

test("scene 校验：缺必有槽位 / 槽位重复 / 未知锚点", () => {
  const base: Scene = {
    archetype: "hero-statement",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "kicker",
        text: "只有 kicker",
        size: "label",
        motion: { preset: "fade" },
      },
    ],
  };
  const missing = validateScene(base, { durationInFrames: 150 });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((issue) => issue.code === "SCENE_REQUIRED_SLOT"));

  const duplicate: Scene = {
    archetype: "hero-statement",
    layers: [
      ...base.layers,
      {
        id: "l02",
        kind: "text",
        slot: "kicker",
        text: "第二个 kicker",
        size: "label",
        motion: { preset: "fade" },
      },
      {
        id: "l03",
        kind: "text",
        slot: "headline",
        text: "标题",
        size: "hero",
        motion: { preset: "fade", atFrame: 999 },
      },
    ],
  };
  const result = validateScene(duplicate, { durationInFrames: 150 });
  assert.ok(result.errors.some((issue) => issue.code === "SCENE_SLOT_DUPLICATE"));
  assert.ok(result.errors.some((issue) => issue.code === "SCENE_ANCHOR"));
});
