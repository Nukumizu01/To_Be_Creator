import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { VideoSpec } from "@video/spec";
import {
  applyM1DemoSubstitution,
  M1_DEMO_ONLY,
  M1_RECIPE_SUBSTITUTED,
  m1RenderRecipe,
} from "@video/render/m1-demo";

const stub = {
  chapters: [
    {
      id: "ch01",
      shots: [
        { id: "sh01", recipe: "talking-card" },
        { id: "sh02", recipe: "keyword" },
        { id: "sh03", recipe: "data-viz" },
        { id: "sh04", recipe: "code-demo" },
      ],
    },
  ],
} as unknown as VideoSpec;

test("m1RenderRecipe：4 个 recipe 逐条映射", () => {
  assert.equal(m1RenderRecipe("talking-card"), "talking-card");
  assert.equal(m1RenderRecipe("keyword"), "keyword");
  assert.equal(m1RenderRecipe("data-viz"), "keyword");
  assert.equal(m1RenderRecipe("code-demo"), "talking-card");
});

test("m1RenderRecipe：未知 recipe 直接抛错，不猜", () => {
  for (const unknown of ["chart", "unknown", "__proto__", "toString"]) {
    assert.throws(() => m1RenderRecipe(unknown), /不知道 recipe/, unknown);
  }
});

test("applyM1DemoSubstitution 与 m1RenderRecipe 共用同一张表", () => {
  const result = applyM1DemoSubstitution(stub);
  assert.equal(result.mode, M1_DEMO_ONLY);
  assert.deepEqual(
    result.substitutions.map((item) => [item.shotId, item.from, item.to]),
    [
      ["sh03", "data-viz", "keyword"],
      ["sh04", "code-demo", "talking-card"],
    ],
  );
  for (const item of result.substitutions) {
    assert.equal(item.marker, M1_RECIPE_SUBSTITUTED);
    assert.equal(item.to, m1RenderRecipe(item.from));
  }
  assert.equal(result.spec.chapters[0]!.shots[2]!.recipe, "keyword");
  assert.equal(result.spec.chapters[0]!.shots[3]!.recipe, "talking-card");
});

test("applyM1DemoSubstitution：未知 recipe 带 chapter/shot 抛错", () => {
  const broken = {
    chapters: [{ id: "ch01", shots: [{ id: "sh09", recipe: "unknown" }] }],
  } as unknown as VideoSpec;
  assert.throws(() => applyM1DemoSubstitution(broken), /ch01\/sh09.*不知道 recipe/);
});

test("m1-demo 子路径是纯模块：只有 type import，无 Remotion/Node/ffmpeg", () => {
  const source = readFileSync(new URL("../src/m1-demo.ts", import.meta.url), "utf8");
  const imports = [...source.matchAll(/^import\s+(?:type\s+)?[^;]+?from\s+["']([^"']+)["']/gm)].map(
    (match) => match[1]!,
  );
  assert.deepEqual(imports, ["@video/spec", "./types.js"], "只允许类型依赖");

  const runtimeImports = [...source.matchAll(/^import\s+(?!type\b)[^;]+?from\s+["'][^"']+["']/gm)];
  assert.equal(runtimeImports.length, 0, "不允许运行时 import");

  assert.ok(!/from\s+["'](?:node:|remotion|@remotion\/|.*ffmpeg)/.test(source));
});
