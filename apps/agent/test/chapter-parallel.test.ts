import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec, type VideoSpec } from "@video/spec";
import {
  mergeChapterBudgets,
  mergeChapterSpecs,
  runChaptersParallel,
  splitChapterLimits,
  splitSpecChapters,
  type ChapterSplit,
} from "../src/index.js";
import type { DirectorBudget, DirectorLimits, DirectorRunResult } from "../src/director/types.js";

function fixtureSpec(): VideoSpec {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-3ch-3min.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

function budget(steps: number, startedAtMs = 0): DirectorBudget {
  return {
    steps,
    toolCalls: steps,
    llmCalls: 0,
    ttsSeconds: 0,
    renderFrames: 0,
    fixes: 0,
    startedAtMs,
    legacy: { renders: 0, fixes: 0, turns: 0, ttsCalls: 0, llmCalls: 0 },
  };
}

function fakeResult(id: string, value: DirectorBudget): DirectorRunResult {
  return {
    runId: `run_${id}`,
    projectId: "p_test",
    status: "unrecoverable",
    stopReason: "unrecoverable",
    plan: null,
    budget: value,
    trace: [],
    lastResult: null,
    checkpointFile: "",
    finalSummary: null,
    warnings: [],
  };
}

function chapters(count: number): ChapterSplit[] {
  return Array.from({ length: count }, (_, index) => ({
    chapterId: `ch${String(index + 1).padStart(2, "0")}`,
    index,
    title: `第 ${index + 1} 章`,
    userInput: `只处理第 ${index + 1} 章`,
    shotIds: [`sh${String(index + 1).padStart(2, "0")}`],
  }));
}

test("chapter.split：按 Spec 章节切出稳定顺序与章节级输入", () => {
  const spec = fixtureSpec();
  const splits = splitSpecChapters(spec);
  assert.equal(splits.length, spec.chapters.length);
  assert.deepEqual(
    splits.map((split) => split.index),
    splits.map((_, index) => index),
  );
  assert.deepEqual(
    splits.map((split) => split.chapterId),
    spec.chapters.map((chapter) => chapter.id),
  );
  for (const [index, split] of splits.entries()) {
    const chapter = spec.chapters[index]!;
    assert.equal(split.title, chapter.title);
    assert.deepEqual(split.shotIds, chapter.shots.map((shot) => shot.id));
    assert.match(split.userInput, new RegExp(`《${chapter.title}》`, "u"));
    assert.match(split.userInput, /只处理本章/u);
  }
});

test("chapter.limits：按章切分预算，总量不超总预算，墙钟不切", () => {
  const limits: DirectorLimits = {
    maxSteps: 10,
    maxToolCalls: 7,
    maxLlmCalls: 9,
    maxTtsSeconds: 5,
    maxRenderFrames: 11,
    maxFixes: 4,
    maxWallTimeMin: 30,
  };
  const per = splitChapterLimits(limits, 3);
  assert.deepEqual(
    per.map((item) => item.maxSteps),
    [4, 3, 3],
  );
  assert.deepEqual(
    per.map((item) => item.maxToolCalls),
    [3, 2, 2],
  );
  assert.deepEqual(
    per.map((item) => item.maxWallTimeMin),
    [30, 30, 30],
  );
  const sum = (key: keyof DirectorLimits) => per.reduce((total, item) => total + item[key], 0);
  assert.ok(sum("maxSteps") <= limits.maxSteps);
  assert.ok(sum("maxToolCalls") <= limits.maxToolCalls);
  assert.ok(sum("maxRenderFrames") <= limits.maxRenderFrames);
  assert.throws(() => splitChapterLimits(limits, 0), /chapterCount/u);
});

test("chapter.budget：合并为 sum，startedAt 取最早", () => {
  const merged = mergeChapterBudgets([budget(2, 500), budget(3, 100), budget(4, 900)]);
  assert.equal(merged.steps, 9);
  assert.equal(merged.toolCalls, 9);
  assert.equal(merged.startedAtMs, 100);
  const empty = mergeChapterBudgets([]);
  assert.equal(empty.steps, 0);
  assert.equal(empty.startedAtMs, 0);
});

test("chapter.merge：单章 spec 合并回多章，revision+1 且可重新 parse", () => {
  const spec = fixtureSpec();
  const single = spec.chapters.map((chapter) =>
    parseSpec({ ...spec, revision: 1, chapters: [chapter] }),
  );
  const merged = mergeChapterSpecs(single);
  assert.deepEqual(
    merged.chapters.map((chapter) => chapter.id),
    spec.chapters.map((chapter) => chapter.id),
  );
  assert.equal(merged.revision, 2);
  assert.equal(merged.size.width, spec.size.width);
  assert.equal(merged.chapters.length, 3);
  assert.doesNotThrow(() => parseSpec(merged));

  const mismatched = { ...single[1]!, size: { ...single[1]!.size, width: single[1]!.size.width + 2 } };
  assert.throws(() => mergeChapterSpecs([single[0]!, mismatched]), /不一致/u);
  assert.throws(() => mergeChapterSpecs([]), /至少需要一章/u);
});

test("chapter.run：并发 ≤ 2，结果按 index 排序，预算合并", async () => {
  const list = chapters(5);
  let active = 0;
  let maxActive = 0;
  const seen: ChapterSplit[] = [];
  const limits: DirectorLimits = {
    maxSteps: 10,
    maxToolCalls: 10,
    maxLlmCalls: 10,
    maxTtsSeconds: 10,
    maxRenderFrames: 10,
    maxFixes: 10,
    maxWallTimeMin: 10,
  };
  const seenLimits: Array<number | undefined> = [];

  const report = await runChaptersParallel({
    chapters: list,
    limits,
    runChapter: async (chapter, context) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      seen.push(chapter);
      seenLimits.push(context.limit?.maxSteps);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return {
        result: fakeResult(chapter.chapterId, budget(chapter.index + 1)),
        artifacts: [
          {
            kind: "spec",
            revision: 1,
            hash: `sha256:${String(chapter.index).padStart(64, "0")}`,
            status: "active",
            parentRevision: null,
            toolCallId: `tc_${chapter.index}`,
            createdAt: "1970-01-01T00:00:00.000Z",
            summary: chapter.chapterId,
            path: `chapters/${chapter.chapterId}.json`,
          },
        ],
      };
    },
  });

  assert.equal(maxActive, 2, "默认并发 2");
  assert.equal(report.concurrency, 2);
  assert.equal(report.ok, true);
  assert.deepEqual(
    report.chapters.map((chapter) => chapter.chapter.index),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    seen.map((chapter) => chapter.chapterId).sort(),
    list.map((chapter) => chapter.chapterId).sort(),
  );
  assert.equal(report.mergedBudget.steps, 1 + 2 + 3 + 4 + 5);
  assert.ok(report.chapters.every((chapter) => chapter.artifacts.length === 1));
  assert.deepEqual(seenLimits.sort(), [2, 2, 2, 2, 2]);
});

test("chapter.run：失败隔离，failFast 时后续章节 skipped", async () => {
  const list = chapters(3);
  const tolerant = await runChaptersParallel({
    chapters: list,
    concurrency: 1,
    runChapter: async (chapter) => {
      if (chapter.index === 1) throw new Error("boom");
      return { result: fakeResult(chapter.chapterId, budget(1)) };
    },
  });
  assert.equal(tolerant.ok, false);
  assert.equal(tolerant.chapters[1]?.ok, false);
  assert.equal(tolerant.chapters[1]?.error, "boom");
  assert.equal(tolerant.chapters[2]?.ok, true);

  const strict = await runChaptersParallel({
    chapters: list,
    concurrency: 1,
    failFast: true,
    runChapter: async (chapter) => {
      if (chapter.index === 1) throw new Error("boom");
      return { result: fakeResult(chapter.chapterId, budget(1)) };
    },
  });
  assert.equal(strict.ok, false);
  assert.equal(strict.chapters[1]?.error, "boom");
  assert.equal(strict.chapters[2]?.error, "skipped");
  assert.equal(strict.mergedBudget.steps, 1);
});
