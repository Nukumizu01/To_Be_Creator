import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  makeCancelSignal,
  renderMedia,
  renderStill,
  selectComposition,
  type CancelSignal,
} from "@remotion/renderer";
import { contentHash } from "../canonical";
import type { Props, ShotProps, ShotSceneProps } from "../types";
import {
  abortErrorFromSignal,
  isRenderAbortError,
  raceWithAbort,
  throwIfAborted,
} from "./abort";
import { assertBundlePublicDir, resolvePublicDir } from "./bundle";
import { runFfmpeg, assertFile } from "./ffmpeg";

/**
 * Remotion 渲染层：单镜头 → mp4（video-only）。
 * 并发固定 2（AGENTS.md：16GB 内存，Chromium 每个实例 0.5–1GB）。
 */

// v2：字幕 plain / 字号 token / 章级进度条 / Atmosphere 光锥与粒子 /
// shape 渐变柔光 / accent 标题渐变。视觉代码变化必须升版本，否则旧缓存会继续命中。
export const SHOT_RENDER_VERSION = "shot-v2";
export const CONCURRENCY = 2;

/**
 * Remotion 只认 `cancelSignal`；把外部 `AbortSignal` 桥接过去。
 * `dispose()` 必须在渲染结束后调用，避免监听泄漏。
 */
function linkAbortSignal(signal: AbortSignal | undefined): {
  cancelSignal?: CancelSignal;
  dispose: () => void;
} {
  if (!signal) return { dispose: () => undefined };
  const { cancelSignal, cancel } = makeCancelSignal();
  const onAbort = () => cancel();
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", onAbort, { once: true });
  return {
    cancelSignal,
    dispose: () => signal.removeEventListener("abort", onAbort),
  };
}

function removeFile(file: string | undefined): void {
  if (!file) return;
  rmSync(file, { force: true });
}

function normalizeRenderError(
  error: unknown,
  signal: AbortSignal | undefined,
  context: { stage: string; shotId?: string; output?: string },
): unknown {
  if (isRenderAbortError(error)) return error;
  if (signal?.aborted) return abortErrorFromSignal(signal, context);
  return error;
}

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

/** 跨 job 共享的镜头缓存文件名：shotId + 内容哈希前 12 位。 */
export function shotCacheName(shotId: string, key: string): string {
  return `${shotId}-${key.slice(0, 12)}.mp4`;
}

export function shotCachePath(cacheDir: string, shotId: string, key: string): string {
  return path.join(cacheDir, shotCacheName(shotId, key));
}

/**
 * 从共享镜头缓存复制到当前 job 的 shots 目录。
 * 只做文件复制，命中时不再进 Remotion；返回是否命中。
 */
export function reuseShotCache(
  cacheDir: string | undefined,
  output: string,
  shotId: string,
  key: string,
): boolean {
  if (!cacheDir) return false;
  const cached = shotCachePath(cacheDir, shotId, key);
  if (!pathExists(cached)) return false;
  mkdirSync(path.dirname(output), { recursive: true });
  copyFileSync(cached, output);
  return true;
}

/** 镜头渲染完成后写回共享缓存；先写 tmp 再 rename，避免半截文件被复用。 */
export function storeShotCache(
  cacheDir: string | undefined,
  source: string,
  shotId: string,
  key: string,
): void {
  if (!cacheDir) return;
  mkdirSync(cacheDir, { recursive: true });
  const target = shotCachePath(cacheDir, shotId, key);
  if (pathExists(target)) return;
  const tmp = `${target}.tmp`;
  copyFileSync(source, tmp);
  renameSync(tmp, target);
}

export async function renderShotFile(options: {
  serveUrl: string;
  /** 与 ensureBundle 时相同的素材目录；省略时用默认 root/public（不存在会自动创建）。 */
  publicDir?: string;
  props: Props;
  shot: ShotProps;
  output: string;
  log?: (message: string) => void;
  /** 外部取消 / 超时；中止后删除未完成视频。 */
  signal?: AbortSignal;
}): Promise<ShotRenderResult> {
  const { serveUrl, props, shot, output, signal } = options;
  const log = options.log ?? (() => undefined);
  const inputProps = shotSceneProps(props, shot);
  const context = { stage: "render.shot", shotId: shot.id, output };

  throwIfAborted(signal, { ...context, stage: "render.shot:start" });
  const publicDir = resolvePublicDir(options.publicDir);
  const meta = assertBundlePublicDir(serveUrl, publicDir);
  const key = shotCacheKey(props, shot, meta.publicKey);
  const started = Date.now();

  mkdirSync(path.dirname(output), { recursive: true });

  const link = linkAbortSignal(signal);
  try {
    const composition = await raceWithAbort(
      selectComposition({
        serveUrl,
        id: "Shot",
        inputProps,
        logLevel: "error",
      }),
      signal,
      { ...context, stage: "render.shot:select" },
    );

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

    throwIfAborted(signal, { ...context, stage: "render.shot:before-render" });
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
      ...(link.cancelSignal ? { cancelSignal: link.cancelSignal } : {}),
    });

    throwIfAborted(signal, { ...context, stage: "render.shot:after-render" });
    assertFile(output);
    const ms = Date.now() - started;
    log(`  ${shot.id} ${shot.durationInFrames}f → ${ms}ms`);
    return { id: shot.id, file: output, frames: shot.durationInFrames, ms, cached: false, key };
  } catch (error) {
    const normalized = normalizeRenderError(error, signal, context);
    if (isRenderAbortError(normalized)) removeFile(output);
    throw normalized;
  } finally {
    link.dispose();
  }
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
  /** 跨 job 共享的镜头缓存目录；缺省只复用当前 outDir。 */
  shotCacheDir?: string;
  log?: (message: string) => void;
  /** 外部取消 / 超时；中止后删除未完成章产物，已完成的镜头缓存保留。 */
  signal?: AbortSignal;
}): Promise<ChapterRenderResult> {
  const { serveUrl, props, outDir, label, publicDir, signal } = options;
  const log = options.log ?? (() => undefined);
  const started = Date.now();
  const stage = "render.chapter";

  throwIfAborted(signal, { stage: `${stage}:start` });

  const shotsDir = path.join(outDir, "shots");
  mkdirSync(shotsDir, { recursive: true });
  const bundleMeta = assertBundlePublicDir(serveUrl, publicDir);

  const results: ShotRenderResult[] = [];
  let fromCache = 0;
  const listFile = path.join(outDir, `${label}-concat.txt`);
  const videoOnly = path.join(outDir, `${label}-video.mp4`);
  const chapterFile = path.join(outDir, `${label}.mp4`);

  try {
    for (const shot of props.shots) {
      throwIfAborted(signal, { stage: `${stage}:shot`, shotId: shot.id });
      const key = shotCacheKey(props, shot, bundleMeta.publicKey);
      const file = path.join(shotsDir, `${shot.id}-${key.slice(0, 12)}.mp4`);
      if (!options.force && pathExists(file)) {
        log(`  ${shot.id} 命中缓存`);
        results.push({ id: shot.id, file, frames: shot.durationInFrames, ms: 0, cached: true, key });
        fromCache += 1;
        continue;
      }
      if (!options.force && reuseShotCache(options.shotCacheDir, file, shot.id, key)) {
        log(`  ${shot.id} 命中跨任务缓存`);
        results.push({ id: shot.id, file, frames: shot.durationInFrames, ms: 0, cached: true, key });
        fromCache += 1;
        continue;
      }
      const rendered = await renderShotFile({
        serveUrl,
        publicDir,
        props,
        shot,
        output: file,
        log: options.log,
        ...(signal ? { signal } : {}),
      });
      storeShotCache(options.shotCacheDir, rendered.file, shot.id, key);
      results.push(rendered);
    }

    throwIfAborted(signal, { stage: `${stage}:before-concat` });
    writeConcatList(
      listFile,
      results.map((result) => result.file),
    );

    await runFfmpeg(
      [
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
      ],
      { signal, stage: `${stage}:concat` },
    );
    throwIfAborted(signal, { stage: `${stage}:after-concat` });
    assertFile(videoOnly);

    if (props.audio) {
      const voiceFile = props.audio.file ?? path.join(publicDir, props.audio.src);
      // 用 -t（帧数/fps 派生）精确截断：apad + -shortest 在 -c:v copy 下会不返回。
      const seconds = (props.durationInFrames / props.fps).toFixed(6);
      await runFfmpeg(
        [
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
        ],
        { signal, stage: `${stage}:mux` },
      );
    } else {
      await runFfmpeg(
        ["-y", "-i", videoOnly, "-c", "copy", "-movflags", "+faststart", chapterFile],
        { signal, stage: `${stage}:mux` },
      );
    }
    throwIfAborted(signal, { stage: `${stage}:after-mux` });
    assertFile(chapterFile);

    return {
      chapterFile,
      shots: results,
      ms: Date.now() - started,
      fromCache,
      rendered: results.length - fromCache,
    };
  } catch (error) {
    const normalized = normalizeRenderError(error, signal, { stage });
    if (isRenderAbortError(normalized)) {
      removeFile(listFile);
      removeFile(videoOnly);
      removeFile(chapterFile);
    }
    throw normalized;
  }
}

function pathExists(file: string): boolean {
  return existsSync(file);
}

/** 截图：给两个比例各出关键帧；支持 AbortSignal，中止后删除未完成 PNG。 */
export async function renderShotStill(options: {
  serveUrl: string;
  /** 与 ensureBundle 时相同的素材目录；省略时用默认 root/public（不存在会自动创建）。 */
  publicDir?: string;
  props: Props;
  shot: ShotProps;
  frame: number;
  output: string;
  signal?: AbortSignal;
}): Promise<string> {
  const { signal, output } = options;
  const context = { stage: "render.still", shotId: options.shot.id, output };
  throwIfAborted(signal, { ...context, stage: "render.still:start" });

  const publicDir = resolvePublicDir(options.publicDir);
  assertBundlePublicDir(options.serveUrl, publicDir);
  const inputProps = shotSceneProps(options.props, options.shot);

  const link = linkAbortSignal(signal);
  try {
    const composition = await raceWithAbort(
      selectComposition({
        serveUrl: options.serveUrl,
        id: "Shot",
        inputProps,
        logLevel: "error",
      }),
      signal,
      { ...context, stage: "render.still:select" },
    );
    if (options.frame >= composition.durationInFrames) {
      throw new Error(`截图帧 ${options.frame} 越界（${composition.durationInFrames}）`);
    }

    throwIfAborted(signal, { ...context, stage: "render.still:before-render" });
    mkdirSync(path.dirname(output), { recursive: true });
    await renderStill({
      serveUrl: options.serveUrl,
      composition,
      output,
      frame: options.frame,
      inputProps,
      imageFormat: "png",
      logLevel: "error",
      ...(link.cancelSignal ? { cancelSignal: link.cancelSignal } : {}),
    });

    throwIfAborted(signal, { ...context, stage: "render.still:after-render" });
    assertFile(output);
    return output;
  } catch (error) {
    const normalized = normalizeRenderError(error, signal, context);
    if (isRenderAbortError(normalized)) removeFile(output);
    throw normalized;
  } finally {
    link.dispose();
  }
}
