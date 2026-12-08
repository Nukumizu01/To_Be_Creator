import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { AssetError, AssetStore } from "../src/assets/index.js";

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "vv-assets-"));
}

function writeFile(dir: string, name: string, bytes: Buffer | string): string {
  const file = path.join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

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

test("assets：图片登记 → 内容寻址 id → 去重 → 重载仍在", () => {
  const dir = tempDir();
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets"), now: () => 1000 });
    const file = writeFile(dir, "cover.png", "fake-png-bytes");
    const first = store.register({ file, kind: "image", license: { type: "user-owned" } });
    assert.match(first.asset.id, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(first.deduped, false);
    assert.equal(first.asset.authorized, true);
    assert.equal(first.asset.mimeType, "image/png");
    assert.equal(store.list().length, 1);
    assert.ok(store.resolve(first.asset.id).file.endsWith(".png"));

    const second = store.register({ file, kind: "image", license: { type: "cc0" } });
    assert.equal(second.asset.id, first.asset.id);
    assert.equal(second.deduped, true);
    assert.equal(second.asset.license.type, "user-owned", "重复登记不覆盖第一次 license");

    const reloaded = new AssetStore({ dir: path.join(dir, "assets") });
    assert.equal(reloaded.get(first.asset.id)?.name, "cover.png");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assets：license 是硬前置（licensed 要 source，cc-by 要 attribution）", () => {
  const dir = tempDir();
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets") });
    const file = writeFile(dir, "clip.png", "x");
    assert.throws(
      () => store.register({ file, kind: "image", license: { type: "licensed" } }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "ASSET_LICENSE_INVALID",
    );
    assert.throws(
      () => store.register({ file, kind: "image", license: { type: "cc-by" } }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "ASSET_LICENSE_INVALID",
    );
    const ok = store.register({
      file,
      kind: "image",
      license: { type: "cc-by", attribution: "Example Author" },
    });
    assert.equal(ok.asset.license.attribution, "Example Author");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assets：扩展名 / 大小限制", () => {
  const dir = tempDir();
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets") });
    const text = writeFile(dir, "notes.txt", "x");
    assert.throws(
      () => store.register({ file: text, kind: "image", license: { type: "user-owned" } }),
      (error: unknown) => error instanceof AssetError && error.code === "ASSET_MIME_UNSUPPORTED",
    );
    const bigLogo = writeFile(dir, "big.png", Buffer.alloc(6 * 1024 * 1024, 1));
    assert.throws(
      () => store.register({ file: bigLogo, kind: "logo", license: { type: "user-owned" } }),
      (error: unknown) => error instanceof AssetError && error.code === "ASSET_TOO_LARGE",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("assets：Spec 通过 assetId 引用图片与 BGM", () => {
  const dir = tempDir();
  try {
    const store = new AssetStore({ dir: path.join(dir, "assets") });
    const image = store.register({
      file: writeFile(dir, "shot.png", "image"),
      kind: "image",
      license: { type: "user-owned" },
    }).asset;
    const bgm = store.register({
      file: writeFile(dir, "bgm.wav", "wav"),
      kind: "bgm",
      license: { type: "licensed", source: "https://example.com/license/123" },
    }).asset;

    const spec = fixtureSpec();
    spec.chapters[0]!.shots[0]!.image = { assetId: image.id, fit: "cover" };
    spec.audio.bgm = { assetId: bgm.id, gainDb: -18, loop: true, duckingDb: -8 };

    const parsed = parseSpec(spec);
    assert.equal(parsed.chapters[0]!.shots[0]!.image?.assetId, image.id);
    assert.equal(parsed.audio.bgm?.assetId, bgm.id);
    assert.ok(store.resolve(image.id).file.endsWith(".png"));
    assert.ok(store.resolve(bgm.id).file.endsWith(".wav"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
