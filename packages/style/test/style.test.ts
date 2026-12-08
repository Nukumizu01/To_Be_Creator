import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import {
  STYLE_PACKS,
  compileStyle,
  contrastRatio,
  getStylePack,
  isStylePackId,
  chooseStylePack,
  selectStylePack,
  validateStylePack,
} from "../src/index.ts";

test("6 个 Style Pack：id 唯一且全部通过校验", () => {
  assert.equal(STYLE_PACKS.length, 6);
  assert.deepEqual(
    STYLE_PACKS.map((pack) => pack.id).sort(),
    [
      "blueprint",
      "minimal-editorial",
      "noir-cinema",
      "parchment",
      "vox-collage",
      "whiteboard-handdrawn",
    ],
  );
  for (const pack of STYLE_PACKS) {
    assert.deepEqual(validateStylePack(pack), [], pack.id);
    assert.ok(pack.references.length > 0, `${pack.id} 缺参考帧`);
    for (const reference of pack.references) {
      assert.ok(
        existsSync(new URL(`../${reference}`, import.meta.url)),
        `${pack.id} 参考帧不存在：${reference}`,
      );
    }
  }
});

test("编译到 Spec：palette 用背景中间色，字幕固定单行", () => {
  const pack = getStylePack("parchment");
  const compiled = compileStyle(pack);
  assert.deepEqual(compiled.theme.palette, ["#E9DCC0", "#1D2B53", "#B3321F"]);
  assert.equal(compiled.theme.font, "Noto Serif SC");
  assert.equal(compiled.theme.caption.maxLines, 1);
  assert.equal(compiled.theme.caption.maxCharsPerLine, 14);
  assert.equal(compiled.theme.caption.style, "plain");
  assert.equal(compiled.theme.motion, "parchment-ink");
  assert.equal(compiled.scene.backdrop, "grid");
  assert.equal(compiled.scene.camera, "none");
});

test("对比度：黑底浅字通过，灰底灰字被拒", () => {
  assert.ok(contrastRatio("#F4EAD6", "#0A1024") > 4.5);
  const bad = {
    ...getStylePack("noir-cinema"),
    id: "parchment" as const,
    palette: ["#777777", "#888888", "#E8B45A"] as [string, string, string],
  };
  const errors = validateStylePack(bad);
  assert.ok(errors.some((error) => error.includes("对比度")), errors.join("\n"));
});

test("选择：显式 > 环境变量 > 回落", () => {
  assert.equal(selectStylePack("whiteboard-handdrawn", {})?.id, "whiteboard-handdrawn");
  assert.equal(selectStylePack(undefined, { AGENT_STYLE_PACK: "parchment" })?.id, "parchment");
  assert.equal(selectStylePack(undefined, {}), undefined);
  assert.equal(selectStylePack("nope", {}), undefined);
});

test("内容推断：历史/教程/技术/观点/品牌各走对应 pack", () => {
  assert.equal(chooseStylePack({ brief: { topic: "古代战争与编年史" } }).id, "parchment");
  assert.equal(chooseStylePack({ brief: { topic: "如何三步学会跑步" } }).id, "whiteboard-handdrawn");
  assert.equal(chooseStylePack({ brief: { topic: "后端架构与接口设计" } }).id, "blueprint");
  assert.equal(chooseStylePack({ brief: { topic: "为什么这个社会现象会刷屏" } }).id, "vox-collage");
  assert.equal(chooseStylePack({ brief: { topic: "新品牌产品发布与访谈" } }).id, "minimal-editorial");
  assert.equal(chooseStylePack({ brief: { topic: "为什么天空是蓝色" } }).id, "noir-cinema");
});

test("未知 id 抛错", () => {
  assert.equal(isStylePackId("nope"), false);
  assert.throws(() => getStylePack("nope" as never), /未知 Style Pack/);
});
