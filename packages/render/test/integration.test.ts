import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { RecipeNotImplementedError, specToProps } from "../src/adapters/fromSpec";
import { AssetResolverError, type AssetResolver } from "../src/assets";
import {
  assertBundlePublicDir,
  ensureBundle,
  packageRoot,
  publicKey,
  resolvePublicDir,
  sourceKey,
} from "../src/pipeline/bundle";
import { applyM1DemoSubstitution, M1_DEMO_ONLY, M1_RECIPE_SUBSTITUTED } from "../scripts/m1-fixture";

const fixture = new URL("../../spec/fixtures/valid/spec-1ch-60s.json", import.meta.url);
const spec = parseSpec(JSON.parse(readFileSync(fixture, "utf8")));
const chapter = spec.chapters[0]!;
const m1 = applyM1DemoSubstitution(spec);
const m1Chapter = m1.spec.chapters[0]!;
const assets: AssetResolver = (assetId) => ({ src: `assets/${assetId.slice(7, 15)}` });

test("没有 AssetResolver 时明确报错，不静默回退", () => {
  assert.throws(
    () => specToProps(spec, chapter, { maxFrames: 450 }),
    (error: unknown) => {
      assert.ok(error instanceof AssetResolverError);
      assert.equal(error.code, "ASSET_RESOLVER_MISSING");
      assert.match(error.message, /AssetResolver/);
      return true;
    },
  );
});

test("resolver 返回空 src 时明确报错，并带 assetId", () => {
  const empty = (() => ({ src: "   " })) as unknown as AssetResolver;
  assert.throws(
    () => specToProps(spec, chapter, { maxFrames: 450, assets: empty }),
    (error: unknown) => {
      assert.ok(error instanceof AssetResolverError);
      assert.equal(error.code, "ASSET_NOT_RESOLVED");
      assert.equal(error.assetId, chapter.measurement.asset.id);
      return true;
    },
  );
});

test("resolver 抛错时保留 assetId 与用途", () => {
  const broken: AssetResolver = () => {
    throw new Error("storage offline");
  };
  assert.throws(
    () => specToProps(spec, chapter, { maxFrames: 450, assets: broken }),
    (error: unknown) => {
      assert.ok(error instanceof AssetResolverError);
      assert.equal(error.code, "ASSET_NOT_RESOLVED");
      assert.equal(error.assetId, chapter.measurement.asset.id);
      assert.match(error.message, /人声/);
      assert.match(error.message, /storage offline/);
      return true;
    },
  );
});

for (const recipe of ["data-viz", "code-demo"] as const) {
  test(`${recipe} 未实现：RECIPE_NOT_IMPLEMENTED 带 shotId`, () => {
    const copy = structuredClone(spec);
    const shot = copy.chapters[0]!.shots[0]!;
    shot.recipe = recipe;
    assert.throws(
      () => specToProps(copy, copy.chapters[0]!, { maxFrames: 450, assets }),
      (error: unknown) => {
        assert.ok(error instanceof RecipeNotImplementedError);
        assert.equal(error.code, "RECIPE_NOT_IMPLEMENTED");
        assert.equal(error.shotId, shot.id);
        assert.equal(error.recipe, recipe);
        assert.match(error.message, new RegExp(shot.id));
        return true;
      },
    );
  });
}

test("M1 两套 recipe 正常映射", () => {
  const props = specToProps(m1.spec, m1Chapter, { maxFrames: 450, assets });
  assert.ok(props.shots.length > 0);
  for (const shot of props.shots) {
    assert.ok(["talking-card", "keyword"].includes(shot.recipe));
  }
});

test("M1_DEMO_ONLY：每次替换都有 marker 与 shotId，不静默", () => {
  assert.equal(m1.mode, M1_DEMO_ONLY);
  assert.ok(m1.substitutions.length > 0);
  for (const item of m1.substitutions) {
    assert.equal(item.marker, M1_RECIPE_SUBSTITUTED);
    assert.equal(item.mode, M1_DEMO_ONLY);
    assert.match(item.shotId, /^sh\d{2,3}$/);
    assert.ok(["data-viz", "code-demo"].includes(item.from));
    assert.ok(["keyword", "talking-card"].includes(item.to));
  }
  assert.ok(m1.substitutions.some((item) => item.shotId === "sh03"));
});

test("publicKey 由内容决定：改名/改字节都会换键", () => {
  const root = mkdtempSync(path.join(tmpdir(), "render-public-"));
  try {
    mkdirSync(path.join(root, "assets"));
    writeFileSync(path.join(root, "assets", "a.bin"), Buffer.from([1, 2, 3]));
    const first = publicKey(root);
    assert.equal(publicKey(root), first);

    writeFileSync(path.join(root, "assets", "a.bin"), Buffer.from([1, 2, 4]));
    const changed = publicKey(root);
    assert.notEqual(changed, first);

    writeFileSync(path.join(root, "assets", "b.bin"), Buffer.from([9]));
    assert.notEqual(publicKey(root), changed);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundle key 纳入 publicDir：同源码、不同素材 → 不同键", () => {
  const root = packageRoot();
  const dirA = mkdtempSync(path.join(tmpdir(), "render-a-"));
  const dirB = mkdtempSync(path.join(tmpdir(), "render-b-"));
  try {
    writeFileSync(path.join(dirA, "voice.wav"), Buffer.from([1, 2, 3]));
    writeFileSync(path.join(dirB, "voice.wav"), Buffer.from([1, 2, 3]));
    assert.equal(sourceKey(root, dirA), sourceKey(root, dirB), "内容相同 → 同键");

    writeFileSync(path.join(dirB, "voice.wav"), Buffer.from([4, 5, 6]));
    assert.notEqual(sourceKey(root, dirA), sourceKey(root, dirB));
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test("assertBundlePublicDir：目录不一致或素材已变都拒绝", () => {
  const publicDir = mkdtempSync(path.join(tmpdir(), "render-meta-public-"));
  const otherDir = mkdtempSync(path.join(tmpdir(), "render-meta-other-"));
  const bundleDir = mkdtempSync(path.join(tmpdir(), "render-meta-bundle-"));
  try {
    writeFileSync(path.join(publicDir, "logo.svg"), "<svg/>");
    writeFileSync(path.join(otherDir, "logo.svg"), "<svg/>");
    const meta = {
      version: 2,
      key: "bundle-key",
      publicKey: publicKey(publicDir),
      publicDir,
    };
    writeFileSync(path.join(bundleDir, "render-bundle.json"), JSON.stringify(meta));

    assert.doesNotThrow(() => assertBundlePublicDir(bundleDir, publicDir));
    assert.throws(
      () => assertBundlePublicDir(bundleDir, otherDir),
      /publicDir 与本次渲染不一致/,
    );

    writeFileSync(path.join(publicDir, "logo.svg"), "<svg>changed</svg>");
    assert.throws(() => assertBundlePublicDir(bundleDir, publicDir), /内容已变化/);
  } finally {
    rmSync(publicDir, { recursive: true, force: true });
    rmSync(otherDir, { recursive: true, force: true });
    rmSync(bundleDir, { recursive: true, force: true });
  }
});

test("显式 publicDir 不存在：仍然抛错，不自动创建", () => {
  const missing = path.join(tmpdir(), `render-missing-${Date.now()}-${Math.random()}`);
  assert.throws(() => resolvePublicDir(missing, packageRoot()), /publicDir 不存在或不是目录/);
});

test("默认 public 不存在时：resolvePublicDir 自动创建空目录", () => {
  const root = mkdtempSync(path.join(tmpdir(), "render-default-public-"));
  try {
    assert.equal(existsSync(path.join(root, "public")), false);
    const resolved = resolvePublicDir(undefined, root);
    assert.equal(resolved, path.join(root, "public"));
    assert.ok(existsSync(resolved));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fresh checkout：ensureBundle 自动创建默认 public 并成功 bundle", async () => {
  const root = packageRoot();
  mkdirSync(path.join(root, "out"), { recursive: true });
  const freshRoot = mkdtempSync(path.join(root, "out", "fresh-render-"));
  const cacheDir = mkdtempSync(path.join(tmpdir(), "render-fresh-cache-"));
  try {
    cpSync(path.join(root, "src"), path.join(freshRoot, "src"), { recursive: true });
    cpSync(path.join(root, "remotion.config.ts"), path.join(freshRoot, "remotion.config.ts"));
    cpSync(path.join(root, "package.json"), path.join(freshRoot, "package.json"));
    assert.equal(existsSync(path.join(freshRoot, "public")), false);

    const result = await ensureBundle({ root: freshRoot, cacheDir, log: () => undefined });

    assert.equal(result.publicDir, path.join(freshRoot, "public"));
    assert.ok(existsSync(result.publicDir));
    assert.ok(existsSync(path.join(result.outDir, "index.html")));
    assert.equal(existsSync(path.join(result.publicDir, "assets")), false);
  } finally {
    rmSync(freshRoot, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("临时目录作为 publicDir 能 bundle，且不读 packages/render/public/assets", async () => {
  const publicDir = mkdtempSync(path.join(tmpdir(), "render-temp-public-"));
  const cacheDir = mkdtempSync(path.join(tmpdir(), "render-temp-cache-"));
  try {
    writeFileSync(path.join(publicDir, "probe.txt"), "probe");
    const result = await ensureBundle({ root: packageRoot(), publicDir, cacheDir, log: () => undefined });

    assert.equal(result.publicDir, path.resolve(publicDir));
    assert.equal(result.publicKey, publicKey(publicDir));
    assert.ok(existsSync(path.join(result.outDir, "index.html")));
    assert.ok(existsSync(path.join(result.outDir, "public", "probe.txt")));
  } finally {
    rmSync(publicDir, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
});
