import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PATCHABLE_PATHS,
  SpecPatchError,
  SpecValidationError,
  applyPatch,
  describePatchPath,
  isPatchable,
  parseSpec,
  sampleToFrame,
  validateSpec,
  type SpecPatch,
  type VideoSpec,
} from "../src/index.js";
import { loadValid } from "./helpers.js";

function baseSpec(): VideoSpec {
  return parseSpec(loadValid("spec-3ch-3min.json"));
}

function expectPatchError(spec: VideoSpec, patch: SpecPatch, code: string): void {
  assert.throws(
    () => applyPatch(spec, patch),
    (error: unknown) => error instanceof SpecPatchError && error.code === code,
  );
}

test("patch：白名单字段可以改，且原 spec 不被污染", () => {
  const spec = baseSpec();
  const originalTitle = spec.title;
  const originalGain = spec.audio.bgm!.gainDb;

  const patched = applyPatch(spec, [
    { op: "replace", path: "title", value: "新的片名" },
    { op: "replace", path: "theme.palette", value: ["#101010", "#FAFAFA"] },
    { op: "replace", path: "chapters[0].shots[0].title", value: "改过的首镜" },
    { op: "replace", path: "audio.bgm.gainDb", value: -20 },
  ]);

  assert.equal(patched.title, "新的片名");
  assert.deepEqual(patched.theme.palette, ["#101010", "#FAFAFA"]);
  assert.equal(patched.chapters[0]!.shots[0]!.title, "改过的首镜");
  assert.equal(patched.audio.bgm!.gainDb, -20);

  assert.equal(spec.title, originalTitle, "applyPatch 不能修改入参");
  assert.equal(spec.audio.bgm!.gainDb, originalGain);

  assert.equal(validateSpec(patched).length, 0);
});

test("patch：支持按 id 定位（chapters[ch02].shots[sh03].title）", () => {
  const spec = baseSpec();
  const target = spec.chapters[1]!;
  const shotId = target.shots[2]!.id;

  const patched = applyPatch(spec, [
    { op: "replace", path: `chapters[${target.id}].shots[${shotId}].title`, value: "按 id 改的" },
  ]);

  assert.equal(patched.chapters[1]!.shots[2]!.title, "按 id 改的");
});

test("patch：remove 可以删掉可选字段", () => {
  const spec = baseSpec();
  const shot = spec.chapters[0]!.shots[1]!;
  assert.ok(shot.cues && shot.cues.length > 0, "前提：第 2 镜带 cue");

  const patched = applyPatch(spec, [{ op: "remove", path: "chapters[0].shots[1].cues" }]);
  assert.equal(patched.chapters[0]!.shots[1]!.cues, undefined);
  assert.equal(validateSpec(patched).length, 0);
});

test("patch：改锚点后帧号自动重算（投影层永远由代码写）", () => {
  const spec = baseSpec();
  const chapter = spec.chapters[0]!;
  const oldStart = chapter.shots[1]!.startFrame;
  const newFromWord = chapter.shots[1]!.fromWord + 2;

  const patched = applyPatch(spec, [
    { op: "replace", path: "chapters[0].shots[0].toWord", value: newFromWord - 1 },
    { op: "replace", path: "chapters[0].shots[1].fromWord", value: newFromWord },
  ]);

  const newShot = patched.chapters[0]!.shots[1]!;
  const expectedFrame = sampleToFrame(
    patched.chapters[0]!.measurement.words[newFromWord]!.startSample,
    patched.chapters[0]!.measurement.asset.sampleRate,
    patched.size.fps,
  );

  assert.equal(newShot.startFrame, expectedFrame);
  assert.notEqual(newShot.startFrame, oldStart);
  assert.equal(validateSpec(patched).length, 0);
});

test("patch：结果不合法时整个 patch 被拒，且原 spec 不变", () => {
  const spec = baseSpec();
  const snapshot = structuredClone(spec);
  const chapter = spec.chapters[0]!;
  const newFromWord = chapter.shots[1]!.fromWord + 2;

  assert.throws(
    () =>
      applyPatch(spec, [
        /* 只改 fromWord，不改上一镜 toWord → 漏字，章节覆盖不完整 */
        { op: "replace", path: "chapters[0].shots[1].fromWord", value: newFromWord },
      ]),
    (error: unknown) => error instanceof SpecValidationError,
  );

  assert.deepStrictEqual(spec, snapshot);
});

test("patch：白名单外路径一律拒绝（派生量 / 不可变标识）", () => {
  const spec = baseSpec();
  const forbidden = [
    "revision",
    "schemaVersion",
    "size",
    "chapters[0].id",
    "chapters[0].script.segments[0].text",
    "chapters[0].script.text",
    "chapters[0].voice.profileId",
    "chapters[0].measurement.asset.durationSamples",
    "chapters[0].measurement.words[0].startSample",
    "chapters[0].measurement.words[0].t",
    "chapters[0].shots[0].startFrame",
    "chapters[0].shots[0].durationInFrames",
    "chapters[0].shots[0].id",
    "chapters[0].shots[0].fromWordx",
  ];

  for (const path of forbidden) {
    assert.equal(isPatchable(path), false, `不该允许：${path}`);
    expectPatchError(spec, [{ op: "replace", path, value: 1 }], "PATCH_PATH_NOT_ALLOWED");
  }
});

test("patch：白名单内路径 isPatchable 为 true", () => {
  for (const path of PATCHABLE_PATHS) {
    assert.equal(isPatchable(path), true, path);
  }
  assert.equal(isPatchable("chapters[2].shots[7].recipe"), true);
  assert.equal(isPatchable("chapters[ch03].shots[sh07].bullets"), true);
  assert.equal(isPatchable("$.theme.caption.maxLines"), true);
});

test("patch：路径不存在 → PATCH_TARGET_NOT_FOUND", () => {
  const spec = baseSpec();
  expectPatchError(spec, [{ op: "replace", path: "chapters[0].shots[99].title", value: "x" }], "PATCH_TARGET_NOT_FOUND");
  expectPatchError(spec, [{ op: "remove", path: "chapters[0].shots[1].kicker" }], "PATCH_TARGET_NOT_FOUND");
});

test("patch：非法路径 / 非法 op 有各自的错误码", () => {
  const spec = baseSpec();
  expectPatchError(spec, [{ op: "replace", path: "chapters[0]..title", value: "x" }], "PATCH_PATH_INVALID");
  expectPatchError(spec, [{ op: "replace", path: "", value: "x" }], "PATCH_PATH_INVALID");
  expectPatchError(
    spec,
    [{ op: "add", path: "title", value: "x" }] as unknown as SpecPatch,
    "PATCH_OP_UNSUPPORTED",
  );
  assert.throws(
    () => applyPatch(spec, "nope" as unknown as SpecPatch),
    (error: unknown) => error instanceof SpecPatchError && error.code === "PATCH_NOT_AN_ARRAY",
  );
});

test("patch：describePatchPath 把 id 与通配保留成可读片段", () => {
  assert.deepEqual(describePatchPath("chapters[ch02].shots[*].title"), [
    "chapters",
    "ch02",
    "shots",
    "*",
    "title",
  ]);
  assert.deepEqual(describePatchPath("$.theme.caption.maxLines"), [
    "theme",
    "caption",
    "maxLines",
  ]);
});
