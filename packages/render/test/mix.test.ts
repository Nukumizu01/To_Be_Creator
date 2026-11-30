import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { specToProps } from "../src/adapters/fromSpec";
import type { AssetResolver } from "../src/assets";
import { duckingExpression, speechIntervals } from "../src/pipeline/mix";
import { applyM1DemoSubstitution } from "../scripts/m1-fixture";

const fixture = new URL("../../spec/fixtures/valid/spec-1ch-60s.json", import.meta.url);
const spec = applyM1DemoSubstitution(parseSpec(JSON.parse(readFileSync(fixture, "utf8")))).spec;
const assets: AssetResolver = (assetId) => ({ src: `assets/${assetId.slice(7, 15)}.wav` });
const props = specToProps(spec, spec.chapters[0]!, {
  maxFrames: 450,
  assets,
});

test("人声区间：来自词流，单位是秒，按帧合并", () => {
  const intervals = speechIntervals([props]);
  assert.ok(intervals.length > 0);
  assert.equal(intervals[0]!.startSeconds, 0);

  const sorted = [...intervals].sort((a, b) => a.startSeconds - b.startSeconds);
  assert.deepEqual(intervals, sorted);

  for (const [index, interval] of intervals.entries()) {
    assert.ok(interval.endSeconds > interval.startSeconds);
    assert.ok(interval.startSeconds >= 0);
    if (index > 0) {
      const previous = intervals[index - 1]!;
      assert.ok(interval.startSeconds > previous.endSeconds, "区间必须严格不重叠");
    }
  }

  const lastWord = props.shots.flatMap((shot) =>
    shot.words.map((word) => ({
      start: (shot.from + word.f + word.n) / props.fps,
    })),
  ).at(-1)!;
  const last = intervals.at(-1)!;
  assert.ok(Math.abs(last.endSeconds - lastWord.start) < 1e-9);
});

test("ducking 表达式是 between(t,起,止) 的并集，不含写死秒数", () => {
  const intervals = speechIntervals([props]);
  const expression = duckingExpression(intervals);
  assert.ok(expression.startsWith("between(t,0.000000,"));
  assert.equal((expression.match(/between\(/g) ?? []).length, intervals.length);
  assert.ok(!/between\(t,0\.000000,0\.000000\)/.test(expression));
});

test("两章时区间整体后移，不重置", () => {
  const second = specToProps(spec, spec.chapters[0]!, {
    maxFrames: 450,
    assets,
  });
  const single = speechIntervals([props]);
  const doubled = speechIntervals([props, second]);
  const shifted = doubled.filter((interval) => interval.startSeconds >= props.durationInFrames / props.fps);
  assert.ok(shifted.length > 0);
  assert.ok(shifted[0]!.startSeconds >= props.durationInFrames / props.fps);
  assert.equal(doubled[0]!.startSeconds, single[0]!.startSeconds);
});
