/**
 * demo：fixture → 15s 物理 props → 9:16 / 16:9 两版成片。
 *
 *   pnpm --filter @video/render demo -- --voice D:/path/to/real-15s.wav
 *   pnpm --filter @video/render demo -- --seconds 2 --ratio 9x16   # 冒烟
 *
 * 人声必须使用真实 wav（A/TTS 线产物）；占位音频只保留在单测里。
 * 素材解析走 AssetResolver：fixture 的 assetId → demo 自己的 public 路径，
 * 不修改 spec、不假设 infra 的存储实现。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSpec } from "@video/spec";
import { specToProps, withSize } from "../src/adapters/fromSpec";
import { AssetResolverError, type AssetResolver } from "../src/assets";
import { assertPhysicalProps } from "../src/props";
import { runProject } from "../src/pipeline/run";
import type { Props, SizeProps } from "../src/types";
import { asNumber, asString, parseArgs } from "./args";
import {
  applyM1DemoSubstitution,
  M1_DEMO_ONLY,
  M1_RECIPE_SUBSTITUTED,
} from "../scripts/m1-fixture";
import { writeDemoLogo } from "../scripts/demo-logo";
import { synthPad, writeWav } from "../scripts/wav";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();

const fixturePath = path.resolve(
  root,
  asString(args.fixture, path.join("..", "spec", "fixtures", "valid", "spec-1ch-60s.json")),
);
const outRoot = path.resolve(root, asString(args.out, path.join("out", "demo")));
const ratioArg = asString(args.ratio, "both");
const force = Boolean(args.force);

const parsedSpec = parseSpec(JSON.parse(readFileSync(fixturePath, "utf8")));
const m1 = applyM1DemoSubstitution(parsedSpec);
const spec = m1.spec;
const chapter = spec.chapters[0]!;
const { fps, width, height } = spec.size;
const seconds = asNumber(args.seconds, 15);
const maxFrames = Math.max(1, Math.round(seconds * fps));

const publicDir = path.join(root, "public");
const assetsDir = path.join(publicDir, "assets");
mkdirSync(assetsDir, { recursive: true });

/* ------------------------------------------------------------------ *
 * 1. 真实人声（必须显式提供，不再合成占位人声）
 * ------------------------------------------------------------------ */

const aFixtureVoice = path.resolve(root, "..", "spec", "fixtures", "audio", "demo-15s.wav");
const temporaryVoice = path.join(assetsDir, "voice-15s.wav");
const requestedVoice = asString(
  args.voice,
  existsSync(aFixtureVoice)
    ? aFixtureVoice
    : existsSync(temporaryVoice)
      ? temporaryVoice
      : "",
);
const voiceInput = requestedVoice ? path.resolve(root, requestedVoice) : "";
const voiceSource =
  voiceInput === aFixtureVoice ? "A_FIXTURE" : voiceInput ? "EXPLICIT" : "MISSING";
if (!voiceInput || !existsSync(voiceInput)) {
  throw new Error(
    `demo 需要真实人声 wav：优先放 ${path.relative(root, aFixtureVoice)}，或显式 --voice <path-to-15s.wav>（占位音频只用于单测）`,
  );
}

const voiceFile = path.join(assetsDir, "demo-voice.wav");
copyFileSync(voiceInput, voiceFile);

/* ------------------------------------------------------------------ *
 * 2. 占位 BGM（只用于验证 ducking / loudnorm；非人声）
 * ------------------------------------------------------------------ */

const bgmSampleRate = 48000;
const loopFrames = Math.max(1, Math.round(maxFrames / 4));
const bgmFile = path.join(assetsDir, "demo-bgm.wav");
writeWav(bgmFile, {
  sampleRate: bgmSampleRate,
  channels: 1,
  samples: synthPad(Math.round((loopFrames * bgmSampleRate) / fps), bgmSampleRate),
});

const logoFile = path.join(assetsDir, "demo-logo.svg");
writeDemoLogo(logoFile, spec.theme.palette[2] ?? spec.theme.palette[1] ?? "#FFB020");

/* ------------------------------------------------------------------ *
 * 3. props（只有物理层；素材由 resolver 解析）
 * ------------------------------------------------------------------ */

const voiceAssetId = chapter.measurement.asset.id;
const bgmAssetId = spec.audio.bgm?.assetId ?? null;
const logoAssetId = spec.theme.logo?.assetId ?? null;

const assets: AssetResolver = (assetId) => {
  if (assetId === voiceAssetId) return { src: "assets/demo-voice.wav", file: voiceFile };
  if (bgmAssetId && assetId === bgmAssetId) return { src: "assets/demo-bgm.wav", file: bgmFile };
  if (logoAssetId && assetId === logoAssetId) return { src: "assets/demo-logo.svg" };
  throw new AssetResolverError(
    "ASSET_NOT_RESOLVED",
    `demo 没有 assetId ${assetId} 的本地映射`,
    { assetId },
  );
};

const baseProps = specToProps(spec, chapter, {
  maxFrames,
  assets,
});

const ratios: Array<{ key: string; size: SizeProps }> =
  ratioArg === "9x16"
    ? [{ key: "9x16", size: { width, height } }]
    : ratioArg === "16x9"
      ? [{ key: "16x9", size: { width: height, height: width } }]
      : [
          { key: "9x16", size: { width, height } },
          { key: "16x9", size: { width: height, height: width } },
        ];

const screenshots = [{ shotId: "sh02", frame: Math.min(40, maxFrames - 1), tag: "keyword" }];
const summary: Record<string, unknown> = {
  fixture: fixturePath,
  voice: {
    path: voiceInput,
    source: voiceSource,
    finalAcceptance: voiceInput === aFixtureVoice,
  },
  m1Demo: {
    mode: m1.mode,
    substitutions: m1.substitutions,
  },
  fps,
  seconds,
  durationInFrames: maxFrames,
  runs: {},
};

console.log(`fixture: ${path.relative(root, fixturePath)}`);
if (m1.substitutions.length > 0) {
  const detail = m1.substitutions
    .map((item) => `${item.chapterId}/${item.shotId}:${item.from}→${item.to}`)
    .join(" / ");
  console.log(`${M1_DEMO_ONLY} · ${M1_RECIPE_SUBSTITUTED}: ${detail}`);
}
const voiceNote =
  voiceInput === aFixtureVoice
    ? " · 最终验收口径"
    : voiceSource === "EXPLICIT"
      ? " · 显式指定，请确认是 A fixture"
      : " · 临时样例，最终验收必须换成 A fixture";
console.log(`人声: ${path.relative(root, voiceInput)} (${voiceSource}${voiceNote})`);
console.log(`切片: ${maxFrames} 帧（${seconds}s @ ${fps}fps），${baseProps.shots.length} 镜`);

for (const ratio of ratios) {
  const props: Props = assertPhysicalProps(
    ratio.key === "9x16" ? baseProps : withSize(baseProps, ratio.size),
  );
  const runDir = path.join(outRoot, ratio.key);
  mkdirSync(runDir, { recursive: true });
  const propsFile = path.join(runDir, "props.json");
  writeFileSync(propsFile, `${JSON.stringify(props, null, 2)}\n`, "utf8");

  console.log(`\n=== ${ratio.key} ${props.size.width}×${props.size.height} ===`);
  const result = await runProject({
    name: `demo-${ratio.key}`,
    chapters: [props],
    outDir: runDir,
    cacheDir: path.join(root, "out", ".cache"),
    publicDir,
    force,
    screenshots: screenshots.map((shot) => ({ ...shot, tag: `${ratio.key}-${shot.tag}` })),
  });

  const shotTimings = result.chapters[0]!.shots.map((shot) => ({
    id: shot.id,
    frames: shot.frames,
    ms: shot.ms,
    cached: shot.cached,
  }));
  const meanShotMs = Math.round(
    shotTimings.reduce((sum, shot) => sum + shot.ms, 0) / Math.max(1, shotTimings.length),
  );

  console.log(`成片: ${path.relative(root, result.finalFile)}`);
  const timing = result.manifest.timing as { bundleMs: number };
  console.log(
    `耗时: 总 ${(result.totalMs / 1000).toFixed(1)}s · bundle ${(timing.bundleMs / 1000).toFixed(
      1,
    )}s · 渲染 ${(result.chapters[0]!.ms / 1000).toFixed(1)}s · 终混 ${(
      result.mix.ms / 1000
    ).toFixed(1)}s`,
  );
  console.log(
    `镜头渲染: ${shotTimings.filter((shot) => !shot.cached).length} 个 · 平均 ${meanShotMs}ms · 最慢 ${Math.max(
      0,
      ...shotTimings.map((shot) => shot.ms),
    )}ms`,
  );
  console.log(
    `响度: ${result.mix.loudness?.measuredLufs.toFixed(2)} LUFS · TP ${result.mix.loudness?.truePeakDb.toFixed(
      2,
    )} dB`,
  );

  (summary["runs"] as Record<string, unknown>)[ratio.key] = {
    propsFile,
    final: result.finalFile,
    totalMs: result.totalMs,
    shots: shotTimings,
    meanShotMs,
    loudness: result.mix.loudness,
    screenshots: result.screenshots.map((shot) => shot.file),
    manifest: result.manifestFile,
  };
}

writeFileSync(path.join(outRoot, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
console.log(`\nsummary: ${path.relative(root, path.join(outRoot, "summary.json"))}`);
