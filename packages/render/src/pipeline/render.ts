import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { contentHash } from "../canonical";
import type { Props, ShotProps, ShotSceneProps } from "../types";
import { assertBundlePublicDir, resolvePublicDir } from "./bundle";
import { runFfmpeg, assertFile } from "./ffmpeg";

/**
 * Remotion 渲染层：单镜头 → mp4（video-only）。
 * 并发固定 2（AGENTS.md：16GB 内存，Chromium 每个实例 0.5–1GB）。
 */

export const SHOT_RENDER_VERSION = "shot-v1";
export const CONCURRENCY = 2;

export interface ShotRenderResult {
  id: string;
  file: string;
  frames: number;
  ms: number;
  cached: boolean;
  key: string;
}

function shotSceneProps(props: Props, shot: ShotProps): ShotSceneProps {
  return {
    fps: props.fps,
    size: props.size,
    theme: props.theme,
    chapterDurationInFrames: props.durationInFrames,
    shot,
  };
}

export function shotCacheKey(props: Props, shot: ShotProps, publicDigest?: string): string {
  return contentHash({
    version: SHOT_RENDER_VERSION,
    fps: props.fps,
    size: props.size,
    theme: props.theme,
    chapterDurationInFrames: props.durationInFrames,
    ...(publicDigest ? { publicDigest } : {}),
    shot,
  });
}

export async function renderShotFile(options: {
  serveUrl: string;
  /** 与 ensureBundle 时相同的素材目录；省略时用默认 root/public（不存在会自动创建）。 */
  publicDir?: string;
  props: Props;
  shot: ShotProps;
  output: string;
  log?: (message: string) => void;
}): Promise<ShotRenderResult> {
  const { serveUrl, props, shot, output } = options;
  const publicDir = resolvePublicDir(options.publicDir);
  const log = options.log ?? (() => undefined);
  const inputProps = shotSceneProps(props, shot);
  const meta = assertBundlePublicDir(serveUrl, publicDir);
  const key = shotCacheKey(props, shot, meta.publicKey);
  const started = Date.now();

  mkdirSync(path.dirname(output), { recursive: true });

  const composition = await selectComposition({
    serveUrl,
    id: "Shot",
    inputProps,
    logLevel: "error",
  });

  // 帧号不许渲染器现算：props 里写了多少帧，就必须渲染多少帧。
  if (composition.durationInFrames !== shot.durationInFrames) {
    throw new Error(
      `帧数不一致：calculateMetadata ${composition.durationInFrames} ≠ props ${shot.durationInFrames}（${shot.id}）`,
    );
  }
  if (composition.width !== props.size.width || composition.height !== props.size.height) {
    throw new Error(
      `画幅不一致：${composition.width}×${composition.height} ≠ ${props.size.width}×${props.size.height}`,
    );
  }

  await renderMedia({
    serveUrl,
    composition,
    codec: "h264",
    outputLocation: output,
    inputProps,
    concurrency: CONCURRENCY,
    imageFormat: "png",
    pixelFormat: "yuv420p",
    crf: 18,
    x264Preset: "medium",
    muted: true,
    overwrite: true,
    logLevel: "error",
  });

  assertFile(output);
  const ms = Date.now() - started;
  log(`  ${shot.id} ${shot.durationInFrames}f → ${ms}ms`);
  return { id: shot.id, file: output, frames: shot.durationInFrames, ms, cached: false, key };
}

export interface ChapterRenderResult {
  chapterFile: string;
  shots: ShotRenderResult[];
  ms: number;
  fromCache: number;
  rendered: number;
}

function writeConcatList(file: string, inputs: string[]): void {
  const body = inputs
    .map((input) => `file '${input.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
    .join("\n");
  writeFileSync(file, `${body}\n`, "utf8");
}

/**
 * 一章：逐镜头 video-only → concat -c copy → mux 章音频（AAC 48k）。
 * 镜头 mp4 按 props 哈希缓存；重渲一个镜头只花那一个镜头的钱。
 */
export async function renderChapter(options: {
  serveUrl: string;
  props: Props;
  outDir: string;
  label: string;
  publicDir: string;
  force?: boolean;
  log?: (message: string) => void;
}): Promise<ChapterRenderResult> {
  const { serveUrl, props, outDir, label, publicDir } = options;
  const log = options.log ?? (() => undefined);
  const started = Date.now();

  const shotsDir = path.join(outDir, "shots");
  mkdirSync(shotsDir, { recursive: true });
  const bundleMeta = assertBundlePublicDir(serveUrl, publicDir);

  const results: ShotRenderResult[] = [];
  let fromCache = 0;

  for (const shot of props.shots) {
    const key = shotCacheKey(props, shot, bundleMeta.publicKey);
    const file = path.join(shotsDir, `${shot.id}-${key.slice(0, 12)}.mp4`);
    if (!options.force && pathExists(file)) {
      log(`  ${shot.id} 命中缓存`);
      results.push({ id: shot.id, file, frames: shot.durationInFrames, ms: 0, cached: true, key });
      fromCache += 1;
      continue;
    }
    results.push(
      await renderShotFile({
        serveUrl,
        publicDir,
        props,
        shot,
        output: file,
        log: options.log,
      }),
    );
  }

  const listFile = path.join(outDir, `${label}-concat.txt`);
  writeConcatList(
    listFile,
    results.map((result) => result.file),
  );

  const videoOnly = path.join(outDir, `${label}-video.mp4`);
  await runFfmpeg([
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-c",
    "copy",
    "-an",
    "-movflags",
    "+faststart",
    videoOnly,
  ]);
  assertFile(videoOnly);

  const chapterFile = path.join(outDir, `${label}.mp4`);
  if (props.audio) {
    const voiceFile = props.audio.file ?? path.join(publicDir, props.audio.src);
    // 用 -t（帧数/fps 派生）精确截断：apad + -shortest 在 -c:v copy 下会不返回。
    const seconds = (props.durationInFrames / props.fps).toFixed(6);
    await runFfmpeg([
      "-y",
      "-i",
      videoOnly,
      "-i",
      voiceFile,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-af",
      "aresample=48000,apad",
      "-t",
      seconds,
      "-movflags",
      "+faststart",
      chapterFile,
    ]);
  } else {
    await runFfmpeg(["-y", "-i", videoOnly, "-c", "copy", "-movflags", "+faststart", chapterFile]);
  }
  assertFile(chapterFile);

  return {
    chapterFile,
    shots: results,
    ms: Date.now() - started,
    fromCache,
    rendered: results.length - fromCache,
  };
}

function pathExists(file: string): boolean {
  return existsSync(file);
}

/** 截图：给两个比例各出关键帧。 */
export async function renderShotStill(options: {
  serveUrl: string;
  /** 与 ensureBundle 时相同的素材目录；省略时用默认 root/public（不存在会自动创建）。 */
  publicDir?: string;
  props: Props;
  shot: ShotProps;
  frame: number;
  output: string;
}): Promise<string> {
  const publicDir = resolvePublicDir(options.publicDir);
  assertBundlePublicDir(options.serveUrl, publicDir);
  const inputProps = shotSceneProps(options.props, options.shot);
  const composition = await selectComposition({
    serveUrl: options.serveUrl,
    id: "Shot",
    inputProps,
    logLevel: "error",
  });
  if (options.frame >= composition.durationInFrames) {
    throw new Error(`截图帧 ${options.frame} 越界（${composition.durationInFrames}）`);
  }
  mkdirSync(path.dirname(options.output), { recursive: true });
  await renderStill({
    serveUrl: options.serveUrl,
    composition,
    output: options.output,
    frame: options.frame,
    inputProps,
    imageFormat: "png",
    logLevel: "error",
  });
  assertFile(options.output);
  return options.output;
}
