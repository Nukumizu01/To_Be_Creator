import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { specToProps, withSize } from "../src/adapters/fromSpec";
import type { AssetResolver } from "../src/assets";
import { canonicalJson, contentHash } from "../src/canonical";
import { findForbiddenKeys } from "../src/props";
import { applyM1DemoSubstitution } from "../scripts/m1-fixture";

const fixture = new URL("../../spec/fixtures/valid/spec-1ch-60s.json", import.meta.url);
const canonical = parseSpec(JSON.parse(readFileSync(fixture, "utf8")));
const spec = applyM1DemoSubstitution(canonical).spec;
const chapter = spec.chapters[0]!;
const assets: AssetResolver = (assetId) => ({ src: `assets/${assetId.slice(7, 15)}.wav` });

const props = specToProps(spec, chapter, {
  maxFrames: 450,
  assets,
});

test("fixture 适配：15s 切片帧号连续，且没有非物理字段", () => {
  assert.equal(props.durationInFrames, 450);
  assert.equal(findForbiddenKeys(props).length, 0);
  let cursor = 0;
  for (const shot of props.shots) {
    assert.equal(shot.from, cursor);
    cursor += shot.durationInFrames;
    assert.ok(["talking-card", "keyword"].includes(shot.recipe));
  }
  assert.equal(cursor, 450);
});

test("fixture 适配：字级时间由采样点派生，且落在镜头内", () => {
  const shot = props.shots[0]!;
  const first = shot.words[0]!;
  assert.equal(first.f, 0);
  for (const item of shot.words) {
    assert.ok(item.f >= 0);
    assert.ok(item.f + item.n <= shot.durationInFrames);
    assert.ok(item.n >= 1);
  }
  const sampleRate = chapter.measurement.asset.sampleRate;
  const word = chapter.measurement.words[shot.from === 0 ? 0 : 0]!;
  const expected = Math.round((word.startSample * spec.size.fps) / sampleRate) - shot.from;
  assert.equal(first.f, expected);
});

test("同一时间轴换 16:9：只改像素，不改帧", () => {
  const wide = withSize(props, { width: 1920, height: 1080 });
  assert.equal(wide.durationInFrames, props.durationInFrames);
  assert.deepEqual(
    wide.shots.map((shot) => [shot.id, shot.from, shot.durationInFrames]),
    props.shots.map((shot) => [shot.id, shot.from, shot.durationInFrames]),
  );
  assert.deepEqual(wide.shots.map((shot) => shot.words), props.shots.map((shot) => shot.words));
});

test("canonicalJson 与键序无关", () => {
  const a = { b: 2, a: 1, nested: { y: true, x: [3, 2, 1] } };
  const b = { nested: { x: [3, 2, 1], y: true }, a: 1, b: 2 };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(contentHash(a), contentHash(b));
  assert.notEqual(contentHash(a), contentHash({ ...a, a: 2 }));
});

test("propsHash 只由物理字段决定", () => {
  const copy = structuredClone(props);
  assert.equal(contentHash(copy), contentHash(props));
  copy.durationInFrames += 1;
  assert.notEqual(contentHash(copy), contentHash(props));
});
