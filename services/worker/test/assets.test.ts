import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { contentAddressedAssetFile, copyAssetIntoPublic } from "../src/assets.js";

const HEX = "a".repeat(64);

test("worker assets：按 sha256 找到内容寻址文件", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-worker-assets-"));
  try {
    const files = path.join(dir, "files");
    mkdirSync(files, { recursive: true });
    const file = path.join(files, `${HEX}.png`);
    writeFileSync(file, "png");
    assert.equal(contentAddressedAssetFile(dir, `sha256:${HEX}`), file);
    assert.equal(contentAddressedAssetFile(dir, `sha256:${"b".repeat(64)}`), null);
    assert.equal(contentAddressedAssetFile(dir, "bad-id"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("worker assets：复制进 public/assets 并返回 resolver 结构", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-worker-assets-"));
  try {
    const files = path.join(dir, "assets", "files");
    mkdirSync(files, { recursive: true });
    writeFileSync(path.join(files, `${HEX}.wav`), "wav-bytes");
    const publicAssets = path.join(dir, "job", "public", "assets");
    const resolved = copyAssetIntoPublic(path.join(dir, "assets"), `sha256:${HEX}`, publicAssets);
    assert.ok(resolved);
    assert.equal(resolved.src, `assets/${HEX}.wav`);
    assert.equal(readFileSync(resolved.file, "utf8"), "wav-bytes");
    assert.equal(copyAssetIntoPublic(path.join(dir, "assets"), "sha256:missing", publicAssets), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
