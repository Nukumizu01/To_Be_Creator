import assert from "node:assert/strict";
import { test } from "node:test";

import { buildChapters, buildShots, chapterIdAt, shotAt } from "../src/chapters";
import type { CutPoint } from "../src/shots";

function cut(index: number, timeMs: number): CutPoint {
  return { index, timeMs, similarity: 0.2, diff: 0.4 };
}

test("切镜 → 镜头：首尾相接、覆盖全片、id 连续", () => {
  const shots = buildShots([cut(6, 1000), cut(12, 2000)], { durationMs: 3000, sampleFps: 6 });
  assert.equal(shots.length, 3);
  assert.equal(shots[0]?.startMs, 0);
  assert.equal(shots[0]?.endMs, 1000);
  assert.equal(shots[2]?.endMs, 3000);
  assert.deepEqual(
    shots.map((shot) => shot.id),
    ["sh001", "sh002", "sh003"],
  );
  for (let i = 1; i < shots.length; i += 1) {
    assert.equal(shots[i]?.startMs, shots[i - 1]?.endMs);
  }
});

test("章：90s 一切，边界上的问题不会落到不存在的章", () => {
  assert.equal(chapterIdAt(0), "ch01");
  assert.equal(chapterIdAt(89_999), "ch01");
  assert.equal(chapterIdAt(90_000), "ch02");

  const shots = buildShots([cut(60, 90_000)], { durationMs: 180_000, sampleFps: 6 });
  const chapters = buildChapters(shots, 180_000);
  assert.deepEqual(
    chapters.map((chapter) => chapter.id),
    ["ch01", "ch02"],
  );
});

test("shotAt：任意 timeMs 都能定位到镜头（含边界与越界）", () => {
  const shots = buildShots([cut(6, 1000)], { durationMs: 2000, sampleFps: 6 });
  assert.equal(shotAt(shots, 0).id, "sh001");
  assert.equal(shotAt(shots, 999).id, "sh001");
  assert.equal(shotAt(shots, 1000).id, "sh002");
  assert.equal(shotAt(shots, 1999).id, "sh002");
  assert.equal(shotAt(shots, 99_999).id, "sh002");
  assert.equal(shotAt(shots, -5).id, "sh001");
});
