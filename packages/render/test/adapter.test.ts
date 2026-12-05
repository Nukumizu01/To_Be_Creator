import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec, type Scene as SpecScene, type VideoSpec } from "@video/spec";
import {
  specToProps,
  sceneToProps,
  withSize,
  SceneAnchorError,
  SceneBlockNotImplementedError,
} from "../src/adapters/fromSpec";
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

/* ------------------------------------------------------------------ *
 * 0.4 Scene → 物理 props
 * ------------------------------------------------------------------ */

const sceneFixturePath = new URL(
  "../../spec/fixtures/valid/spec-scene-60s.json",
  import.meta.url,
);
const sceneSpec = parseSpec(JSON.parse(readFileSync(sceneFixturePath, "utf8")));
const sceneChapter = sceneSpec.chapters[0]!;
const sceneProps = specToProps(sceneSpec, sceneChapter, { assets });

test("scene 适配：所有 shot 都映射到物理 scene，且不残留 atWord / assetId", () => {
  assert.equal(sceneProps.shots.length, sceneChapter.shots.length);
  assert.equal(findForbiddenKeys(sceneProps).length, 0);
  for (const shot of sceneProps.shots) {
    assert.ok(shot.scene, `${shot.id} 没有映射 scene`);
    assert.ok(!("atWord" in JSON.parse(JSON.stringify(shot.scene.layers[0]!.motion))));
  }
});

test("scene 适配：atWord → atFrame 只发生在适配层，帧号与词起点一致", () => {
  const source = sceneChapter.shots[0]!;
  const target = sceneProps.shots[0]!;
  const layer = source.scene!.layers.find(
    (item) => item.motion.atWord !== undefined,
  )!;
  const physical = target.scene!.layers.find((item) => item.id === layer.id)!;
  const word = sceneChapter.measurement.words[layer.motion.atWord!]!;
  const expected =
    Math.round((word.startSample * sceneSpec.size.fps) / sceneChapter.measurement.asset.sampleRate) -
    source.startFrame;
  assert.equal(physical.motion.atFrame, expected);
});

test("scene 适配：process 未注册直接失败，不退化成 recipe", () => {
  const copy = structuredClone(sceneSpec) as VideoSpec;
  const shot = copy.chapters[0]!.shots[0]!;
  shot.scene = { ...shot.scene!, archetype: "process" } as SpecScene;
  assert.throws(
    () => specToProps(copy, copy.chapters[0]!, { assets }),
    (error: unknown) => error instanceof SceneBlockNotImplementedError,
  );
});

test("scene 适配：atWord 越出本镜直接失败，不 clamp", () => {
  const copy = structuredClone(sceneSpec) as VideoSpec;
  const shot = copy.chapters[0]!.shots[0]!;
  const layer = shot.scene!.layers[0]!;
  layer.motion = { ...layer.motion, atWord: shot.toWord + 1 };
  assert.throws(
    () => specToProps(copy, copy.chapters[0]!, { assets }),
    (error: unknown) => error instanceof SceneAnchorError,
  );
});

test("scene 适配：ImageLayer.src 由 AssetResolver 解析，assetId 不进入 props", () => {
  const shot = sceneChapter.shots[0]!;
  const assetId = `sha256:${"a".repeat(64)}`;
  const scene: SpecScene = {
    archetype: "title-card",
    layers: [
      {
        id: "l01",
        kind: "image",
        slot: "image",
        assetId,
        fit: "cover",
        motion: { preset: "fade", atWord: shot.fromWord },
      },
    ],
  };
  const mapped = sceneToProps(shot, scene, sceneChapter.measurement.words, {
    fps: sceneSpec.size.fps,
    sampleRate: sceneChapter.measurement.asset.sampleRate,
    assets: (id) => {
      assert.equal(id, assetId);
      return { src: "assets/photo.png", file: "D:/assets/photo.png" };
    },
  });
  const image = mapped.layers[0]!;
  assert.equal(image.kind, "image");
  if (image.kind !== "image") throw new Error("not image");
  assert.equal(image.src, "assets/photo.png");
  assert.ok(!("assetId" in image));
});
