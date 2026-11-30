import assert from "node:assert/strict";
import test from "node:test";
import { AssetResolverError, specToProps } from "@video/render";
import { loadGoldenSet } from "../src/cases.js";
import { createProbeAssetResolver } from "../src/graders/render.js";
import { produceStub } from "../src/producer/stub.js";

const golden = loadGoldenSet();
const caseItem = golden.byId.get("tech-01")!;
const artifact = produceStub(caseItem);
const chapter = artifact.spec.chapters[0]!;

const AUDIO = chapter.measurement.asset.id;
const LOGO = artifact.spec.theme.logo!.assetId;
const BGM = "sha256:" + "b".repeat(64);

test("resolver：人声 → { src, file }，Logo → { src }", () => {
  const resolver = createProbeAssetResolver(
    { audio: AUDIO, logo: LOGO },
    {
      audio: { src: "assets/probe-preview.wav", file: "C:/tmp/probe-preview.wav" },
      logo: { src: "assets/probe-logo.svg" },
    },
  );

  assert.deepEqual(resolver(AUDIO), {
    src: "assets/probe-preview.wav",
    file: "C:/tmp/probe-preview.wav",
  });
  assert.deepEqual(resolver(LOGO), { src: "assets/probe-logo.svg" });
});

test("resolver：未知 assetId 抛 AssetResolverError，不猜 public/assets", () => {
  const resolver = createProbeAssetResolver(
    { audio: AUDIO, logo: LOGO },
    { audio: { src: "assets/a.wav", file: "C:/tmp/a.wav" }, logo: { src: "assets/l.svg" } },
  );

  assert.throws(
    () => resolver("sha256:" + "c".repeat(64)),
    (error: unknown) => {
      assert.ok(error instanceof AssetResolverError);
      assert.equal(error.code, "ASSET_NOT_RESOLVED");
      assert.match(error.message, /未知 assetId/u);
      assert.match(error.message, /不回退 public\/assets/u);
      return true;
    },
  );
});

test("resolver：BGM 出现即显式拒绝（stub 没有 BGM 素材）", () => {
  const resolver = createProbeAssetResolver(
    { audio: AUDIO, logo: LOGO, bgm: BGM },
    { audio: { src: "assets/a.wav" }, logo: { src: "assets/l.svg" } },
  );

  assert.throws(
    () => resolver(BGM),
    (error: unknown) => {
      assert.ok(error instanceof AssetResolverError);
      assert.match(error.message, /不提供 BGM 素材/u);
      return true;
    },
  );
});

test("specToProps 缺 resolver 时拒绝（D 的新边界）", () => {
  assert.throws(
    () => specToProps(artifact.spec, chapter, {} as never),
    (error: unknown) => error instanceof AssetResolverError && error.code === "ASSET_RESOLVER_MISSING",
  );
});

test("specToProps + eval resolver 能产出物理 props（人声/Logo 都解析）", () => {
  const props = specToProps(artifact.spec, chapter, {
    maxFrames: 45,
    assets: createProbeAssetResolver(
      { audio: AUDIO, logo: LOGO },
      { audio: { src: "assets/a.wav", file: "C:/tmp/a.wav" }, logo: { src: "assets/l.svg" } },
    ),
  });

  assert.equal(props.audio?.src, "assets/a.wav");
  assert.equal(props.theme.logo?.src, "assets/l.svg");
  assert.equal(props.bgm, null);
  assert.ok(props.shots.length > 0);
});
