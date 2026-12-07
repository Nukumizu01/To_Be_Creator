import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { specToProps } from "../src/adapters/fromSpec";
import type { AssetResolver } from "../src/assets";
import { assertPhysicalProps, findForbiddenKeys, PropsError, validateProps } from "../src/props";
import type { Props } from "../src/types";
import { applyM1DemoSubstitution } from "../scripts/m1-fixture";

const fixture = new URL("../../spec/fixtures/valid/spec-1ch-60s.json", import.meta.url);
const spec = applyM1DemoSubstitution(parseSpec(JSON.parse(readFileSync(fixture, "utf8")))).spec;
const assets: AssetResolver = (assetId) => ({ src: `assets/${assetId.slice(7, 15)}.wav` });
const base: Props = specToProps(spec, spec.chapters[0]!, {
  maxFrames: 450,
  assets,
});

test("fixture → props 只含物理层，且帧闭合", () => {
  const props = assertPhysicalProps(base);
  assert.equal(props.durationInFrames, 450);
  const sum = props.shots.reduce((total, shot) => total + shot.durationInFrames, 0);
  assert.equal(sum, 450);
  assert.equal(findForbiddenKeys(props).length, 0);
  for (const shot of props.shots) {
    assert.ok(shot.words.every((word) => word.f + word.n <= shot.durationInFrames));
    assert.ok(shot.cues.every((cue) => cue.atFrame < shot.durationInFrames));
  }
});

test("毫秒字段被拒绝", () => {
  const withMs = structuredClone(base) as Props & { shots: Array<{ startMs?: number }> };
  Object.assign(withMs.shots[0]!, { startMs: 0 });
  assert.throws(() => assertPhysicalProps(withMs), (error: unknown) => {
    assert.ok(error instanceof PropsError);
    assert.match(error.message, /非物理字段/);
    assert.match(error.message, /startMs/);
    return true;
  });
});

test("锚点字段被拒绝", () => {
  const withAnchor = structuredClone(base) as Props & { shots: Array<{ fromWord?: number }> };
  Object.assign(withAnchor.shots[0]!, { fromWord: 0 });
  assert.throws(() => assertPhysicalProps(withAnchor), /fromWord/);
});

test("语义字段被拒绝", () => {
  const withScript = { ...structuredClone(base), script: { text: "不应该出现" } };
  assert.throws(() => assertPhysicalProps(withScript), /script/);
});

test("镜头空档被拒绝", () => {
  const broken = structuredClone(base);
  broken.shots[1]!.from += 1;
  assert.throws(() => validateProps(broken), /空档或重叠/);
});

test("Σ 帧不闭合被拒绝", () => {
  const broken = structuredClone(base);
  broken.durationInFrames += 1;
  assert.throws(() => validateProps(broken), /帧级不闭合/);
});

test("字越过镜头结尾被拒绝", () => {
  const broken = structuredClone(base);
  const shot = broken.shots[0]!;
  const word = shot.words[shot.words.length - 1]!;
  word.n = shot.durationInFrames;
  assert.throws(() => validateProps(broken), /越过镜头结尾|重叠/);
});

test("freeform scene 不再被 M1 block 白名单拦下", () => {
  const props = structuredClone(base);
  const shot = props.shots[0]!;
  shot.scene = {
    archetype: "freeform",
    layers: [
      {
        id: "l01",
        slot: "free-l01",
        kind: "text",
        text: "自由标题",
        size: "title",
        region: [0.08, 0.16, 0.84, 0.18],
        motion: { preset: "fade", atFrame: 0 },
      },
      {
        id: "l02",
        slot: "free-l02",
        kind: "shape",
        shape: "rect",
        fill: "accent",
        region: [0.58, 0.42, 0.3, 0.3],
        motion: { preset: "fade", atFrame: 0 },
      },
    ],
  };
  assert.doesNotThrow(() => assertPhysicalProps(props));
});

test("未知字段被 strictObject 拒绝", () => {
  const extra = structuredClone(base) as Props & { renderHints?: string };
  extra.renderHints = "别塞语义";
  assert.throws(() => validateProps(extra), /Unrecognized key|unrecognized/i);
});
