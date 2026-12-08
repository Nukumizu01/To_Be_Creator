import assert from "node:assert/strict";
import { test } from "node:test";

import { SegmentSchema, roundDiv, type PauseKind } from "@video/spec";

import {
  PAUSE_TABLE,
  concatSegments,
  formatSegmentId,
  sumSegmentSamples,
  type ConcatInput,
} from "../src/index.js";

const SAMPLE_RATE = 32_000;

function pcmOf(length: number, seed: number): Int16Array {
  const samples = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    // 确定性、非零、在 int16 范围内；只用于验证搬运位置。
    samples[i] = ((seed * 131 + i * 17) % 2_000) - 1_000;
  }
  return samples;
}

const KINDS: readonly PauseKind[] = ["。", "！", "？", "；", "：", "，", "、", "none"];

test("55 段拼接：Σ(end-start+pause) === durationSamples，误差 0", () => {
  const inputs: ConcatInput[] = Array.from({ length: 55 }, (_, index) => ({
    text: `第${index + 1}段${KINDS[index % KINDS.length]!}`,
    pauseKind: KINDS[index % KINDS.length]!,
    samples: pcmOf(20_000 + ((index * 137) % 5_000), index + 1),
  }));

  const result = concatSegments(inputs, { sampleRate: SAMPLE_RATE });

  assert.equal(result.segments.length, 55);
  assert.equal(result.durationSamples, result.pcm.length);

  // 恒等式 1：账本和必须精确等于总样本数。
  const ledger = sumSegmentSamples(result.segments);
  const error = ledger - result.durationSamples;
  assert.equal(error, 0, `55 段闭合误差应为 0，实际 ${error}`);

  // 独立求和（不调用 concat 的自检）再算一遍。
  let direct = 0;
  for (const segment of result.segments) {
    direct += segment.endSample - segment.startSample + segment.pauseSamples;
  }
  assert.equal(direct, result.durationSamples);

  // 期望总长 = 所有 PCM + 前 54 段的停顿（末段强制 0）。
  let expectedDuration = 0;
  for (const [index, input] of inputs.entries()) {
    expectedDuration += input.samples.length;
    if (index < inputs.length - 1) {
      expectedDuration += roundDiv(PAUSE_TABLE[input.pauseKind] * SAMPLE_RATE, 1000);
    }
  }
  assert.equal(result.durationSamples, expectedDuration);

  // 段级链：首段从 0，段间无缝，末段贴住整轨尾。
  result.segments.forEach((segment, index) => {
    if (index === 0) {
      assert.equal(segment.startSample, 0);
    } else {
      const previous = result.segments[index - 1]!;
      assert.equal(segment.startSample, previous.endSample + previous.pauseSamples);
    }
    assert.equal(segment.endSample - segment.startSample, inputs[index]!.samples.length);
    assert.deepEqual(SegmentSchema.parse(segment), segment, "段对象必须严格符合 spec.Segment");
  });

  const last = result.segments[54]!;
  assert.equal(last.endSample, result.durationSamples);
  assert.equal(last.pauseSamples, 0);
  assert.equal(last.pauseAfterMs, 0);

  // PCM 真的被搬到账本记录的位置上。
  for (const index of [0, 27, 54]) {
    const segment = result.segments[index]!;
    assert.deepEqual(
      result.pcm.subarray(segment.startSample, segment.endSample),
      inputs[index]!.samples,
    );
  }
});

test("停顿表逐标点断言（32kHz）", () => {
  const inputs: ConcatInput[] = KINDS.map((kind, index) => ({
    text: `段${index}${kind}`,
    pauseKind: kind,
    samples: pcmOf(1_000, index),
  }));
  const result = concatSegments(inputs, { sampleRate: SAMPLE_RATE });

  assert.deepEqual(
    result.segments.map((segment) => segment.pauseAfterMs),
    [600, 600, 450, 350, 200, 180, 150, 0],
  );
  assert.deepEqual(
    result.segments.map((segment) => segment.pauseSamples),
    [19_200, 19_200, 14_400, 11_200, 6_400, 5_760, 4_800, 0],
  );
  for (const segment of result.segments) {
    assert.equal(
      segment.pauseSamples,
      roundDiv(segment.pauseAfterMs * SAMPLE_RATE, 1000),
      "pauseSamples 必须由整数取整派生",
    );
  }
});

test("非整除采样率 44100：停顿用整数四舍五入，不出现浮点秒", () => {
  const inputs: ConcatInput[] = KINDS.map((kind, index) => ({
    text: `段${index}${kind}`,
    pauseKind: kind,
    samples: pcmOf(10, index),
  }));
  const result = concatSegments(inputs, { sampleRate: 44_100 });

  assert.deepEqual(
    result.segments.map((segment) => segment.pauseSamples),
    [26_460, 26_460, 19_845, 15_435, 8_820, 7_938, 6_615, 0],
  );
  for (const segment of result.segments) {
    assert.ok(Number.isInteger(segment.pauseSamples));
    assert.ok(Number.isInteger(segment.startSample));
    assert.ok(Number.isInteger(segment.endSample));
  }
});

test("段 id 从 s001 起连续编号", () => {
  const result = concatSegments(
    KINDS.slice(0, 3).map((kind, index) => ({
      text: `段${index}${kind}`,
      pauseKind: kind,
      samples: pcmOf(100, index),
    })),
    { sampleRate: SAMPLE_RATE, firstSegmentNo: 7 },
  );
  assert.deepEqual(
    result.segments.map((segment) => segment.id),
    ["s007", "s008", "s009"],
  );
  assert.equal(formatSegmentId(1), "s001");
  assert.equal(formatSegmentId(400), "s400");
  assert.equal(formatSegmentId(9_999), "s9999");
  assert.throws(() => formatSegmentId(0));
  assert.throws(() => formatSegmentId(10_000));
});

test("自定义停顿表：只改表就改拼接结果", () => {
  const result = concatSegments(
    [
      { text: "甲，", pauseKind: "，", samples: pcmOf(100, 1) },
      { text: "乙。", pauseKind: "。", samples: pcmOf(100, 2) },
    ],
    { sampleRate: SAMPLE_RATE, pauseTable: { ...PAUSE_TABLE, "，": 181 } },
  );
  assert.equal(result.segments[0]!.pauseAfterMs, 181);
  assert.equal(result.segments[0]!.pauseSamples, roundDiv(181 * SAMPLE_RATE, 1000));
});

test("显式 pauseAfterMs 覆盖停顿表：软切 0ms，不再加表值", () => {
  const result = concatSegments(
    [
      { text: "甲，", pauseKind: "，", pauseAfterMs: 0, samples: pcmOf(100, 1) },
      { text: "乙。", pauseKind: "。", samples: pcmOf(100, 2) },
    ],
    { sampleRate: SAMPLE_RATE },
  );

  assert.equal(result.segments[0]!.pauseAfterMs, 0);
  assert.equal(result.segments[0]!.pauseSamples, 0);
  assert.equal(result.segments[1]!.startSample, 100);
  assert.equal(result.durationSamples, 200);

  assert.throws(
    () =>
      concatSegments(
        [{ text: "甲，", pauseKind: "，", pauseAfterMs: -1, samples: pcmOf(10, 1) }],
        { sampleRate: SAMPLE_RATE },
      ),
    /pauseAfterMs/,
  );
});

test("空输入：空账本、空 PCM", () => {
  const result = concatSegments([], { sampleRate: SAMPLE_RATE });
  assert.deepEqual(result.segments, []);
  assert.equal(result.durationSamples, 0);
  assert.equal(result.pcm.length, 0);
});

test("非法输入：采样率 / 空文本 / 空音频 / 类型 / 段数", () => {
  assert.throws(
    () => concatSegments([], { sampleRate: 32_000.5 }),
    /sampleRate/,
  );
  assert.throws(
    () => concatSegments([], { sampleRate: 4_000 }),
    /sampleRate/,
  );
  assert.throws(
    () =>
      concatSegments([{ text: "", pauseKind: "。", samples: pcmOf(10, 1) }], {
        sampleRate: SAMPLE_RATE,
      }),
    /text/,
  );
  assert.throws(
    () =>
      concatSegments([{ text: "甲", pauseKind: "。", samples: new Int16Array(0) }], {
        sampleRate: SAMPLE_RATE,
      }),
    /音频为空/,
  );
  assert.throws(
    () =>
      concatSegments(
        [
          {
            text: "甲",
            pauseKind: "。",
            samples: new Float32Array(4) as unknown as Int16Array,
          },
        ],
        { sampleRate: SAMPLE_RATE },
      ),
    /Int16Array/,
  );
  assert.throws(
    () =>
      concatSegments(
        [{ text: "甲", pauseKind: "??" as unknown as PauseKind, samples: pcmOf(4, 1) }],
        { sampleRate: SAMPLE_RATE },
      ),
    /pauseKind/,
  );

  const tooMany: ConcatInput[] = Array.from({ length: 401 }, (_, index) => ({
    text: `段${index}`,
    pauseKind: "none",
    samples: pcmOf(1, index),
  }));
  assert.throws(() => concatSegments(tooMany, { sampleRate: SAMPLE_RATE }), /超过上限/);
});
