import assert from "node:assert/strict";
import test from "node:test";
import type { Scene } from "@video/spec";
import { deriveArtDirection } from "../src/generation/artDirection.js";
import { expandCinematicScene } from "../src/generation/sceneExpand.js";

function legacyScene(): Scene {
  return {
    archetype: "freeform",
    ghost: "三",
    layers: [
      {
        id: "l01",
        kind: "shape",
        slot: "free-l01",
        region: [0, 0, 1, 1],
        shape: "rect",
        fill: "surface",
        motion: { preset: "fade" },
      },
      {
        id: "l02",
        kind: "shape",
        slot: "free-l02",
        region: [0.6, 0.5, 0.32, 0.3],
        shape: "rect",
        fill: "accent",
        alpha: 0.9,
        motion: { preset: "slide-left" },
      },
      {
        id: "l03",
        kind: "text",
        slot: "free-l03",
        region: [0.07, 0.14, 0.5, 0.14],
        text: "走错方向",
        size: "label",
        motion: { preset: "fade" },
      },
      {
        id: "l04",
        kind: "text",
        slot: "free-l04",
        region: [0.07, 0.31, 0.34, 0.07],
        text: "一进门就慌",
        size: "label",
        motion: { preset: "fade" },
      },
    ],
  };
}

const direction = deriveArtDirection({ mood: "void-spotlight" });

test("expandCinematicScene：删大色块/全屏块/ghost，标题不复读字幕", () => {
  const scene = expandCinematicScene({
    scene: legacyScene(),
    index: 0,
    total: 3,
    direction,
    narration: "第一次挂号最怕走错方向一进门就慌",
  });

  assert.equal(
    scene.layers.some((layer) => layer.kind === "shape" && layer.slot.startsWith("free-")),
    false,
    "自由 shape 必须全部删除",
  );
  assert.equal(scene.ghost, undefined, "ghost 必须删除");
  assert.ok(scene.layers.some((layer) => layer.slot === "stage-moon"), "首镜应有月亮");
  assert.ok(scene.layers.some((layer) => layer.slot === "stage-orbit"), "首镜应有轨道");
  const text = scene.layers.filter((layer) => layer.kind === "text");
  assert.equal(text.length, 1, "标题块只保留 1 个 text 层");
  assert.ok(text[0]!.kind === "text" && text[0]!.size === "hero");
  assert.equal(text[0]!.kind === "text" ? text[0]!.text : "", "01", "整句复读时退回章节号");
  assert.deepEqual(
    scene.layers.map((layer) => layer.id),
    scene.layers.map((_, index) => `l${String(index + 1).padStart(2, "0")}`),
    "layer id 必须连续、代码生成",
  );
  assert.ok(scene.layers.length <= 12);
});

test("expandCinematicScene：舞台按镜轮换（月亮 / 人物 / 光晕），不 11 镜同构", () => {
  const base = legacyScene();
  const second = expandCinematicScene({ scene: base, index: 1, total: 3, direction });
  const third = expandCinematicScene({ scene: base, index: 2, total: 3, direction });

  assert.ok(second.layers.some((layer) => layer.slot === "stage-figure"), "第二镜应有人物");
  assert.ok(second.layers.some((layer) => layer.slot === "stage-halo"), "第二镜应有光晕");
  assert.equal(second.layers.some((layer) => layer.slot === "stage-moon"), false);
  assert.equal(third.layers.some((layer) => layer.slot === "stage-figure"), false, "第三镜只留光晕");
  assert.ok(third.layers.some((layer) => layer.slot === "stage-halo"));
});

test("expandCinematicScene：模板版式转 freeform，stage-* 不再触发 SCENE_SLOT_MISSING", () => {
  const template: Scene = {
    archetype: "hero-statement",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "headline",
        region: [0.08, 0.3, 0.84, 0.2],
        text: "同步沟通是稀缺资源",
        size: "hero",
        motion: { preset: "rise" },
      },
      {
        id: "l02",
        kind: "text",
        slot: "kicker",
        region: [0.08, 0.2, 0.5, 0.06],
        text: "会议 ≠ 勤快",
        size: "label",
        motion: { preset: "fade" },
      },
    ],
  };

  const scene = expandCinematicScene({ scene: template, index: 5, total: 10, direction });

  assert.equal(scene.archetype, "freeform", "注入 stage-* 后必须转 freeform");
  assert.ok(
    scene.layers.some((layer) => layer.slot.startsWith("stage-")),
    "仍要有舞台层",
  );
  for (const layer of scene.layers) {
    assert.ok(layer.region, `freeform 每层都要 region：${layer.slot}`);
    assert.match(layer.slot, /^(free|stage)-/, `槽位必须带前缀：${layer.slot}`);
  }
  const title = scene.layers.find((layer) => layer.kind === "text");
  assert.ok(title && title.kind === "text");
  assert.equal(title.text, "会议", "长句应切出 2–4 字短语，而不是退回章节号");
  assert.equal(title.color, "fg");
});

test("expandCinematicScene��ǳɫ����ֻ�� text ʱҲ������������̨��", () => {
  const light = deriveArtDirection({ mood: "parchment-ink" });
  const scene = expandCinematicScene({
    scene: {
      archetype: "freeform",
      layers: [
        {
          id: "t01",
          kind: "text",
          slot: "free-title",
          region: [0.08, 0.2, 0.84, 0.1],
          text: "ǳ��ǳ��",
          size: "hero",
          motion: { preset: "rise" },
        },
      ],
    },
    index: 4,
    total: 10,
    direction: light,
  });
  assert.ok(
    scene.layers.some((layer) => layer.kind !== "text"),
    "ǳɫ��̨����������һ�������ֲ㣬���� spec.validate �� SCENE_TEXT_ONLY",
  );
  assert.ok(scene.layers.some((layer) => layer.slot === "stage-orbit"));
});
