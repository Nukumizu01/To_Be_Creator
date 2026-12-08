import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSpec, type Scene, type VideoSpec } from "@video/spec";
import {
  AssetGenerationError,
  AssetStore,
  FakeImageProvider,
  attachHeroImage,
  generateAssets,
  generateProjectAssets,
  planAssets,
  registerGeneratedAssets,
} from "../src/assets/index.js";

function fixtureSpec(): VideoSpec {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

function freeformSpec(): VideoSpec {
  const spec = fixtureSpec();
  const shot = spec.chapters[0]!.shots[0]!;
  shot.scene = {
    archetype: "freeform",
    layers: [
      {
        id: "l01",
        kind: "shape",
        slot: "free-hero",
        region: [0.62, 0.1, 0.28, 0.28],
        shape: "ring",
        fill: "accent",
        alpha: 0.35,
        motion: { preset: "scale-in" },
      },
    ],
  } as Scene;
  return parseSpec(spec);
}

test("asset.plan：只产出 hero + cover，提示词排除 text/HUD", () => {
  const plan = planAssets(freeformSpec());
  assert.equal(plan.version, 1);
  assert.deepEqual(plan.items.map((item) => item.role), ["hero", "cover"]);
  assert.equal(plan.items[0]!.shotId, "sh01");
  for (const item of plan.items) {
    assert.match(item.negativePrompt, /text/u);
    assert.match(item.negativePrompt, /HUD/u);
    assert.match(item.prompt, /no typography/u);
  }

  const coverOnly = planAssets(fixtureSpec(), { includeCover: true });
  assert.deepEqual(coverOnly.items.map((item) => item.role), ["cover"]);
});

test("asset.generate/register：fake provider 带 provenance，license=ai-generated", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-p3-"));
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets"), now: () => 1_000 });
    const plan = planAssets(freeformSpec());
    const images = await generateAssets(plan, new FakeImageProvider({ now: () => 2_000 }));
    assert.equal(images.length, 2);
    const registered = registerGeneratedAssets(store, images);
    assert.equal(registered.length, 2);
    const hero = registered.find((item) => item.generated.role === "hero")!;
    assert.match(hero.asset.id, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(hero.asset.license.type, "ai-generated");
    assert.equal(hero.asset.license.source, "fake-image/fake-sdxl-tiny");
    assert.equal(hero.asset.provenance?.role, "hero");
    assert.equal(hero.asset.provenance?.shotId, "sh01");
    assert.equal(hero.asset.provenance?.generatedAt, 2_000);
    assert.ok(store.get(hero.asset.id));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("asset.attach：freeform scene 增加 image 图层并 revision +1", () => {
  const spec = freeformSpec();
  const assetId = `sha256:${"a".repeat(64)}`;
  const next = attachHeroImage(spec, { shotId: "sh01", assetId });
  assert.equal(next.revision, spec.revision + 1);
  const layer = next.chapters[0]!.shots[0]!.scene!.layers.find((item) => item.kind === "image");
  assert.ok(layer);
  assert.equal(layer!.assetId, assetId);
  assert.equal(layer!.slot, "free-image-hero");
});

test("asset.attach：非 freeform scene 明确拒绝", () => {
  assert.throws(
    () =>
      attachHeroImage(fixtureSpec(), {
        shotId: "sh01",
        assetId: `sha256:${"b".repeat(64)}`,
      }),
    (error: unknown) =>
      error instanceof AssetGenerationError && error.code === "P3_SCENE_UNSUPPORTED",
  );
});

test("asset.generate：非法 role / negative prompt 被拦截", async () => {
  const base = planAssets(freeformSpec()).items[0]!;
  await assert.rejects(
    generateAssets(
      { version: 1, items: [{ ...base, role: "logo" as never }] },
      new FakeImageProvider(),
    ),
    (error: unknown) =>
      error instanceof AssetGenerationError && error.code === "P3_ROLE_UNSUPPORTED",
  );
  await assert.rejects(
    generateAssets(
      { version: 1, items: [{ ...base, negativePrompt: "none" }] },
      new FakeImageProvider(),
    ),
    (error: unknown) =>
      error instanceof AssetGenerationError && error.code === "P3_PROMPT_INVALID",
  );
});

test("asset.store：ai-generated 缺 provenance 直接拒绝", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-p3-license-"));
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets") });
    const file = path.join(dir, "x.png");
    writeFileSync(file, "png");
    assert.throws(
      () =>
        store.register({
          file,
          kind: "image",
          license: { type: "ai-generated", source: "fake/model" },
        }),
      (error: unknown) =>
        error instanceof Error && /provenance/u.test(error.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("asset.project：plan → generate → register → attach 一条链", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-p3-project-"));
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets") });
    const result = await generateProjectAssets({
      spec: freeformSpec(),
      store,
      provider: new FakeImageProvider({ now: () => 3_000 }),
    });
    assert.equal(result.registered.length, 2);
    assert.ok(result.coverAssetId);
    const scene = result.spec.chapters[0]!.shots[0]!.scene!;
    assert.ok(scene.layers.some((layer) => layer.kind === "image"));
    assert.equal(result.spec.revision, freeformSpec().revision + 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
