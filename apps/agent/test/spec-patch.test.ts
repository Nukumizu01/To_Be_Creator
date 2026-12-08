import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { applySpecPatch, SpecPatchHttpError } from "../src/server/specPatch.js";

function fixtureSpec() {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

test("PATCH spec：expectRevision 匹配时写入并 +1", () => {
  const spec = fixtureSpec();
  const before = spec.revision;
  const patched = applySpecPatch(spec, {
    expectRevision: before,
    patch: [{ op: "replace", path: "title", value: "改过的标题" }],
  });
  assert.equal(patched.revision, before + 1);
  assert.equal(patched.spec.title, "改过的标题");
  assert.equal(spec.revision, before, "原 spec 不被修改");
});

test("PATCH spec：revision 冲突返回 409", () => {
  const spec = fixtureSpec();
  assert.throws(
    () =>
      applySpecPatch(spec, {
        expectRevision: spec.revision + 1,
        patch: [{ op: "replace", path: "title", value: "x" }],
      }),
    (error: unknown) =>
      error instanceof SpecPatchHttpError &&
      error.status === 409 &&
      error.code === "PATCH_REVISION_CONFLICT",
  );
});

test("PATCH spec：没有 Spec / patch 非法时拒绝", () => {
  assert.throws(
    () => applySpecPatch(null, { patch: [] }),
    (error: unknown) =>
      error instanceof SpecPatchHttpError && error.status === 409 && error.code === "SPEC_NOT_READY",
  );
  const spec = fixtureSpec();
  assert.throws(
    () => applySpecPatch(spec, { patch: "nope" }),
    (error: unknown) =>
      error instanceof SpecPatchHttpError && error.status === 400 && error.code === "PATCH_REQUIRED",
  );
  assert.throws(
    () => applySpecPatch(spec, { patch: [], expectRevision: 0 }),
    (error: unknown) =>
      error instanceof SpecPatchHttpError &&
      error.status === 400 &&
      error.code === "EXPECT_REVISION_INVALID",
  );
});
