import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec, type VideoSpec } from "@video/spec";
import { JobStore, splitChapterSpecs } from "@video/worker";
import {
  DEFAULT_DIRECTOR_LIMITS,
  ChapterEnqueueError,
  QueueRenderTool,
  planChapterEnqueue,
  renderDedupeKey,
} from "../src/index.js";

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

function clone(spec: VideoSpec): VideoSpec {
  return JSON.parse(JSON.stringify(spec)) as VideoSpec;
}

test("chapter.enqueue：章节元数据、帧数与 dedupe key", () => {
  const spec = fixtureSpec();
  const plan = planChapterEnqueue(spec, { scale: 1, limits: DEFAULT_DIRECTOR_LIMITS });

  assert.equal(plan.chapterCount, spec.chapters.length);
  assert.equal(plan.totalShots, spec.chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0));
  assert.equal(plan.fps, 30);
  assert.ok(plan.totalFrames > 0);
  assert.equal(plan.baseDedupeKey, renderDedupeKey(spec, 1));
  for (const [index, chapter] of plan.chapters.entries()) {
    assert.equal(chapter.chapterId, spec.chapters[index]!.id);
    assert.equal(chapter.index, index);
    assert.equal(chapter.shotCount, spec.chapters[index]!.shots.length);
    assert.ok(chapter.durationFrames > 0);
    assert.ok(chapter.maxRenderFrames !== null);
    assert.ok(chapter.durationFrames <= chapter.maxRenderFrames!);
    assert.equal(chapter.dedupeKey, `${plan.baseDedupeKey}|${chapter.chapterId}`);
  }
});

test("chapter.enqueue：与 worker splitChapterSpecs 的 dedupe key 一一对齐", () => {
  const spec = fixtureSpec();
  const plan = planChapterEnqueue(spec, { scale: 0.5 });
  const workerPlans = splitChapterSpecs(spec, plan.baseDedupeKey);

  assert.deepEqual(
    workerPlans.map((chapter) => chapter.dedupeKey),
    plan.chapters.map((chapter) => chapter.dedupeKey),
  );
  assert.deepEqual(
    workerPlans.map((chapter) => chapter.spec.chapters[0]!.id),
    plan.chapters.map((chapter) => chapter.chapterId),
  );
});

test("chapter.enqueue：章节预算不足与非法 scale 显式失败", () => {
  const spec = fixtureSpec();
  assert.throws(
    () => planChapterEnqueue(spec, { scale: 1, limits: { ...DEFAULT_DIRECTOR_LIMITS, maxRenderFrames: 3 } }),
    (error: unknown) =>
      error instanceof ChapterEnqueueError &&
      error.code === "CHAPTER_BUDGET_EXCEEDED" &&
      /超过本章预算/u.test(error.message),
  );

  for (const scale of [0, -1, 1.2]) {
    assert.throws(
      () => planChapterEnqueue(spec, { scale }),
      (error: unknown) => error instanceof ChapterEnqueueError && error.code === "CHAPTER_SCALE_INVALID",
    );
  }
});

test("chapter.enqueue：章节 id 重复被拒绝", () => {
  const duplicateChapter = clone(fixtureSpec());
  duplicateChapter.chapters[1]!.id = duplicateChapter.chapters[0]!.id;
  assert.throws(
    () => planChapterEnqueue(duplicateChapter, { scale: 1 }),
    (error: unknown) =>
      error instanceof ChapterEnqueueError &&
      error.code === "CHAPTER_SPEC_INVALID" &&
      /章节 id 重复/u.test(error.message),
  );
});

test("chapter.enqueue：QueueRenderTool 入队返回章节元数据并去重", async () => {
  const spec = fixtureSpec();
  const store = new JobStore(":memory:");
  try {
    const tool = new QueueRenderTool({ store, limits: DEFAULT_DIRECTOR_LIMITS });
    const first = await tool.enqueue({ spec, scale: 1, threadId: "thread_chapter" });
    assert.equal(first.chapterCount, spec.chapters.length);
    assert.deepEqual(
      first.chapters?.map((chapter) => chapter.chapterId),
      spec.chapters.map((chapter) => chapter.id),
    );

    const job = store.get(first.jobId);
    assert.ok(job);
    assert.equal(job!.dedupe_key, renderDedupeKey(spec, 1));
    assert.equal(job!.thread_id, "thread_chapter");

    const second = await tool.enqueue({ spec, scale: 1, threadId: "thread_chapter" });
    assert.equal(second.jobId, first.jobId, "同 spec/revision/scale 必须命中同一 job");
    assert.equal(store.list().length, 1);
  } finally {
    store.close();
  }
});
