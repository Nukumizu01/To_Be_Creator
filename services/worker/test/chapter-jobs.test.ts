import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseSpec, type VideoSpec } from "@video/spec";
import {
  mergeChapterResults,
  mergeChapterTimelines,
  renderChapteredJob,
  runChapterQueue,
  splitChapterSpecs,
  type ChapterJobSpec,
} from "../src/index.ts";
import type { JobResult, JobRow } from "../src/jobs.ts";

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

function fakeResult(id: string, durationSamples = 100, startSample = 0): JobResult {
  return {
    mp4: `out/${id}.mp4`,
    manifest: `out/${id}.json`,
    timeline: [{ shotId: `${id}-sh01`, startSample, endSample: startSample + durationSamples }],
    width: 1080,
    height: 1920,
    fps: 30,
    durationSamples,
    elapsedMs: 10,
  };
}

function chapters(count: number): ChapterJobSpec[] {
  const spec = fixtureSpec();
  return Array.from({ length: count }, (_, index) => ({
    chapterId: `ch0${index + 1}`,
    index,
    chapterCount: count,
    spec,
    dedupeKey: `k|ch0${index + 1}`,
  }));
}

function jobOf(spec: VideoSpec): JobRow {
  return {
    id: "job_chapter",
    thread_id: "thread_test",
    kind: "render",
    spec_json: JSON.stringify(spec),
    status: "rendering",
    progress: 0,
    attempt: 1,
    max_attempts: 3,
    dedupe_key: "dedupe_chapter",
    available_at: 0,
    timeout_ms: null,
    result_json: null,
    error: null,
    created_at: 0,
    updated_at: 0,
    started_at: 0,
    finished_at: null,
    notified_at: null,
  };
}

test("chapter.split：多章 Spec 拆成单章 Spec，章节内容不变且 key 唯一", () => {
  const spec = fixtureSpec();
  const plans = splitChapterSpecs(spec, "thread_t|spec_r3");
  assert.equal(plans.length, spec.chapters.length);
  assert.equal(
    new Set(plans.map((plan) => plan.dedupeKey)).size,
    plans.length,
  );
  for (const [index, plan] of plans.entries()) {
    assert.equal(plan.index, index);
    assert.equal(plan.chapterCount, plans.length);
    assert.deepEqual(plan.spec.chapters, [spec.chapters[index]]);
    assert.equal(plan.spec.revision, spec.revision);
    assert.deepEqual(plan.spec.size, spec.size);
    assert.deepEqual(plan.spec.audio, spec.audio);
    assert.equal(plan.dedupeKey, `thread_t|spec_r3|${plan.chapterId}`);
  }
});

test("chapter.queue：默认并发 2，结果按 index 排序", async () => {
  const list = chapters(5);
  let active = 0;
  let maxActive = 0;
  const started: string[] = [];
  const queue = await runChapterQueue({
    chapters: list,
    render: async (chapter) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(chapter.chapterId);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return fakeResult(chapter.chapterId);
    },
  });

  assert.equal(maxActive, 2);
  assert.equal(queue.concurrency, 2);
  assert.equal(queue.ok, true);
  assert.deepEqual(
    queue.chapters.map((chapter) => chapter.index),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(started.sort(), list.map((chapter) => chapter.chapterId).sort());
  assert.ok(queue.elapsedMs >= 0);
});

test("chapter.queue：失败隔离与 failFast", async () => {
  const list = chapters(3);
  const tolerant = await runChapterQueue({
    chapters: list,
    concurrency: 1,
    render: async (chapter) => {
      if (chapter.index === 1) throw new Error("boom");
      return fakeResult(chapter.chapterId);
    },
  });
  assert.equal(tolerant.ok, false);
  assert.equal(tolerant.chapters[1]?.ok, false);
  assert.equal(tolerant.chapters[1]?.error, "boom");
  assert.equal(tolerant.chapters[2]?.ok, true);

  const strict = await runChapterQueue({
    chapters: list,
    concurrency: 1,
    failFast: true,
    render: async (chapter) => {
      if (chapter.index === 1) throw new Error("boom");
      return fakeResult(chapter.chapterId);
    },
  });
  assert.equal(strict.ok, false);
  assert.equal(strict.chapters[2]?.error, "skipped");
});

test("chapter.timeline：按累计 offset 展开", () => {
  const timeline = mergeChapterTimelines([
    { index: 1, result: fakeResult("ch02", 200, 0) },
    { index: 0, result: fakeResult("ch01", 100, 0) },
  ]);
  assert.deepEqual(timeline, [
    { shotId: "ch01-sh01", startSample: 0, endSample: 100 },
    { shotId: "ch02-sh01", startSample: 100, endSample: 300 },
  ]);
});

test("chapter.merge：校验失败与单章短路", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-worker-merge-"));
  try {
    await assert.rejects(
      mergeChapterResults(
        [
          { chapterId: "ch01", index: 0, ok: true, result: fakeResult("ch01") },
          {
            chapterId: "ch02",
            index: 1,
            ok: true,
            result: { ...fakeResult("ch02"), width: 1920 },
          },
        ],
        { name: "job", outDir: path.join(root, "bad") },
      ),
      /不一致/u,
    );
    await assert.rejects(
      mergeChapterResults(
        [{ chapterId: "ch01", index: 0, ok: false, result: null, error: "boom" }],
        { name: "job", outDir: path.join(root, "bad2") },
      ),
      /不能合并/u,
    );

    const merged = await mergeChapterResults(
      [{ chapterId: "ch01", index: 0, ok: true, result: fakeResult("ch01", 120) }],
      { name: "job", outDir: path.join(root, "one") },
    );
    assert.equal(merged.mp4, "out/ch01.mp4");
    assert.equal(merged.durationSamples, 120);
    assert.equal(merged.timeline.length, 1);
    assert.ok(existsSync(merged.manifest));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("chapter.render：单章 fast path 直接复用 renderChapter", async () => {
  const spec = fixtureSpec();
  const single = parseSpec({ ...spec, chapters: [spec.chapters[0]!] });
  let calls = 0;
  const result = await renderChapteredJob(jobOf(single), {
    renderChapter: async (_job, chapter) => {
      calls += 1;
      assert.equal(chapter.chapterId, single.chapters[0]!.id);
      return fakeResult(chapter.chapterId);
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.mp4, `out/${single.chapters[0]!.id}.mp4`);
});

test("chapter.render：多章失败在合并前汇总章节错误", async () => {
  const spec = fixtureSpec();
  await assert.rejects(
    renderChapteredJob(jobOf(spec), {
      renderChapter: async (_job, chapter) => {
        if (chapter.index === 1) throw new Error("chapter failed");
        return fakeResult(chapter.chapterId);
      },
    }),
    (error: unknown) =>
      error instanceof Error &&
      /章节渲染失败/u.test(error.message) &&
      /chapter failed/u.test(error.message),
  );
});
