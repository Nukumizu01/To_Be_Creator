/**
 * 章节并行渲染（Phase 5）。
 *
 * 多章 Spec 拆成每章一个单章 Spec，按章渲染后合并：
 * - 默认并发 2（RTX 4060 Laptop / 16GB）；
 * - 结果按章节下标稳定排序；
 * - 单章 mp4 用 ffmpeg concat -c copy 合并，时间线按累计 offset 展开。
 *
 * 设计说明见 services/worker/ISSUE.md：worker 不反向依赖 @video/agent，
 * 调度语义与 apps/agent 的 runChaptersParallel 对齐。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { concatChapters } from "@video/render";
import type { VideoSpec } from "@video/spec";
import type { JobResult, JobRow } from "./jobs.js";
import { renderJob, type RenderJobOptions } from "./render-job.js";

export const CHAPTER_CONCURRENCY = 2;

export interface ChapterJobSpec {
  chapterId: string;
  index: number;
  chapterCount: number;
  /** 只含本章的 Spec；其它字段（size/theme/audio/revision）保持不变。 */
  spec: VideoSpec;
  dedupeKey: string;
}

export function splitChapterSpecs(spec: VideoSpec, baseKey = "render"): ChapterJobSpec[] {
  const chapterCount = spec.chapters.length;
  if (chapterCount === 0) throw new Error("Spec 至少需要一章");
  return spec.chapters.map((chapter, index) => ({
    chapterId: chapter.id,
    index,
    chapterCount,
    spec: { ...spec, chapters: [chapter] },
    dedupeKey: `${baseKey}|${chapter.id}`,
  }));
}

export interface ChapterRenderResult {
  chapterId: string;
  index: number;
  ok: boolean;
  result: JobResult | null;
  error?: string;
}

export interface ChapterQueueOptions {
  chapters: readonly ChapterJobSpec[];
  render: (chapter: ChapterJobSpec) => Promise<JobResult>;
  concurrency?: number;
  failFast?: boolean;
  signal?: AbortSignal;
  onChapterDone?: (result: ChapterRenderResult) => void;
}

export interface ChapterQueueResult {
  chapters: ChapterRenderResult[];
  ok: boolean;
  concurrency: number;
  elapsedMs: number;
}

const SKIPPED = "skipped";

export async function runChapterQueue(options: ChapterQueueOptions): Promise<ChapterQueueResult> {
  const started = Date.now();
  const ordered = [...options.chapters].sort((left, right) => left.index - right.index);
  if (ordered.length === 0) {
    return { chapters: [], ok: true, concurrency: 0, elapsedMs: 0 };
  }
  const concurrency = Math.max(1, Math.min(options.concurrency ?? CHAPTER_CONCURRENCY, ordered.length));
  const results: Array<ChapterRenderResult | undefined> = new Array(ordered.length);
  let cursor = 0;
  let stop = false;

  const worker = async (): Promise<void> => {
    while (true) {
      if (stop || options.signal?.aborted) return;
      const position = cursor;
      if (position >= ordered.length) return;
      cursor += 1;
      const chapter = ordered[position]!;
      try {
        const result = await options.render(chapter);
        const record: ChapterRenderResult = {
          chapterId: chapter.chapterId,
          index: chapter.index,
          ok: true,
          result,
        };
        results[position] = record;
        options.onChapterDone?.(record);
      } catch (error) {
        const record: ChapterRenderResult = {
          chapterId: chapter.chapterId,
          index: chapter.index,
          ok: false,
          result: null,
          error: error instanceof Error ? error.message : String(error),
        };
        results[position] = record;
        options.onChapterDone?.(record);
        if (options.failFast) stop = true;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const chapters: ChapterRenderResult[] = ordered.map((chapter, position) => {
    const recorded = results[position];
    if (recorded) return recorded;
    return {
      chapterId: chapter.chapterId,
      index: chapter.index,
      ok: false,
      result: null,
      error: SKIPPED,
    };
  });

  return {
    chapters,
    ok: chapters.every((chapter) => chapter.ok),
    concurrency,
    elapsedMs: Date.now() - started,
  };
}

export function mergeChapterTimelines(
  chapters: ReadonlyArray<{ index: number; result: JobResult }>,
): JobResult["timeline"] {
  const ordered = [...chapters].sort((left, right) => left.index - right.index);
  const timeline: JobResult["timeline"] = [];
  let offset = 0;
  for (const chapter of ordered) {
    for (const shot of chapter.result.timeline) {
      timeline.push({
        shotId: shot.shotId,
        startSample: shot.startSample + offset,
        endSample: shot.endSample + offset,
      });
    }
    offset += chapter.result.durationSamples;
  }
  return timeline;
}

export interface MergeChapterOptions {
  name: string;
  outDir: string;
  workDir?: string;
  signal?: AbortSignal;
}

export async function mergeChapterResults(
  chapters: ReadonlyArray<ChapterRenderResult>,
  options: MergeChapterOptions,
): Promise<JobResult> {
  const ready = chapters.filter(
    (chapter): chapter is ChapterRenderResult & { result: JobResult } => chapter.ok && chapter.result !== null,
  );
  if (ready.length !== chapters.length) {
    throw new Error("存在未完成的章节，不能合并");
  }
  if (ready.length === 0) throw new Error("没有可合并的章节");
  const ordered = [...ready].sort((left, right) => left.index - right.index);
  const first = ordered[0]!.result;
  for (const chapter of ordered) {
    const result = chapter.result;
    if (
      result.width !== first.width ||
      result.height !== first.height ||
      result.fps !== first.fps
    ) {
      throw new Error(
        `章节 ${chapter.chapterId} 的 width/height/fps 与首章不一致，不能直接 concat`,
      );
    }
  }

  mkdirSync(options.outDir, { recursive: true });
  const files = ordered.map((chapter) => chapter.result.mp4);
  const finalFile = await concatChapters(
    files,
    path.join(options.outDir, `${options.name}-final.mp4`),
    options.workDir ?? options.outDir,
    options.signal ? { signal: options.signal } : {},
  );

  const timeline = mergeChapterTimelines(ordered);
  const durationSamples = ordered.reduce((sum, chapter) => sum + chapter.result.durationSamples, 0);
  const manifestFile = path.join(options.outDir, "manifest.json");
  writeFileSync(
    manifestFile,
    `${JSON.stringify(
      {
        name: options.name,
        mp4: finalFile,
        chapters: ordered.map((chapter) => ({
          chapterId: chapter.chapterId,
          mp4: chapter.result.mp4,
          durationSamples: chapter.result.durationSamples,
        })),
        durationSamples,
        width: first.width,
        height: first.height,
        fps: first.fps,
        timeline,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  return {
    mp4: finalFile,
    manifest: manifestFile,
    timeline,
    width: first.width,
    height: first.height,
    fps: first.fps,
    durationSamples,
    elapsedMs: ordered.reduce((sum, chapter) => sum + chapter.result.elapsedMs, 0),
  };
}

export interface ChapteredRenderOptions extends RenderJobOptions {
  concurrency?: number;
  failFast?: boolean;
  /** 测试注入；缺省使用真实 renderJob。 */
  renderChapter?: (job: JobRow, chapter: ChapterJobSpec) => Promise<JobResult>;
}

/** 多章 job 入口：单章 fast path，多章拆分 → 并行渲染 → 合并。 */
export async function renderChapteredJob(
  job: JobRow,
  options: ChapteredRenderOptions = {},
): Promise<JobResult> {
  const spec = JSON.parse(job.spec_json) as VideoSpec;
  const plans = splitChapterSpecs(spec, job.dedupe_key ?? job.id);
  if (plans.length <= 1) {
    const plan = plans[0]!;
    return options.renderChapter ? options.renderChapter(job, plan) : renderJob(job, options);
  }
  const renderOne =
    options.renderChapter ??
    ((chapterJob: JobRow, _chapter?: ChapterJobSpec) => renderJob(chapterJob, options));
  const progress = new Array<number>(plans.length).fill(0);
  const outRoot = path.resolve(options.outRoot ?? path.join("out", "worker", job.id));

  const queue = await runChapterQueue({
    chapters: plans,
    concurrency: options.concurrency ?? CHAPTER_CONCURRENCY,
    ...(options.failFast !== undefined ? { failFast: options.failFast } : {}),
    render: async (chapter) => {
      options.log?.(`[worker] 章节 ${chapter.index + 1}/${plans.length} ${chapter.chapterId}`);
      const chapterJob: JobRow = {
        ...job,
        id: `${job.id}_${chapter.chapterId}`,
        spec_json: JSON.stringify(chapter.spec),
      };
      const result = await renderOne(chapterJob, chapter);
      progress[chapter.index] = 1;
      const done = progress.reduce((sum, value) => sum + value, 0) / progress.length;
      options.onProgress?.("rendering", 0.05 + done * 0.85);
      return result;
    },
  });

  if (!queue.ok) {
    const failures = queue.chapters
      .filter((chapter) => !chapter.ok)
      .map((chapter) => `${chapter.chapterId}: ${chapter.error ?? "unknown"}`)
      .join("; ");
    throw new Error(`章节渲染失败：${failures}`);
  }

  const merged = await mergeChapterResults(queue.chapters, {
    name: `job-${job.id}`,
    outDir: path.join(outRoot, "merged"),
  });
  options.onProgress?.("encoding", 1);
  return merged;
}
