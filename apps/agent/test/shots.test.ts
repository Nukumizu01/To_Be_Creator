import assert from "node:assert/strict";
import test from "node:test";
import type { Word } from "@video/spec";
import { finalizeShots, shotDurationMs, type ShotDraft } from "../src/index.js";

const SAMPLE_RATE = 32_000;

function words(count: number, samplesPerWord: number): Word[] {
  return Array.from({ length: count }, (_, index) => ({
    t: "字",
    segId: `s${String(Math.floor(index / 10) + 1).padStart(3, "0")}`,
    startSample: index * samplesPerWord,
    endSample: (index + 1) * samplesPerWord,
    score: 0.9,
    estimated: false,
  }));
}

function draft(patch: Partial<ShotDraft> & Pick<ShotDraft, "fromWord" | "toWord">): ShotDraft {
  return { recipe: "keyword", title: "镜", ...patch };
}

test("模型留缺口：首镜 0、相邻 +1、末镜覆盖尾字", () => {
  const w = words(100, 6_400);
  const result = finalizeShots(
    [draft({ fromWord: 0, toWord: 10 }), draft({ fromWord: 20, toWord: 30 })],
    w,
    SAMPLE_RATE,
    100 * 6_400,
  );

  assert.equal(result.shots[0]!.fromWord, 0);
  assert.equal(result.shots.at(-1)!.toWord, 99);
  for (let i = 1; i < result.shots.length; i += 1) {
    assert.equal(result.shots[i]!.fromWord, result.shots[i - 1]!.toWord + 1);
  }
});

test("<0.8s 镜头合并，不产生短镜", () => {
  const w = words(100, 1_600); // 每字 50ms
  const result = finalizeShots(
    [draft({ fromWord: 0, toWord: 2 }), draft({ fromWord: 3, toWord: 99 })],
    w,
    SAMPLE_RATE,
    100 * 1_600,
  );

  assert.equal(result.shots.length, 1);
  assert.equal(result.shots[0]!.fromWord, 0);
  assert.equal(result.shots[0]!.toWord, 99);
  assert.ok(result.warnings.some((warning) => warning.includes("merged short shot")));
});

test(">8s 镜头在字边界拆开，且每镜仍满足下限", () => {
  const w = words(200, 3_200); // 每字 100ms，共 20s
  const total = 200 * 3_200;
  const result = finalizeShots(
    [draft({ fromWord: 0, toWord: 199 })],
    w,
    SAMPLE_RATE,
    total,
  );

  assert.ok(result.shots.length >= 3);
  assert.equal(result.shots[0]!.fromWord, 0);
  assert.equal(result.shots.at(-1)!.toWord, 199);
  for (const shot of result.shots) {
    const duration = shotDurationMs(w, shot.fromWord, shot.toWord, SAMPLE_RATE, total);
    assert.ok(duration <= 8_000, `shot ${shot.id} ${duration}ms > 8000ms`);
    assert.ok(duration >= 800, `shot ${shot.id} ${duration}ms < 800ms`);
  }
});

test("cue.atWord 是章内绝对下标：归位到包含它的镜头，越界丢弃并记录", () => {
  const w = words(100, 6_400);
  const result = finalizeShots(
    [
      draft({
        fromWord: 0,
        toWord: 49,
        cues: [
          { atWord: 10, action: "highlight" },
          { atWord: 60, action: "emphasize" },
          { atWord: 120, action: "zoom" },
        ],
      }),
      draft({ fromWord: 50, toWord: 99 }),
    ],
    w,
    SAMPLE_RATE,
    100 * 6_400,
  );

  const shot10 = result.shots.find((shot) => shot.fromWord <= 10 && shot.toWord >= 10)!;
  const shot60 = result.shots.find((shot) => shot.fromWord <= 60 && shot.toWord >= 60)!;
  assert.deepEqual(shot10.cues, [{ atWord: 10, action: "highlight" }]);
  assert.deepEqual(shot60.cues, [{ atWord: 60, action: "emphasize" }]);
  assert.ok(result.droppedCues.some((message) => message.includes("atWord=120")));
});

test("口播卡点允许 12s，但仍会在字边界拆分超长镜头", () => {
  const w = words(100, 4_800); // 每字 150ms，共 15s
  const total = 100 * 4_800;
  const result = finalizeShots(
    [draft({ fromWord: 0, toWord: 99, recipe: "talking-card" })],
    w,
    SAMPLE_RATE,
    total,
  );

  assert.ok(result.shots.length >= 2);
  for (const shot of result.shots) {
    const duration = shotDurationMs(w, shot.fromWord, shot.toWord, SAMPLE_RATE, total);
    assert.ok(duration <= 12_000);
  }
});
