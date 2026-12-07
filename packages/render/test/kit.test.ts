import assert from "node:assert/strict";
import test from "node:test";
import { M1_SCENE_ARCHETYPES, MOTION_PRESETS } from "@video/spec";
import { buildKitDemo, buildKitFilm } from "../src/kit/demo";
import { buildM1Props } from "../src/kit/examples";
import { resolveLayout } from "../src/kit/layout";
import { enterFrames, motionVisual, progressAt, visibleChars } from "../src/kit/motion";
import { BLOCKS, describeModule, listModules, validateScene } from "../src/kit/registry";
import type { Scene } from "../src/kit/types";
import { assertPhysicalProps } from "../src/props";

test("M1 注册表：只注册 6 个 block，manifest 字段齐全", () => {
  assert.deepEqual(
    BLOCKS.map((block) => block.archetype).sort(),
    [...M1_SCENE_ARCHETYPES].sort(),
  );
  for (const block of BLOCKS) {
    const layout = resolveLayout(block.archetype, { width: 1080, height: 1920 });
    const names = block.slots.map((slot) => slot.name).sort();
    assert.deepEqual(names, Object.keys(layout.slots).sort(), `${block.id} 槽位不一致`);
    for (const slot of block.slots) {
      assert.ok(layout.slots[slot.name], `${block.id} manifest 槽位 ${slot.name} 不存在`);
      assert.equal(layout.slots[slot.name]!.required === true, slot.required);
    }
    assert.equal(block.minNonTextLayers, 1);
    assert.ok(block.anchorSlots.length > 0, `${block.id} 缺少 anchorSlots`);
    for (const slot of block.anchorSlots) {
      assert.ok(layout.slots[slot], `${block.id} anchorSlot ${slot} 不在 layout`);
    }
    assert.deepEqual(block.supportedSizes, [{ width: 1080, height: 1920 }]);
    assert.equal(block.exampleScene.archetype, block.archetype);
  }
  assert.equal(describeModule("stat-slam")?.tier, "block");
  assert.equal(listModules("motion").length, MOTION_PRESETS.length);
  assert.equal(describeModule("process"), undefined);
  assert.equal(describeModule("nope"), undefined);
});

test("M1 layout：9:16 槽位不越界，16:9 新 block 明确失败", () => {
  for (const archetype of M1_SCENE_ARCHETYPES) {
    const layout = resolveLayout(archetype, { width: 1080, height: 1920 });
    const required = Object.entries(layout.slots).filter(([, slot]) => slot.required);
    assert.ok(required.length > 0, `${archetype} 没有必有槽位`);
    for (const [, slot] of Object.entries(layout.slots)) {
      const [x, y, w, h] = slot.region;
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0);
      assert.ok(x + w <= 1.2 && y + h <= 1.2, `${archetype} 槽位越界`);
    }
  }
  assert.throws(
    () => resolveLayout("data-chart", { width: 1920, height: 1080 }),
    /LAYOUT_NOT_IMPLEMENTED/,
  );
});

test("运动：同输入同输出，时长在预设上下限内", () => {
  for (const preset of MOTION_PRESETS) {
    const input = {
      frame: 20,
      durationInFrames: 150,
      motion: { preset, atFrame: 6 },
      minSide: 1080,
      seed: "l01",
    } as const;
    const a = motionVisual(input);
    const b = motionVisual(input);
    assert.deepEqual(a, b, `${preset} 不确定`);
    const frames = enterFrames(150, preset);
    assert.ok(frames >= 4 && frames <= 54, `${preset} 时长 ${frames} 超出上下限`);
  }
  assert.equal(progressAt(0, 0, 10), 0);
  assert.equal(progressAt(20, 0, 10), 1);
  assert.equal(visibleChars("天才不是天赋", 0.5), 3);
});

test("M1 storyboard：6 镜 / 720 帧 / 6 个 block 各不相同 / 全部通过校验与锚点", () => {
  const props = assertPhysicalProps(buildM1Props());
  assert.equal(props.shots.length, 6);
  assert.equal(props.durationInFrames, 720);
  assert.deepEqual(
    props.shots.map((shot) => shot.scene?.archetype),
    [...M1_SCENE_ARCHETYPES],
  );
  for (const shot of props.shots) {
    assert.ok(shot.scene, `${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, {
      durationInFrames: shot.durationInFrames,
      words: shot.words,
    });
    assert.equal(result.ok, true, `${shot.id}: ${JSON.stringify(result.errors)}`);
    assert.ok(result.anchor?.ok, `${shot.id} 缺少锚点`);
    assert.ok((result.anchor?.areaPct ?? 0) >= 6, `${shot.id} 锚点面积不足`);
  }
});

test("旧原型 demo / film 仍可通过 scene + 锚点校验", () => {
  const demo = assertPhysicalProps(buildKitDemo());
  assert.equal(demo.shots.length, 4);
  const film = assertPhysicalProps(buildKitFilm());
  assert.equal(film.shots.length, 8);
  assert.equal(film.durationInFrames, 980);
  for (const shot of [...demo.shots, ...film.shots]) {
    assert.ok(shot.scene, `${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, {
      durationInFrames: shot.durationInFrames,
      words: shot.words,
    });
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

test("M1 不注册 process：校验直接失败，不退化成任何 block", () => {
  const process: Scene = {
    archetype: "process",
    layers: [
      {
        id: "l01",
        kind: "shape",
        slot: "node1",
        region: [0.1, 0.2, 0.3, 0.2],
        shape: "circle",
        fill: "accent",
        motion: { preset: "pop" },
      },
    ],
  };
  const result = validateScene(process, { durationInFrames: 150 });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((issue) => issue.code === "SCENE_BLOCK_NOT_IMPLEMENTED"));
});

test("freeform scene：不需要 block/slot，region 直接通过校验", () => {
  const base = {
    archetype: "freeform" as const,
    layers: [
      {
        id: "l01",
        slot: "free-l01",
        kind: "text" as const,
        text: "自由标题",
        size: "title" as const,
        region: [0.08, 0.16, 0.84, 0.2],
        motion: { preset: "fade" as const, atFrame: 0 },
      },
      {
        id: "l02",
        slot: "free-l02",
        kind: "shape" as const,
        shape: "rect" as const,
        fill: "accent" as const,
        region: [0.58, 0.42, 0.3, 0.28],
        motion: { preset: "fade" as const, atFrame: 0 },
      },
    ],
  };
  const result = validateScene(base as never, {
    durationInFrames: 90,
    size: { width: 1080, height: 1920 },
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));

  const missing = validateScene(
    { ...base, layers: [{ ...base.layers[0], region: undefined }] } as never,
    { durationInFrames: 90, size: { width: 1080, height: 1920 } },
  );
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((issue) => issue.code === "SCENE_REGION_MISSING"));
});
