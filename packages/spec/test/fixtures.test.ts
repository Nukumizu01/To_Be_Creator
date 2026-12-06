import assert from "node:assert/strict";
import { test } from "node:test";

import {
  contentHash,
  parseSpec,
  roundDiv,
  sampleToFrame,
  spokenText,
  summarizeSpec,
  videoTotalFrames,
  type Chapter,
  type VideoSpec,
} from "../src/index.js";
import { listValid, loadValid, reverseKeyOrder } from "./helpers.js";

const EXPECTED: Record<string, { durationMs: number; chapters: number; totalFrames: number }> = {
  "spec-1ch-60s.json": { durationMs: 60_000, chapters: 1, totalFrames: 1800 },
  "spec-3ch-3min.json": { durationMs: 180_000, chapters: 3, totalFrames: 5400 },
  "spec-8ch-10min.json": { durationMs: 600_000, chapters: 8, totalFrames: 18_000 },
  "spec-scene-60s.json": { durationMs: 60_000, chapters: 1, totalFrames: 1800 },
};

function totalSamples(chapter: Chapter): number {
  return chapter.script.segments.reduce(
    (sum, segment) => sum + (segment.endSample - segment.startSample) + segment.pauseSamples,
    0,
  );
}

function shotFrameSum(chapter: Chapter): number {
  return chapter.shots.reduce((sum, shot) => sum + shot.durationInFrames, 0);
}

for (const file of listValid()) {
  test(`合法 fixture：${file} 能解析，且五条恒等式手工重算全绿`, () => {
    const raw = loadValid(file);
    const spec: VideoSpec = parseSpec(raw);
    const expected = EXPECTED[file];
    assert.ok(expected, `未登记期望值的 fixture：${file}`);

    assert.equal(spec.schemaVersion, "0.4.0");
    assert.equal(spec.status, "timed");
    assert.equal(spec.chapters.length, expected.chapters);

    const summary = summarizeSpec(spec);
    assert.equal(summary.durationMs, expected.durationMs);
    assert.equal(summary.totalFrames, expected.totalFrames);
    assert.equal(videoTotalFrames(spec), expected.totalFrames);

    for (const chapter of spec.chapters) {
      const { sampleRate, durationSamples } = chapter.measurement.asset;
      const words = chapter.measurement.words;
      const shots = chapter.shots;

      /* 恒等式 1：Σ(段 + 停顿) == 整轨（手工重算，不复用校验器） */
      assert.equal(totalSamples(chapter), durationSamples, `${chapter.id} 拼接账本不闭合`);
      assert.equal(chapter.script.segments[0]!.startSample, 0);
      assert.equal(chapter.script.segments.at(-1)!.endSample, durationSamples);
      assert.equal(chapter.script.segments.at(-1)!.pauseSamples, 0);

      /* 恒等式 2：词流单调、首字 0、末字到结尾 */
      assert.equal(words[0]!.startSample, 0);
      assert.equal(words.at(-1)!.endSample, durationSamples);
      for (let i = 1; i < words.length; i += 1) {
        assert.ok(
          words[i]!.startSample >= words[i - 1]!.endSample,
          `${chapter.id} 第 ${i} 个字与上一个字重叠`,
        );
      }
      for (let i = 0; i < words.length; i += 1) {
        assert.ok(words[i]!.endSample > words[i]!.startSample, `${chapter.id} 第 ${i} 个字零长度`);
      }

      /* 恒等式 3：Σ帧 == round(总毫秒 × fps / 1000) */
      const fps = spec.size.fps;
      assert.equal(
        shotFrameSum(chapter),
        roundDiv(durationSamples * fps, sampleRate),
        `${chapter.id} 帧级不闭合`,
      );
      /* 与 design §9.3 的浮点公式对照（只做测试断言，不参与业务计算） */
      const designFormulaFrames = Math.round((((durationSamples * 1000) / sampleRate) * fps) / 1000);
      assert.equal(sampleToFrame(durationSamples, sampleRate, fps), designFormulaFrames);

      /* 恒等式 4：相邻镜头无缝 */
      assert.equal(shots[0]!.startFrame, 0);
      for (let i = 1; i < shots.length; i += 1) {
        assert.equal(shots[i]!.startFrame, shots[i - 1]!.startFrame + shots[i - 1]!.durationInFrames);
      }

      /* 恒等式 5：每个镜头起点 = 它 fromWord 那个字的起始帧 */
      for (const shot of shots) {
        assert.equal(shot.startFrame, sampleToFrame(words[shot.fromWord]!.startSample, sampleRate, fps));
      }

      /* 章节覆盖完整：镜头词区间首尾相接、覆盖全部字 */
      assert.equal(shots[0]!.fromWord, 0);
      assert.equal(shots.at(-1)!.toWord, words.length - 1);
      for (let i = 1; i < shots.length; i += 1) {
        assert.equal(shots[i]!.fromWord, shots[i - 1]!.toWord + 1);
      }

      /* 词流文本 = 段的朗读文本（标点不参与对齐） */
      for (const segment of chapter.script.segments) {
        const text = words
          .filter((word) => word.segId === segment.id)
          .map((word) => word.t)
          .join("");
        assert.equal(text, spokenText(segment.text), `${chapter.id}/${segment.id} 词流文本错位`);
      }
    }

    /* 解析幂等：parse(parse(x)) 深等于 parse(x) */
    assert.deepStrictEqual(parseSpec(spec), spec);

    /* 无默认值注入：parse 不偷偷改内容 */
    assert.deepStrictEqual(spec, raw);
  });

  test(`合法 fixture：${file} 的 hash 与键序无关且可复现`, () => {
    const raw = loadValid(file);
    const spec = parseSpec(raw);

    assert.equal(contentHash(spec), contentHash(parseSpec(raw)));
    assert.equal(contentHash(spec), contentHash(reverseKeyOrder(spec)));
  });
}

test("fixtures：四个合法样本覆盖 60s / 3min / 10min / Scene 四档", () => {
  const files = listValid();
  assert.deepEqual(files, [
    "spec-1ch-60s.json",
    "spec-3ch-3min.json",
    "spec-8ch-10min.json",
    "spec-scene-60s.json",
  ]);
});

test("fixtures：Scene 样本覆盖 M1 全部 6 个 block，且每镜都有非文字层", () => {
  const spec = parseSpec(loadValid("spec-scene-60s.json"));
  const archetypes = new Set(
    spec.chapters.flatMap((chapter) => chapter.shots.map((shot) => shot.scene?.archetype)),
  );
  assert.deepEqual([...archetypes].sort(), [
    "data-chart",
    "hero-statement",
    "list-reveal",
    "split-compare",
    "stat-slam",
    "title-card",
  ]);

  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      assert.ok(shot.scene, `${shot.id} 缺 scene`);
      assert.ok(shot.scene.layers.some((layer) => layer.kind !== "text"), `${shot.id} 是纯文字`);
      assert.ok(shot.intent && shot.visualClaim && shot.textRole && shot.beatType);
      for (const layer of shot.scene.layers) {
        assert.equal("atFrame" in layer.motion, false, `${shot.id}/${layer.id} 写入了 atFrame`);
        if (layer.motion.atWord !== undefined) {
          assert.ok(layer.motion.atWord >= shot.fromWord && layer.motion.atWord <= shot.toWord);
        }
      }
    }
  }
});

test("fixtures：无 scene 的旧样本仍然合法（0.3 形态向后兼容）", () => {
  const spec = parseSpec(loadValid("spec-1ch-60s.json"));
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      assert.equal(shot.scene, undefined);
    }
  }
});

test("fixtures：10 分钟样本的镜头数仍在预算内（≤240）", () => {
  const spec = parseSpec(loadValid("spec-8ch-10min.json"));
  const shots = spec.chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0);
  assert.ok(shots > 0 && shots <= 240, `镜头数 ${shots} 超出预算`);
  assert.ok(spec.chapters.length <= 10);
});
