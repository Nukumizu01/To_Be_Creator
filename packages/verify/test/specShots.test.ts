import assert from "node:assert/strict";
import { test } from "node:test";
import type { VideoSpec } from "@video/spec";

import { buildShotsFromSpec } from "../src/chapters";

const spec = {
  size: { width: 1080, height: 1920, fps: 30 },
  chapters: [
    {
      id: "ch01",
      shots: [
        { id: "sh01", startFrame: 0, durationInFrames: 60 },
        { id: "sh02", startFrame: 60, durationInFrames: 30 },
      ],
    },
    {
      id: "ch02",
      shots: [{ id: "sh03", startFrame: 0, durationInFrames: 45 }],
    },
  ],
} as unknown as VideoSpec;

test("buildShotsFromSpec：按 Spec 的帧号切镜，不反推像素切点", () => {
  const { shots, chapters } = buildShotsFromSpec(spec);
  assert.deepEqual(
    shots.map((shot) => ({ id: shot.id, startMs: shot.startMs, endMs: shot.endMs })),
    [
      { id: "sh01", startMs: 0, endMs: 2000 },
      { id: "sh02", startMs: 2000, endMs: 3000 },
      { id: "sh03", startMs: 3000, endMs: 4500 },
    ],
  );
  assert.deepEqual(
    chapters.map((chapter) => ({ id: chapter.id, startMs: chapter.startMs, endMs: chapter.endMs })),
    [
      { id: "ch01", startMs: 0, endMs: 3000 },
      { id: "ch02", startMs: 3000, endMs: 4500 },
    ],
  );
  assert.deepEqual(chapters[0]!.shotIds, ["sh01", "sh02"]);
});

test("buildShotsFromSpec：保留 Spec 的 shotId / chapterId，供 Issue 定位", () => {
  const { shots } = buildShotsFromSpec(spec);
  assert.equal(shots[1]!.chapterId, "ch01");
  assert.equal(shots[2]!.chapterId, "ch02");
});
