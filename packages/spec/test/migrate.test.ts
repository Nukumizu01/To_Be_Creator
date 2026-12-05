import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LEGACY_SCENE_TTS_VERSION,
  PREVIOUS_SCHEMA_VERSION,
  SCHEMA_VERSION,
  SpecMigrationError,
  migrateSpec,
  needsMigration,
  parseSpec,
} from "../src/index.js";
import { loadValid } from "./helpers.js";

test("migrate：v0.4 spec 原样通过，并能直接 parseSpec", () => {
  const raw = loadValid("spec-1ch-60s.json");
  const migrated = migrateSpec(raw);

  assert.equal(migrated, raw, "当前版本不做深拷贝");
  assert.equal(needsMigration(raw), false);
  assert.equal(parseSpec(migrated).schemaVersion, SCHEMA_VERSION);
});

test("migrate：v0.3.x → v0.4.0 是恒等迁移（只改 schemaVersion）", () => {
  const current = loadValid("spec-scene-60s.json") as Record<string, unknown>;
  const old = { ...current, schemaVersion: PREVIOUS_SCHEMA_VERSION };

  assert.equal(needsMigration(old), true);
  const migrated = migrateSpec(old) as Record<string, unknown>;

  assert.equal(migrated["schemaVersion"], SCHEMA_VERSION);
  assert.deepStrictEqual({ ...migrated, schemaVersion: PREVIOUS_SCHEMA_VERSION }, old);
  assert.notEqual(migrated, old, "迁移必须返回新对象，不能改入参");
  assert.equal(parseSpec(migrated).chapters.length, 1);
});

test("migrate：v0.3.x 不带 scene 的旧 Spec 迁移后仍合法", () => {
  const current = loadValid("spec-1ch-60s.json") as Record<string, unknown>;
  const old = { ...current, schemaVersion: "0.3.2" };
  const spec = parseSpec(migrateSpec(old));

  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) assert.equal(shot.scene, undefined);
  }
});

test("migrate：v0.2 → v0.4 是显式占位，抛可识别的错误而不是猜数据", () => {
  const oldSpec = { schemaVersion: LEGACY_SCENE_TTS_VERSION, id: "sp_old001", scenes: [] };

  assert.equal(needsMigration(oldSpec), true);
  assert.throws(
    () => migrateSpec(oldSpec),
    (error: unknown) => {
      assert.ok(error instanceof SpecMigrationError);
      assert.equal(error.code, "MIGRATION_NOT_IMPLEMENTED");
      assert.equal(error.fromVersion, LEGACY_SCENE_TTS_VERSION);
      assert.equal(error.toVersion, SCHEMA_VERSION);
      assert.match(error.message, /scene\.tts/);
      return true;
    },
  );
});

test("migrate：未知版本有独立错误码", () => {
  assert.throws(
    () => migrateSpec({ schemaVersion: "0.1.0" }),
    (error: unknown) => error instanceof SpecMigrationError && error.code === "MIGRATION_UNKNOWN_VERSION",
  );
});

test("migrate：坏输入（缺版本 / 不是对象）有独立错误码", () => {
  for (const input of [{}, null, 42, [], { schemaVersion: 3 }]) {
    assert.throws(
      () => migrateSpec(input),
      (error: unknown) => error instanceof SpecMigrationError && error.code === "MIGRATION_BAD_INPUT",
    );
  }
});
