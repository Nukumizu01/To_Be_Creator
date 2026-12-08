import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { JSON_SCHEMA_ID, SCHEMA_VERSION, buildJsonSchema } from "../src/index.js";
import { PACKAGE_ROOT } from "./helpers.js";

type JsonSchema = Record<string, unknown>;

const schema = buildJsonSchema() as JsonSchema;

test("JSON Schema：draft-2020-12、$id 与版本号正确", () => {
  assert.equal(schema["$schema"], "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema["$id"], JSON_SCHEMA_ID);
  assert.match(JSON_SCHEMA_ID, /v0\.4\.0/);
  assert.equal(schema["x-schema-version"], SCHEMA_VERSION);
  assert.equal(schema["type"], "object");
});

test("JSON Schema：顶层字段全部必填且拒绝多余字段（strictObject）", () => {
  const required = schema["required"] as string[];
  for (const key of ["schemaVersion", "id", "revision", "status", "size", "theme", "audio", "chapters"]) {
    assert.ok(required.includes(key), `required 缺少 ${key}`);
  }
  assert.equal(schema["additionalProperties"], false);
});

test("JSON Schema：五条恒等式写在 x-invariants 扩展里", () => {
  const invariants = schema["x-invariants"] as Array<{ id: number; statement: string; codes: string[] }>;
  assert.equal(invariants.length, 5);
  assert.deepEqual(
    invariants.map((item) => item.id),
    [1, 2, 3, 4, 5],
  );
  for (const invariant of invariants) {
    assert.ok(invariant.statement.length > 0);
    assert.ok(invariant.codes.length > 0);
  }
});

test("JSON Schema：额外校验器清单写在 x-validators 里", () => {
  const validators = schema["x-validators"] as string[];
  for (const code of [
    "SHOT_TOO_SHORT",
    "SHOT_TOO_LONG",
    "CUE_OUT_OF_RANGE",
    "SEGMENT_WORD_TEXT",
    "SHOT_WORD_COVERAGE",
    "DURATION_OUT_OF_RANGE",
  ]) {
    assert.ok(validators.includes(code), `x-validators 缺少 ${code}`);
  }
  assert.ok(validators.every((code) => !code.startsWith("IDENTITY_")));
});

test("JSON Schema：预算与门槛写在 x-limits 扩展里", () => {
  const limits = schema["x-limits"] as Record<string, number>;
  assert.equal(limits["maxChapters"], 10);
  assert.equal(limits["maxShots"], 240);
  assert.equal(limits["minDurationMs"], 15_000);
  assert.equal(limits["maxDurationMs"], 600_000);
  assert.equal(limits["shotMinMs"], 800);
  assert.equal(limits["shotMaxMs"], 8000);
});

test("JSON Schema：Scene 约束写在 x-scene 扩展里（唯一真相源）", () => {
  const scene = schema["x-scene"] as Record<string, unknown>;
  assert.equal(scene["timeAnchor"], "atWord");
  assert.equal(scene["maxLayers"], 12);
  assert.equal(scene["minNonTextLayers"], 1);
  assert.deepEqual(scene["layerKinds"], ["text", "shape", "icon", "chart", "image"]);
  assert.deepEqual(scene["m1Archetypes"], [
    "hero-statement",
    "stat-slam",
    "split-compare",
    "list-reveal",
    "data-chart",
    "title-card",
  ]);
  assert.deepEqual(scene["m2Archetypes"], ["process", "diagram", "image-focus", "quote"]);
  const forbidden = scene["forbiddenFields"] as string[];
  for (const field of ["atFrame", "startFrame", "durationInFrames", "startMs", "endMs", "startSample", "endSample"]) {
    assert.ok(forbidden.includes(field), `x-scene.forbiddenFields 缺少 ${field}`);
  }
});

test("JSON Schema：导出是确定性的（同进程两次构建字节相同）", () => {
  assert.equal(JSON.stringify(buildJsonSchema()), JSON.stringify(buildJsonSchema()));
});

test("JSON Schema：build:schema 产出的 dist/spec.schema.json 可读且版本一致（未构建时跳过）", (t) => {
  const file = resolve(PACKAGE_ROOT, "dist", "spec.schema.json");
  if (!existsSync(file)) {
    t.skip("尚未运行 build:schema");
    return;
  }
  const written = JSON.parse(readFileSync(file, "utf8")) as JsonSchema;
  assert.equal(written["$id"], JSON_SCHEMA_ID);
  assert.equal(written["x-schema-version"], SCHEMA_VERSION);
  assert.equal(written["additionalProperties"], false);
});
