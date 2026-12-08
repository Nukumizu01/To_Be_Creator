/**
 * Phase 5-2：Agent 端渲染入队前的章节校验与元数据。
 *
 * 与 worker 的 splitChapterSpecs 对齐：
 * - 同一个 dedupe base 推出每章 key（`base|chapterId`）；
 * - 章节预算按 splitChapterLimits 切分，逐章校验渲染帧数；
 * - 章节 id 必须唯一；镜头 id 按 Spec 契约只在章内唯一。
 */

import { resolveChapterShots, type VideoSpec } from "@video/spec";
import { splitChapterLimits } from "../director/chapter-parallel.js";
import type { DirectorLimits } from "../director/types.js";

/** 与渲染默认一致（packages/render defaults）。 */
export const CHAPTER_ENQUEUE_FPS = 30;

export type ChapterEnqueueCode =
  | "CHAPTER_SCALE_INVALID"
  | "CHAPTER_SPEC_INVALID"
  | "CHAPTER_BUDGET_EXCEEDED";

export class ChapterEnqueueError extends Error {
  override readonly name = "ChapterEnqueueError";
  readonly code: ChapterEnqueueCode;
  readonly path: string;

  constructor(code: ChapterEnqueueCode, message: string, path = "spec.chapters") {
    super(message);
    this.code = code;
    this.path = path;
  }
}

export interface ChapterEnqueueChapter {
  chapterId: string;
  index: number;
  title: string;
  shotCount: number;
  durationFrames: number;
  maxRenderFrames: number | null;
  dedupeKey: string;
}

export interface ChapterEnqueuePlan {
  baseDedupeKey: string;
  chapterCount: number;
  totalShots: number;
  totalFrames: number;
  fps: number;
  chapters: ChapterEnqueueChapter[];
}

export interface ChapterEnqueueOptions {
  scale: number;
  /** 总预算；提供时按章切分并逐章校验帧数。 */
  limits?: DirectorLimits;
  fps?: number;
}

export function renderDedupeKey(spec: VideoSpec, scale: number): string {
  return `${spec.id}:${spec.revision}:${scale}`;
}

export function planChapterEnqueue(
  spec: VideoSpec,
  options: ChapterEnqueueOptions,
): ChapterEnqueuePlan {
  const { scale } = options;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) {
    throw new ChapterEnqueueError(
      "CHAPTER_SCALE_INVALID",
      `渲染 scale 必须在 (0, 1]：${String(scale)}`,
      "render.scale",
    );
  }
  const chapters = spec.chapters;
  if (chapters.length === 0) {
    throw new ChapterEnqueueError("CHAPTER_SPEC_INVALID", "Spec 没有章节，不能入队");
  }

  const chapterIds = new Set<string>();
  for (const [index, chapter] of chapters.entries()) {
    if (chapterIds.has(chapter.id)) {
      throw new ChapterEnqueueError(
        "CHAPTER_SPEC_INVALID",
        `章节 id 重复：${chapter.id}`,
        `spec.chapters[${index}].id`,
      );
    }
    chapterIds.add(chapter.id);
  }

  const fps = options.fps ?? CHAPTER_ENQUEUE_FPS;
  const limits = options.limits ? splitChapterLimits(options.limits, chapters.length) : null;
  const baseDedupeKey = renderDedupeKey(spec, scale);
  let totalFrames = 0;

  const planned = chapters.map((chapter, index) => {
    const resolved = resolveChapterShots(chapter, fps);
    if (!resolved.ok) {
      throw new ChapterEnqueueError(
        "CHAPTER_SPEC_INVALID",
        `章节 ${chapter.id} 时间线不可解析：${resolved.issues.map((issue) => issue.message).join("; ")}`,
        `spec.chapters[${index}]`,
      );
    }
    const durationFrames = resolved.shots.reduce((sum, shot) => sum + shot.durationInFrames, 0);
    const maxRenderFrames = limits?.[index]?.maxRenderFrames ?? null;
    if (maxRenderFrames !== null && durationFrames > maxRenderFrames) {
      throw new ChapterEnqueueError(
        "CHAPTER_BUDGET_EXCEEDED",
        `章节 ${chapter.id} 需要 ${durationFrames} 帧，超过本章预算 ${maxRenderFrames} 帧`,
        `spec.chapters[${index}].durationFrames`,
      );
    }
    totalFrames += durationFrames;
    return {
      chapterId: chapter.id,
      index,
      title: chapter.title,
      shotCount: chapter.shots.length,
      durationFrames,
      maxRenderFrames,
      dedupeKey: `${baseDedupeKey}|${chapter.id}`,
    };
  });

  return {
    baseDedupeKey,
    chapterCount: planned.length,
    totalShots: chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0),
    totalFrames,
    fps,
    chapters: planned,
  };
}
