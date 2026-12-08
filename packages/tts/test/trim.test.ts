import assert from "node:assert/strict";
import { test } from "node:test";

import { roundDiv } from "@video/spec";

import {
  DEFAULT_TRIM_POLICY,
  TRIM_POLICY_VERSION,
  measureResidualSilence,
  resolveTrimPolicy,
  trimSilence,
} from "../src/index.js";

const SAMPLE_RATE = 16_000;
const HEAD_SILENCE_MS = 200;
const TAIL_SILENCE_MS = 300;
const TONE_MS = 1_000;

function buildClip(): Int16Array {
  const head = roundDiv(HEAD_SILENCE_MS * SAMPLE_RATE, 1000);
  const tone = roundDiv(TONE_MS * SAMPLE_RATE, 1000);
  const tail = roundDiv(TAIL_SILENCE_MS * SAMPLE_RATE, 1000);
  const input = new Int16Array(head + tone + tail);
  for (let i = head; i < head + tone; i += 1) {
    // 0 / 10000 交替方波：能量明确，避免测试自己引入浮点。
    input[i] = (i - head) % 40 < 20 ? 10_000 : -10_000;
  }
  return input;
}

test("200ms 静音 + 1s 音 + 300ms 静音：首尾都被裁且不越界", () => {
  const input = buildClip();
  const snapshot = Int16Array.from(input);
  const result = trimSilence(input, SAMPLE_RATE);

  const maxTrim = roundDiv(300 * SAMPLE_RATE, 1000); // 4800
  const minTrim = roundDiv(100 * SAMPLE_RATE, 1000); // 1600

  assert.ok(result.headTrimmedSamples > 0, "句首静音应被裁");
  assert.ok(result.tailTrimmedSamples > 0, "句尾静音应被裁");
  assert.ok(result.headTrimmedSamples >= minTrim, `首裁 ${result.headTrimmedSamples} 应 ≥ 100ms`);
  assert.ok(result.tailTrimmedSamples >= minTrim, `尾裁 ${result.tailTrimmedSamples} 应 ≥ 100ms`);
  assert.ok(result.headTrimmedSamples <= maxTrim, `首裁 ${result.headTrimmedSamples} 不得超过 300ms`);
  assert.ok(result.tailTrimmedSamples <= maxTrim, `尾裁 ${result.tailTrimmedSamples} 不得超过 300ms`);

  assert.equal(
    result.headTrimmedSamples + result.samples.length + result.tailTrimmedSamples,
    input.length,
  );
  assert.ok(result.samples.length < input.length);

  // 有效声音区间：与构造时的 [3200, 19200) 完全一致。
  assert.equal(result.speechStartSample, 3_200);
  assert.equal(result.speechEndSample, 19_200);
  // 默认 10ms 保护垫：首裁 200-10=190ms，尾裁 300-10=290ms。
  assert.equal(result.headTrimmedSamples, 3_040);
  assert.equal(result.tailTrimmedSamples, 4_640);
  assert.equal(result.samples.length, 16_320);

  // 输入一个字节都不能改。
  assert.deepEqual(input, snapshot);
  assert.notEqual(result.samples, input);
  assert.notEqual(result.samples.buffer, input.buffer);
});

test("参数可配：maxHeadTrimMs / maxTailTrimMs 收紧到 100ms", () => {
  const input = buildClip();
  const result = trimSilence(input, SAMPLE_RATE, {
    maxHeadTrimMs: 100,
    maxTailTrimMs: 100,
  });
  assert.equal(result.headTrimmedSamples, roundDiv(100 * SAMPLE_RATE, 1000));
  assert.equal(result.tailTrimmedSamples, roundDiv(100 * SAMPLE_RATE, 1000));
});

test("没有静音可裁时返回等长拷贝（仍是新数组）", () => {
  const input = new Int16Array(16_000);
  for (let i = 0; i < input.length; i += 1) input[i] = i % 2 === 0 ? 8_000 : -8_000;
  const snapshot = Int16Array.from(input);

  const result = trimSilence(input, SAMPLE_RATE);
  assert.equal(result.headTrimmedSamples, 0);
  assert.equal(result.tailTrimmedSamples, 0);
  assert.equal(result.internalPausesCompressed, 0);
  assert.equal(result.internalSamplesRemoved, 0);
  assert.deepEqual(result.samples, snapshot);
  assert.notEqual(result.samples, input);
  assert.deepEqual(input, snapshot);
});

function buildInternalGapClip(gapMs: number, toneMs = 1_000): Int16Array {
  const gap = roundDiv(gapMs * SAMPLE_RATE, 1000);
  const tone = roundDiv(toneMs * SAMPLE_RATE, 1000);
  const input = new Int16Array(tone + gap + tone);
  for (let i = 0; i < tone; i += 1) input[i] = i % 40 < 20 ? 10_000 : -10_000;
  for (let i = tone + gap; i < input.length; i += 1) {
    input[i] = (i - tone - gap) % 40 < 20 ? 10_000 : -10_000;
  }
  return input;
}

test("句内 1s 静音：默认压到 300ms，首尾不动", () => {
  const input = buildInternalGapClip(1_000);
  const snapshot = Int16Array.from(input);
  const result = trimSilence(input, SAMPLE_RATE);

  assert.equal(result.headTrimmedSamples, 0);
  assert.equal(result.tailTrimmedSamples, 0);
  assert.equal(result.internalPausesCompressed, 1);
  assert.equal(result.internalSamplesRemoved, roundDiv(700 * SAMPLE_RATE, 1000));
  assert.equal(
    result.headTrimmedSamples +
      result.samples.length +
      result.tailTrimmedSamples +
      result.internalSamplesRemoved,
    input.length,
  );
  assert.deepEqual(input, snapshot);
});

test("句内压缩可关：maxInternalPauseMs=0 时原样返回", () => {
  const input = buildInternalGapClip(1_000);
  const result = trimSilence(input, SAMPLE_RATE, { maxInternalPauseMs: 0 });
  assert.equal(result.internalPausesCompressed, 0);
  assert.equal(result.internalSamplesRemoved, 0);
  assert.equal(result.samples.length, input.length);
});

test("句内静音低于 minInternalPauseMs 不动", () => {
  const input = buildInternalGapClip(300);
  const result = trimSilence(input, SAMPLE_RATE);
  assert.equal(result.internalPausesCompressed, 0);
  assert.equal(result.internalSamplesRemoved, 0);
});

test("多个句内长静音：逐段压缩", () => {
  const tone = roundDiv(1_000 * SAMPLE_RATE, 1000);
  const gap = roundDiv(1_000 * SAMPLE_RATE, 1000);
  const input = new Int16Array(tone + gap + tone + gap + tone);
  const fill = (start: number, length: number): void => {
    for (let i = 0; i < length; i += 1) {
      input[start + i] = i % 40 < 20 ? 10_000 : -10_000;
    }
  };
  fill(0, tone);
  fill(tone + gap, tone);
  fill(tone + gap + tone + gap, tone);

  const result = trimSilence(input, SAMPLE_RATE);
  assert.equal(result.internalPausesCompressed, 2);
  assert.equal(result.internalSamplesRemoved, roundDiv(1_400 * SAMPLE_RATE, 1000));
});

test("measureResidualSilence：量首尾残余静音", () => {
  const head = roundDiv(200 * SAMPLE_RATE, 1000);
  const tone = roundDiv(1_000 * SAMPLE_RATE, 1000);
  const tail = roundDiv(300 * SAMPLE_RATE, 1000);
  const input = new Int16Array(head + tone + tail);
  for (let i = head; i < head + tone; i += 1) input[i] = 10_000;

  const result = measureResidualSilence(input, SAMPLE_RATE);
  assert.equal(result.headSamples, head);
  assert.equal(result.tailSamples, tail);
});

test("全零输入：不裁剪，原样返回", () => {
  const input = new Int16Array(3_200);
  const result = trimSilence(input, SAMPLE_RATE);
  assert.equal(result.headTrimmedSamples, 0);
  assert.equal(result.tailTrimmedSamples, 0);
  assert.equal(result.samples.length, input.length);
  assert.equal(result.speechStartSample, 0);
  assert.equal(result.speechEndSample, 0);
});

test("低于 minSilenceMs 的静音不裁；调低 minSilenceMs 才裁", () => {
  const sr = 16_000;
  const silence = roundDiv(50 * sr, 1000); // 800
  const tone = 8_000;
  const input = new Int16Array(silence + tone + silence);
  for (let i = silence; i < silence + tone; i += 1) input[i] = 9_000;

  const kept = trimSilence(input, sr);
  assert.equal(kept.headTrimmedSamples, 0);
  assert.equal(kept.tailTrimmedSamples, 0);
  assert.equal(kept.samples.length, input.length);

  const trimmed = trimSilence(input, sr, { minSilenceMs: 0, padMs: 0 });
  assert.equal(trimmed.headTrimmedSamples, silence);
  assert.equal(trimmed.tailTrimmedSamples, silence);
  assert.equal(trimmed.samples.length, tone);
});

test("pad 大于静音：不裁到负值，也不会切进有效声音", () => {
  const sr = 8_000;
  const silence = roundDiv(120 * sr, 1000); // 960
  const input = new Int16Array(silence + 800 + silence);
  for (let i = silence; i < silence + 800; i += 1) input[i] = 7_000;

  const result = trimSilence(input, sr, { padMs: 200, minSilenceMs: 0 });
  assert.equal(result.headTrimmedSamples, 0);
  assert.equal(result.tailTrimmedSamples, 0);
  assert.equal(result.samples.length, input.length);
});

test("单样本 / 空数组不越界", () => {
  const one = new Int16Array([12_345]);
  const result = trimSilence(one, SAMPLE_RATE);
  assert.equal(result.samples.length, 1);
  assert.equal(result.headTrimmedSamples, 0);
  assert.equal(result.tailTrimmedSamples, 0);

  const empty = trimSilence(new Int16Array(0), SAMPLE_RATE);
  assert.equal(empty.samples.length, 0);
  assert.equal(empty.headTrimmedSamples, 0);
  assert.equal(empty.tailTrimmedSamples, 0);
});

test("策略解析：默认值、幂等、版本号、非法参数", () => {
  const resolved = resolveTrimPolicy();
  assert.deepEqual(resolved, DEFAULT_TRIM_POLICY);
  assert.equal(resolved.version, TRIM_POLICY_VERSION);
  assert.deepEqual(resolveTrimPolicy(resolved), resolved);

  const custom = resolveTrimPolicy({ frameMs: 5, maxTailTrimMs: 150 });
  assert.equal(custom.frameMs, 5);
  assert.equal(custom.maxTailTrimMs, 150);
  assert.equal(custom.maxHeadTrimMs, 300);
  assert.equal(custom.maxInternalPauseMs, 300);
  assert.equal(custom.minInternalPauseMs, 350);
  assert.equal(resolveTrimPolicy({ maxInternalPauseMs: 0 }).maxInternalPauseMs, 0);

  assert.throws(() => resolveTrimPolicy({ frameMs: 0 }), /frameMs/);
  assert.throws(() => resolveTrimPolicy({ relativeThresholdPermille: 1001 }), /relativeThreshold/);
  assert.throws(() => resolveTrimPolicy({ maxInternalPauseMs: -1 }), /maxInternalPauseMs/);
  assert.throws(() => trimSilence(new Int16Array(10), 8_000.5), /sampleRate/);
  assert.throws(
    () => trimSilence(new Float32Array(10) as unknown as Int16Array, SAMPLE_RATE),
    /Int16Array/,
  );
});
