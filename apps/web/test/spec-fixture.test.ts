import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChapter, buildSpec, frameAt, SAMPLE_RATE, VOICES } from "../src/lib/api/fixtures.ts";

const size = { width: 1080, height: 1920, fps: 30 };

test("镜头帧号闭合：Σ 帧 == 总采样点折算帧", () => {
  const chapter = buildChapter(size, VOICES[0]!);
  const last = chapter.shots.at(-1)!;
  const endFrame = last.startFrame + last.durationInFrames;
  const totalSamples = chapter.segments.at(-1)!.endSample;
  assert.equal(endFrame, frameAt(totalSamples, size.fps, SAMPLE_RATE));
  assert.equal(chapter.shots[0]!.startFrame, 0);
});

test("相邻镜头首尾相接，不留缝也不重叠", () => {
  const chapter = buildChapter(size, VOICES[0]!);
  for (let index = 1; index < chapter.shots.length; index += 1) {
    const previous = chapter.shots[index - 1]!;
    const current = chapter.shots[index]!;
    assert.equal(current.startFrame, previous.startFrame + previous.durationInFrames);
    assert.equal(current.fromWord, previous.toWord + 1);
  }
});

test("词流按顺序覆盖整条音频，采样点连续", () => {
  const chapter = buildChapter(size, VOICES[0]!);
  let cursor = 0;
  for (const word of chapter.words) {
    assert.equal(word.startSample, cursor);
    assert.ok(word.endSample > word.startSample);
    cursor = word.endSample;
  }
  assert.equal(cursor, chapter.segments.at(-1)!.endSample);
});

test("两个画幅共享同一套时间，只有像素不同", () => {
  const portrait = buildSpec({ id: "sp_check01", title: "竖屏", ratio: "9:16", voice: VOICES[0]! });
  const wide = buildSpec({ id: "sp_check02", title: "横屏", ratio: "16:9", voice: VOICES[0]! });
  const portraitShots = portrait.chapters[0]!.shots;
  const wideShots = wide.chapters[0]!.shots;
  assert.equal(portraitShots.length, wideShots.length);
  for (let index = 0; index < portraitShots.length; index += 1) {
    assert.equal(portraitShots[index]!.startFrame, wideShots[index]!.startFrame);
    assert.equal(portraitShots[index]!.durationInFrames, wideShots[index]!.durationInFrames);
  }
  assert.equal(portrait.size.width, 1080);
  assert.equal(wide.size.width, 1920);
});
