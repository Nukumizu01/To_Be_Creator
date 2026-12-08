import { parseSpec, type VideoSpec } from "@video/spec";
import type { ArtifactRef, DirectorBudget, DirectorLimits, DirectorRunResult } from "./types.js";

/**
 * 章节并行（Phase 3-5）。
 *
 * 长视频按章隔离上下文：每章独立 Director run / 独立 store，完成后合并
 * - 章节 artifact（spec.chapters 顺序拼接）；
 * - 预算用量（sum，startedAtMs 取最早）。
 *
 * 本机约束：默认并发 2（RTX 4060 Laptop / 16GB），TTS 与渲染仍由调用方保证不并发。
 */

export const CHAPTER_PARALLEL_CONCURRENCY = 2;

export interface ChapterSplit {
  chapterId: string;
  /** 在原 Spec 中的下标，用于稳定合并顺序。 */
  index: number;
  title: string;
  /** 章节级用户输入；明确“只处理本章”。 */
  userInput: string;
  shotIds: string[];
}

export function splitSpecChapters(spec: VideoSpec): ChapterSplit[] {
  return spec.chapters.map((chapter, index) => ({
    chapterId: chapter.id,
    index,
    title: chapter.title,
    userInput: `第 ${index + 1} 章《${chapter.title}》（${chapter.id}）：${chapter.shots.length} 个镜头。只处理本章，不要改动其它章节。`,
    shotIds: chapter.shots.map((shot) => shot.id),
  }));
}

/** 各章预算上限；奇数余量优先给前面的章，保证并行总量不超总预算。 */
export function splitChapterLimits(
  limits: DirectorLimits,
  chapterCount: number,
): DirectorLimits[] {
  if (chapterCount < 1) throw new Error("chapterCount 必须 ≥ 1");
  const split = (total: number): number[] => {
    const base = Math.floor(total / chapterCount);
    const remainder = total % chapterCount;
    return Array.from({ length: chapterCount }, (_, index) =>
      Math.max(1, base + (index < remainder ? 1 : 0)),
    );
  };
  const steps = split(limits.maxSteps);
  const toolCalls = split(limits.maxToolCalls);
  const llmCalls = split(limits.maxLlmCalls);
  const ttsSeconds = split(limits.maxTtsSeconds);
  const renderFrames = split(limits.maxRenderFrames);
  const fixes = split(limits.maxFixes);
  return Array.from({ length: chapterCount }, (_, index) => ({
    maxSteps: steps[index]!,
    maxToolCalls: toolCalls[index]!,
    maxLlmCalls: llmCalls[index]!,
    maxTtsSeconds: ttsSeconds[index]!,
    maxRenderFrames: renderFrames[index]!,
    maxFixes: fixes[index]!,
    // 并行执行时墙钟上限不能按章切分；每章都拿到同一上限。
    maxWallTimeMin: limits.maxWallTimeMin,
  }));
}

function emptyBudget(): DirectorBudget {
  return {
    steps: 0,
    toolCalls: 0,
    llmCalls: 0,
    ttsSeconds: 0,
    renderFrames: 0,
    fixes: 0,
    startedAtMs: 0,
    legacy: { renders: 0, fixes: 0, turns: 0, ttsCalls: 0, llmCalls: 0 },
  };
}

export function mergeChapterBudgets(budgets: readonly DirectorBudget[]): DirectorBudget {
  if (budgets.length === 0) return emptyBudget();
  const merged = emptyBudget();
  merged.startedAtMs = Math.min(...budgets.map((budget) => budget.startedAtMs));
  for (const budget of budgets) {
    merged.steps += budget.steps;
    merged.toolCalls += budget.toolCalls;
    merged.llmCalls += budget.llmCalls;
    merged.ttsSeconds += budget.ttsSeconds;
    merged.renderFrames += budget.renderFrames;
    merged.fixes += budget.fixes;
    merged.legacy.renders += budget.legacy.renders;
    merged.legacy.fixes += budget.legacy.fixes;
    merged.legacy.turns += budget.legacy.turns;
    merged.legacy.ttsCalls += budget.legacy.ttsCalls;
    merged.legacy.llmCalls += budget.legacy.llmCalls;
  }
  return merged;
}

/**
 * 合并各章 spec：共享 size / theme / audio / schemaVersion，chapters 顺序拼接，
 * revision = max(各章) + 1，最后重新 parse 校验。
 */
export function mergeChapterSpecs(specs: readonly VideoSpec[]): VideoSpec {
  const first = specs[0];
  if (!first) throw new Error("至少需要一章才能合并");
  const fingerprint = (spec: VideoSpec): string =>
    JSON.stringify({
      schemaVersion: spec.schemaVersion,
      size: spec.size,
      theme: spec.theme,
      audio: spec.audio,
      locale: spec.locale ?? null,
    });
  const expected = fingerprint(first);
  for (const spec of specs) {
    if (fingerprint(spec) !== expected) {
      throw new Error("章节间 schemaVersion / size / theme / audio / locale 不一致，不能合并");
    }
  }
  const revision = Math.max(...specs.map((spec) => spec.revision)) + 1;
  return parseSpec({
    schemaVersion: first.schemaVersion,
    id: first.id,
    revision,
    status: first.status,
    ...(first.title !== undefined ? { title: first.title } : {}),
    ...(first.locale !== undefined ? { locale: first.locale } : {}),
    size: first.size,
    theme: first.theme,
    audio: first.audio,
    chapters: specs.flatMap((spec) => spec.chapters),
  });
}

export interface ChapterRunContext {
  /** 本章预算上限（已按章切分）；未传 limits 时不限制。 */
  limit?: DirectorLimits;
  signal?: AbortSignal;
}

export interface ChapterRunOutput {
  result: DirectorRunResult;
  artifacts?: ArtifactRef[];
}

export interface ChapterParallelOptions {
  chapters: readonly ChapterSplit[];
  runChapter: (chapter: ChapterSplit, context: ChapterRunContext) => Promise<ChapterRunOutput>;
  /** 默认 2；上限仍由调用方控制。 */
  concurrency?: number;
  /** 总预算；缺省不额外限制（仍受 runtime 自身 limits 约束）。 */
  limits?: DirectorLimits;
  signal?: AbortSignal;
  /** true 时首个失败后不再启动新章节。 */
  failFast?: boolean;
}

export interface ChapterParallelChapterResult {
  chapter: ChapterSplit;
  ok: boolean;
  result: DirectorRunResult | null;
  artifacts: ArtifactRef[];
  /** 成功时不出现；失败为错误信息，未启动为 "skipped"。 */
  error?: string;
}

export interface ChapterParallelResult {
  chapters: ChapterParallelChapterResult[];
  ok: boolean;
  mergedBudget: DirectorBudget;
  concurrency: number;
}

const SKIPPED = "skipped";

export async function runChaptersParallel(
  options: ChapterParallelOptions,
): Promise<ChapterParallelResult> {
  const ordered = [...options.chapters].sort((left, right) => left.index - right.index);
  if (ordered.length === 0) {
    return { chapters: [], ok: true, mergedBudget: emptyBudget(), concurrency: 0 };
  }
  const concurrency = Math.max(1, Math.min(options.concurrency ?? CHAPTER_PARALLEL_CONCURRENCY, ordered.length));
  const perChapterLimits = options.limits
    ? splitChapterLimits(options.limits, ordered.length)
    : ordered.map(() => undefined);

  const results: Array<ChapterParallelChapterResult | undefined> = new Array(ordered.length);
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
        const chapterLimit = perChapterLimits[position];
        const output = await options.runChapter(chapter, {
          ...(chapterLimit ? { limit: chapterLimit } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        results[position] = {
          chapter,
          ok: true,
          result: output.result,
          artifacts: output.artifacts ?? [],
        };
      } catch (error) {
        results[position] = {
          chapter,
          ok: false,
          result: null,
          artifacts: [],
          error: error instanceof Error ? error.message : String(error),
        };
        if (options.failFast) stop = true;
      }
    }
  };

  await Promise.all(
    Array.from({ length: concurrency }, () => worker()),
  );

  const chapters: ChapterParallelChapterResult[] = ordered.map((chapter, position) => {
    const recorded = results[position];
    if (recorded) return recorded;
    return {
      chapter,
      ok: false,
      result: null,
      artifacts: [],
      error: SKIPPED,
    };
  });

  const mergedBudget = mergeChapterBudgets(
    chapters.flatMap((chapter) => (chapter.ok && chapter.result ? [chapter.result.budget] : [])),
  );

  return {
    chapters,
    ok: chapters.every((chapter) => chapter.ok),
    mergedBudget,
    concurrency,
  };
}
