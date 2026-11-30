import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { contentHash } from "../canonical";
import { validateProps } from "../props";
import type { Props } from "../types";
import { ensureBundle, packageRoot } from "./bundle";
import { ffmpegPath } from "./ffmpeg";
import { concatChapters, finalMix, type FinalMixResult } from "./mix";
import { renderChapter, renderShotStill, type ChapterRenderResult } from "./render";

/**
 * Renderer 入口：一章 / 多章 → 成片。
 *
 * 顺序严格按 design §9.2：
 *   逐镜头 video-only（带缓存）
 *   → 章内 concat -c copy
 *   → mux 章音频（AAC 48k）
 *   → 章与章 concat
 *   → 终混（BGM + loudnorm -14）
 */

export interface RunOptions {
  name: string;
  chapters: Props[];
  outDir: string;
  cacheDir?: string;
  publicDir?: string;
  force?: boolean;
  freshBundle?: boolean;
  screenshots?: Array<{ shotId: string; frame: number; tag: string }>;
  log?: (message: string) => void;
}

export interface ScreenshotResult {
  tag: string;
  shotId: string;
  frame: number;
  file: string;
}

export interface RunResult {
  finalFile: string;
  chapterFiles: string[];
  chapters: ChapterRenderResult[];
  mix: FinalMixResult;
  screenshots: ScreenshotResult[];
  manifestFile: string;
  manifest: Record<string, unknown>;
  totalMs: number;
}

function assertSameProject(chapters: Props[]): void {
  const first = chapters[0];
  if (!first) throw new Error("至少需要一章");
  const fingerprint = (props: Props) =>
    contentHash({ fps: props.fps, size: props.size, theme: props.theme, bgm: props.bgm, targetLufs: props.targetLufs });
  const expected = fingerprint(first);
  chapters.forEach((chapter, index) => {
    validateProps(chapter);
    if (fingerprint(chapter) !== expected) {
      throw new Error(
        `第 ${index + 1} 章的 fps / size / theme / bgm / targetLufs 与首章不一致（成片只能有一套品牌与画幅）`,
      );
    }
  });
}

export async function runProject(options: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const log = options.log ?? ((message: string) => console.log(message));
  const root = packageRoot();
  const outDir = path.resolve(options.outDir);
  const cacheDir = path.resolve(options.cacheDir ?? path.join(root, "out", ".cache"));
  const publicDir = path.resolve(options.publicDir ?? path.join(root, "public"));
  mkdirSync(outDir, { recursive: true });

  assertSameProject(options.chapters);

  const bundleResult = await ensureBundle({
    root,
    cacheDir,
    publicDir,
    fresh: options.freshBundle,
    log,
  });

  const chapters: ChapterRenderResult[] = [];
  for (const [index, chapter] of options.chapters.entries()) {
    const label = `ch${String(index + 1).padStart(2, "0")}`;
    log(`渲染 ${label}（${chapter.shots.length} 镜 / ${chapter.durationInFrames} 帧）`);
    chapters.push(
      await renderChapter({
        serveUrl: bundleResult.serveUrl,
        props: chapter,
        outDir,
        label,
        publicDir,
        force: options.force,
        log,
      }),
    );
  }

  const chapterFiles = chapters.map((chapter) => chapter.chapterFile);
  const joined = await concatChapters(
    chapterFiles,
    path.join(outDir, `${options.name}-joined.mp4`),
    outDir,
  );
  log(`章拼接完成：${path.basename(joined)}`);

  const mix = await finalMix({
    input: joined,
    chapters: options.chapters,
    publicDir,
    workDir: outDir,
    output: path.join(outDir, `${options.name}-final.mp4`),
    log,
  });

  const screenshots: ScreenshotResult[] = [];
  for (const shot of options.screenshots ?? []) {
    for (const [index, chapter] of options.chapters.entries()) {
      const target = chapter.shots.find((item) => item.id === shot.shotId);
      if (!target) continue;
      const label = index === 0 ? "" : `-ch${index + 1}`;
      const file = path.join(outDir, "screenshots", `${shot.tag}${label}.png`);
      await renderShotStill({
        serveUrl: bundleResult.serveUrl,
        publicDir,
        props: chapter,
        shot: target,
        frame: Math.min(shot.frame, target.durationInFrames - 1),
        output: file,
      });
      screenshots.push({ tag: shot.tag, shotId: target.id, frame: shot.frame, file });
      log(`  截图 ${path.basename(file)}`);
    }
  }

  const totalMs = Date.now() - started;
  const manifest = {
    name: options.name,
    createdAt: new Date().toISOString(),
    renderer: {
      bundleKey: bundleResult.key,
      bundleCached: bundleResult.cached,
      publicKey: bundleResult.publicKey,
      publicDir: bundleResult.publicDir,
      ffmpeg: ffmpegPath(),
      concurrency: 2,
    },
    video: {
      fps: options.chapters[0]!.fps,
      width: options.chapters[0]!.size.width,
      height: options.chapters[0]!.size.height,
      durationInFrames: options.chapters.reduce((sum, c) => sum + c.durationInFrames, 0),
      chapters: options.chapters.map((chapter) => ({
        durationInFrames: chapter.durationInFrames,
        shots: chapter.shots.length,
        propsHash: contentHash(chapter),
      })),
    },
    timing: {
      totalMs,
      bundleMs: bundleResult.ms,
      chapters: chapters.map((chapter) => ({
        ms: chapter.ms,
        rendered: chapter.rendered,
        fromCache: chapter.fromCache,
        shots: chapter.shots.map((shot) => ({ id: shot.id, ms: shot.ms, cached: shot.cached, frames: shot.frames })),
      })),
      mixMs: mix.ms,
    },
    audio: {
      targetLufs: options.chapters[0]!.targetLufs,
      measuredLufs: mix.loudness?.measuredLufs ?? null,
      truePeakDb: mix.loudness?.truePeakDb ?? null,
      bgm: options.chapters[0]!.bgm,
    },
    outputs: {
      final: mix.file,
      chapters: chapterFiles,
      screenshots: screenshots.map((shot) => shot.file),
    },
  };

  const manifestFile = path.join(outDir, "manifest.json");
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return {
    finalFile: mix.file,
    chapterFiles,
    chapters,
    mix,
    screenshots,
    manifestFile,
    manifest,
    totalMs,
  };
}
