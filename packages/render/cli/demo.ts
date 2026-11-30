/**
 * demo：fixture → 15s 物理 props → 9:16 / 16:9 两版成片。
 *
 *   pnpm --filter @video/render demo
 *   pnpm --filter @video/render demo -- --seconds 2 --ratio 9x16   # 冒烟
 *
 * fixture 只有采样点账本，没有 wav；这里用纯 Node 合成一条与词流同步的
 * 占位人声 + 占位 BGM（不调 TTS），专门验证 mux / ducking / loudnorm。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSpec } from "@video/spec";
import { specToProps, withSize } from "../src/adapters/fromSpec";
import { assertPhysicalProps } from "../src/props";
import { runProject } from "../src/pipeline/run";
import type { Props, SizeProps } from "../src/types";
import { asNumber, asString, parseArgs } from "./args";
import { writeDemoLogo } from "../scripts/demo-logo";
import { synthPad, synthSpans, writeWav, type ToneSpan } from "../scripts/wav";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();

const fixturePath = path.resolve(
  root,
  asString(args.fixture, path.join("..", "spec", "fixtures", "valid", "spec-1ch-60s.json")),
);
const outRoot = path.resolve(root, asString(args.out, path.join("out", "demo")));
const ratioArg = asString(args.ratio, "both");
const force = Boolean(args.force);

const spec = parseSpec(JSON.parse(readFileSync(fixturePath, "utf8")));
const chapter = spec.chapters[0]!;
const { fps, width, height } = spec.size;
const seconds = asNumber(args.seconds, 15);
const maxFrames = Math.max(1, Math.round(seconds * fps));

const publicDir = path.join(root, "public");
const assetsDir = path.join(publicDir, "assets");
mkdirSync(assetsDir, { recursive: true });

/* ------------------------------------------------------------------ *
 * 1. 占位音频（确定性）
 * ------------------------------------------------------------------ */

const sampleRate = chapter.measurement.asset.sampleRate;
const totalSamples = Math.round((maxFrames * sampleRate) / fps);
const spans: ToneSpan[] = [];
let toneIndex = 0;
for (const shot of chapter.shots) {
  if (shot.startFrame >= maxFrames) continue;
  for (let index = shot.fromWord; index <= shot.toWord; index += 1) {
    const word = chapter.measurement.words[index];
    if (!word) continue;
    const start = Math.round((word.startSample * fps) / sampleRate);
    const end = Math.round((word.endSample * fps) / sampleRate);
    if (start >= maxFrames) continue;
    const frequencies = [174, 196, 220, 247, 262];
    spans.push({
      startSample: Math.round((start * sampleRate) / fps),
      endSample: Math.round((Math.min(end, maxFrames) * sampleRate) / fps),
      frequency: frequencies[toneIndex % frequencies.length]!,
      amplitude: 0.3,
    });
    toneIndex += 1;
  }
}
const voiceFile = path.join(assetsDir, "demo-voice.wav");
writeWav(voiceFile, {
  sampleRate,
  channels: 1,
  samples: synthSpans(totalSamples, spans, sampleRate),
});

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
 * 2. props（只有物理层）
 * ------------------------------------------------------------------ */

const baseProps = specToProps(spec, chapter, {
  maxFrames,
  audio: { src: "assets/demo-voice.wav", file: voiceFile },
  bgm: spec.audio.bgm
    ? { src: "assets/demo-bgm.wav", file: bgmFile }
    : null,
  logo: { src: "assets/demo-logo.svg" },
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
  fps,
  seconds,
  durationInFrames: maxFrames,
  runs: {},
};

console.log(`fixture: ${path.relative(root, fixturePath)}`);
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
