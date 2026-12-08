import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PATCHABLE_PATHS,
  SpecPatchError,
  SpecValidationError,
  applyPatch,
  describePatchPath,
  isPatchable,
  migrateSpec,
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
  assert.equal(isPatchable("chapters[0].shots[0].block"), true);
});

test("patch：白名单包含 scene 与四个生成元数据字段（M1 只允许整镜替换）", () => {
  for (const path of [
    "chapters[*].shots[*].scene",
    "chapters[*].shots[*].intent",
    "chapters[*].shots[*].beatType",
    "chapters[*].shots[*].visualClaim",
    "chapters[*].shots[*].textRole",
  ]) {
    assert.ok(PATCHABLE_PATHS.includes(path as (typeof PATCHABLE_PATHS)[number]), `白名单缺少 ${path}`);
    assert.equal(isPatchable(path), true, path);
  }

  /* M1 不做逐个 layer 路径；scene 只能整镜替换。 */
  for (const path of [
    "chapters[*].shots[*].scene.layers",
    "chapters[*].shots[*].scene.layers[*].id",
    "chapters[*].shots[*].scene.layers[*].motion.atWord",
    "chapters[*].shots[*].scene.archetype",
  ]) {
    assert.equal(isPatchable(path), false, `不该允许逐 layer：${path}`);
  }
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

test("patch：scene 整对象可替换，帧号仍由代码重算，原 spec 不被污染", () => {
  const spec = parseSpec(loadValid("spec-scene-60s.json"));
  const shot = spec.chapters[0]!.shots[0]!;
  const originalScene = structuredClone(shot.scene!);
  const originalFrames = [shot.startFrame, shot.durationInFrames] as const;

  const nextScene = structuredClone(shot.scene!);
  nextScene.label = "改过的角标";

  const patched = applyPatch(spec, [
    { op: "replace", path: "chapters[0].shots[0].scene", value: nextScene },
  ]);

  assert.equal(patched.chapters[0]!.shots[0]!.scene!.label, "改过的角标");
  assert.deepEqual(
    [patched.chapters[0]!.shots[0]!.startFrame, patched.chapters[0]!.shots[0]!.durationInFrames],
    [...originalFrames],
  );
  assert.equal(validateSpec(patched).length, 0);
  assert.deepStrictEqual(spec.chapters[0]!.shots[0]!.scene, originalScene, "applyPatch 不能修改入参");
});

test("patch：四个生成元数据字段可分别 patch", () => {
  const spec = parseSpec(loadValid("spec-scene-60s.json"));

  const patched = applyPatch(spec, [
    { op: "replace", path: "chapters[0].shots[0].intent", value: "改过的意图" },
    { op: "replace", path: "chapters[0].shots[0].beatType", value: "contrast" },
    { op: "replace", path: "chapters[0].shots[0].visualClaim", value: "观众知道：对比成立" },
    { op: "replace", path: "chapters[0].shots[0].textRole", value: "出处" },
  ]);

  const shot = patched.chapters[0]!.shots[0]!;
  assert.equal(shot.intent, "改过的意图");
  assert.equal(shot.beatType, "contrast");
  assert.equal(shot.visualClaim, "观众知道：对比成立");
  assert.equal(shot.textRole, "出处");
  assert.equal(validateSpec(patched).length, 0);
});

test("patch：scene 内 atFrame / startFrame / durationInFrames 即使整对象替换也被拒", () => {
  const spec = parseSpec(loadValid("spec-scene-60s.json"));

  for (const field of ["atFrame", "startFrame", "durationInFrames"] as const) {
    const badScene = structuredClone(spec.chapters[0]!.shots[0]!.scene!) as unknown as {
      layers: Array<{ motion: Record<string, unknown> }>;
      [key: string]: unknown;
    };
    if (field === "atFrame") badScene.layers[0]!.motion[field] = 0;
    else badScene[field] = 0;

    assert.throws(
      () => applyPatch(spec, [{ op: "replace", path: "chapters[0].shots[0].scene", value: badScene }]),
      (error: unknown) =>
        error instanceof SpecValidationError &&
        error.issues.some((issue) => issue.code === "SCHEMA_UNRECOGNIZED_KEYS"),
      `${field} 必须被 parseSpec strict 拒绝`,
    );
  }
});

test("patch：时间字段 / scene 内部路径 / 未知路径一律不在白名单", () => {
  const spec = parseSpec(loadValid("spec-scene-60s.json"));
  const forbidden = [
    "chapters[0].shots[0].startFrame",
    "chapters[0].shots[0].durationInFrames",
    "chapters[0].shots[0].startMs",
    "chapters[0].shots[0].endMs",
    "chapters[0].shots[0].startSample",
    "chapters[0].shots[0].endSample",
    "chapters[0].shots[0].atFrame",
    "chapters[0].shots[0].scene.layers[0].motion.atFrame",
    "chapters[0].shots[0].scene.unknownField",
    "chapters[0].shots[0].unknownField",
  ];

  for (const path of forbidden) {
    assert.equal(isPatchable(path), false, `不该允许：${path}`);
    expectPatchError(spec, [{ op: "replace", path, value: 1 }], "PATCH_PATH_NOT_ALLOWED");
  }
});

test("patch：0.3 → 0.4 migrate 后仍可 patch scene 与元数据", () => {
  const current = loadValid("spec-1ch-60s.json") as Record<string, unknown>;
  const migrated = parseSpec(migrateSpec({ ...current, schemaVersion: "0.3.0" }));
  const scene = parseSpec(loadValid("spec-scene-60s.json")).chapters[0]!.shots[0]!.scene!;

  const patched = applyPatch(migrated, [
    { op: "replace", path: "chapters[0].shots[0].scene", value: structuredClone(scene) },
    { op: "replace", path: "chapters[0].shots[0].intent", value: "迁移后补 scene" },
  ]);

  assert.equal(patched.schemaVersion, "0.4.0");
  assert.ok(patched.chapters[0]!.shots[0]!.scene);
  assert.equal(patched.chapters[0]!.shots[0]!.intent, "迁移后补 scene");
  assert.equal(validateSpec(patched).length, 0);
});

test("patch revision：成功一次 +1，expectRevision 匹配才写入", () => {
  const spec = baseSpec();
  const before = spec.revision;
  const patched = applyPatch(
    spec,
    [{ op: "replace", path: "title", value: "新标题" }],
    { expectRevision: before },
  );
  assert.equal(patched.revision, before + 1);
  assert.equal(patched.title, "新标题");
  assert.equal(spec.revision, before, "原 spec 不被修改");
});

test("patch revision 冲突：不匹配直接拒绝", () => {
  const spec = baseSpec();
  assert.throws(
    () =>
      applyPatch(
        spec,
        [{ op: "replace", path: "title", value: "x" }],
        { expectRevision: spec.revision + 1 },
      ),
    (error: unknown) =>
      error instanceof SpecPatchError && error.code === "PATCH_REVISION_CONFLICT",
  );
});
