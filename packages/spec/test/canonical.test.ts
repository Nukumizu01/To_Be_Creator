import assert from "node:assert/strict";
import { test } from "node:test";

import { canonicalJson, contentHash } from "../src/index.js";
import { loadValid, reverseKeyOrder } from "./helpers.js";

test("canonicalJson：同一 spec 键序不同 → 字节完全相同", () => {
  const raw = loadValid("spec-3ch-3min.json") as Record<string, unknown>;
  const reversed = reverseKeyOrder(raw);

  assert.notEqual(JSON.stringify(raw), JSON.stringify(reversed), "前提：两个对象的键序确实不同");
  assert.equal(canonicalJson(raw), canonicalJson(reversed));
});

test("contentHash：同一 spec 键序不同 → 同一个 hash", () => {
  const raw = loadValid("spec-3ch-3min.json");
  const reversed = reverseKeyOrder(loadValid("spec-3ch-3min.json"));

  const left = contentHash(raw);
  const right = contentHash(reversed);

  assert.equal(left, right);
  assert.match(left, /^sha256:[a-f0-9]{64}$/);
});

test("contentHash：任一字段变化 → hash 必变（含深层数组元素）", () => {
  const raw = loadValid("spec-1ch-60s.json") as {
    chapters: Array<{ shots: Array<{ title?: string }> }>;
  };
  const baseline = contentHash(raw);

  const mutated = structuredClone(raw);
  mutated.chapters[0]!.shots[0]!.title = "换一个标题";
  assert.notEqual(contentHash(mutated), baseline);

  const reordered = structuredClone(raw);
  reordered.chapters[0]!.shots.reverse();
  assert.notEqual(contentHash(reordered), baseline, "数组顺序是内容的一部分，不能排序");
});

test("canonicalJson：-0 归一为 0，数组里的 undefined 变 null，对象里的 undefined 被跳过", () => {
  assert.equal(canonicalJson({ a: -0 }), '{"a":0}');
  assert.equal(canonicalJson([1, undefined, 2]), "[1,null,2]");
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test("canonicalJson：拒绝非有限数字与非法类型", () => {
  assert.throws(() => canonicalJson({ a: Number.NaN }), /有限值/);
  assert.throws(() => canonicalJson({ a: Number.POSITIVE_INFINITY }), /有限值/);
  assert.throws(() => canonicalJson({ a: 1n }), /不支持 bigint/);
  assert.throws(() => canonicalJson({ a: new Date(0) }), /纯对象/);
  assert.throws(() => canonicalJson(undefined), /顶层值/);
});

test("canonicalJson：循环引用直接报错，不静默截断", () => {
  const cyclic: Record<string, unknown> = {};
  cyclic["self"] = cyclic;
  assert.throws(() => canonicalJson(cyclic), /循环引用/);
});

test("canonicalJson：中文与转义保持稳定（不依赖 locale）", () => {
  const value = { text: "为什么天空是蓝的？\n不要用 float 秒" };
  assert.equal(canonicalJson(value), JSON.stringify({ text: "为什么天空是蓝的？\n不要用 float 秒" }));
  assert.equal(canonicalJson(value), canonicalJson(structuredClone(value)));
});
