import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  AssetNotFoundError,
  AssetStore,
  InvalidAssetIdError,
  createRenderAssetResolver,
  parseAssetId,
} from "../src/assets/index.js";
import { LocalStorage } from "../src/storage/local.js";
import { S3CompatibleStorage } from "../src/storage/s3.js";
import { sha256Hex } from "../src/storage/hash.js";
import { tempDir } from "./helpers.js";
import { startMockS3 } from "./mock-s3.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test("assets/local：put → resolve → get 回路，内容寻址幂等", async () => {
  const root = tempDir("vibe-assets-");
  const storage = new LocalStorage({ root });
  const assets = new AssetStore(storage);
  const bytes = encoder.encode("RIFF....fake-wav-bytes");

  const assetId = await assets.putAsset(bytes, "audio", { filename: "voice.wav" });
  assert.equal(assetId, `sha256:${sha256Hex(bytes)}`);
  assert.equal(parseAssetId(assetId), sha256Hex(bytes));

  const resolved = await assets.resolveAsset(assetId);
  assert.equal(resolved.key, assets.assetPath(assetId));
  assert.equal(resolved.contentType, "audio/wav");
  assert.equal(resolved.size, bytes.byteLength);
  assert.ok(resolved.localPath, "local 必须返回绝对路径");
  assert.equal(existsSync(resolved.localPath!), true);
  assert.deepEqual(new Uint8Array(readFileSync(resolved.localPath!)), bytes);

  // 存储回路：assetPath 可直接喂给 StorageAdapter
  assert.deepEqual(await storage.get(assets.assetPath(assetId)), bytes);
  assert.deepEqual(await assets.getBytes(assetId), bytes);

  // 重复上传：同一 assetId，不新增对象
  const again = await assets.putAsset(bytes, "audio", { filename: "voice.wav" });
  assert.equal(again, assetId);
  const listed = await storage.list({ prefix: "assets/" });
  assert.equal(listed.objects.length, 2, "一个对象 + 一个 meta");
  assert.deepEqual(
    listed.objects.map((object) => object.key).sort(),
    [assets.assetPath(assetId), `${assets.assetPath(assetId)}.meta.json`].sort(),
  );

  const meta = await assets.readMeta(assetId);
  assert.equal(meta?.kind, "audio");
  assert.equal(meta?.filename, "voice.wav");
  assert.equal(meta?.contentType, "audio/wav");
});

test("assets：kind 推断 content-type，非法/缺失 assetId 明确报错", async () => {
  const storage = new LocalStorage({ root: tempDir("vibe-assets-") });
  const assets = new AssetStore(storage);

  const mp3 = await assets.putAsset(encoder.encode("mp3"), "audio", { filename: "a.mp3" });
  assert.equal((await assets.resolveAsset(mp3)).contentType, "audio/mpeg");

  // 扩展名与 kind 不同族 -> 回落 kind 默认值
  const pngAsAudio = await assets.putAsset(encoder.encode("png-as-audio"), "audio", { filename: "a.png" });
  assert.equal((await assets.resolveAsset(pngAsAudio)).contentType, "audio/wav");

  const explicit = await assets.putAsset(encoder.encode("explicit"), "image", {
    contentType: "image/webp",
  });
  assert.equal((await assets.resolveAsset(explicit)).contentType, "image/webp");

  await assert.rejects(() => assets.putAsset(new Uint8Array(), "image"), /素材不能为空/);
  await assert.rejects(() => assets.putAsset(encoder.encode("x"), "pdf" as never), /未知素材类型/);

  await assert.rejects(() => assets.resolveAsset("sha256:ABC"), InvalidAssetIdError);
  await assert.rejects(() => assets.resolveAsset("md5:abc"), InvalidAssetIdError);
  await assert.rejects(
    () => assets.resolveAsset(`sha256:${"0".repeat(64)}`),
    AssetNotFoundError,
  );
});

test("assets：render resolver（local）返回 {src,file} 且指向同一文件", async () => {
  const assets = new AssetStore(new LocalStorage({ root: tempDir("vibe-assets-") }));
  const resolver = createRenderAssetResolver(assets);
  const bytes = encoder.encode("logo-bytes");
  const assetId = await assets.putAsset(bytes, "image", { filename: "logo.png" });

  const ref = await resolver(assetId);
  assert.match(ref.src, /^file:\/\//);
  assert.ok(ref.file, "local 必须带 file");
  assert.equal(fileURLToPath(ref.src), ref.file);
  assert.deepEqual(new Uint8Array(readFileSync(ref.file!)), bytes);

  // 两种调用方式等价（决策 A：resolveAsset 是显式名字）
  assert.deepEqual(await resolver.resolveAsset(assetId), ref);
});

test("assets/R2：resolve 走 storage head+meta，render resolver 只返回 {src}", async () => {
  const mock = await startMockS3("assets-bucket");
  const storage = new S3CompatibleStorage({
    kind: "r2",
    endpoint: mock.endpoint,
    bucket: "assets-bucket",
    region: "auto",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
  });
  const assets = new AssetStore(storage);
  const resolver = createRenderAssetResolver(assets, { expiresIn: 600 });

  try {
    const bytes = encoder.encode("云端素材");
    const assetId = await assets.putAsset(bytes, "video", { filename: "clip.mp4" });

    const resolved = await assets.resolveAsset(assetId);
    assert.equal(resolved.contentType, "video/mp4");
    assert.equal(resolved.size, bytes.byteLength);
    assert.equal(resolved.localPath, undefined, "云端没有本地路径");
    assert.equal(decoder.decode(await assets.getBytes(assetId)), "云端素材");

    const object = mock.objects.get(assets.assetPath(assetId));
    assert.equal(object?.contentType, "video/mp4");
    assert.ok(mock.objects.has(`${assets.assetPath(assetId)}.meta.json`));

    const ref = await resolver(assetId);
    assert.equal(ref.file, undefined);
    assert.match(ref.src, /^http:\/\/127\.0\.0\.1:\d+\/assets-bucket\/assets\/sha256\//);
    assert.match(ref.src, /X-Amz-Signature=[0-9a-f]{64}/);
    assert.match(ref.src, /X-Amz-Expires=600/);
  } finally {
    await mock.close();
  }
});
