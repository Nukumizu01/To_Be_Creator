import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCredits, formatFrames, formatFramesPrecise, formatTokens, clamp } from "../src/lib/format.ts";

test("积分展示保留 1 位小数（内部 4 位）", () => {
  assert.equal(formatCredits(12.34), "12.3");
  assert.equal(formatCredits(1280), "1,280.0");
  assert.equal(formatCredits(0.04), "0.0");
  assert.equal(formatCredits(3.25), "3.3");
});

test("token 展示压缩为 k", () => {
  assert.equal(formatTokens(900), "900");
  assert.equal(formatTokens(2400), "2.4k");
});

test("帧 → 时间码只用整数帧", () => {
  assert.equal(formatFrames(0, 30), "00:00");
  assert.equal(formatFrames(150, 30), "00:05");
  assert.equal(formatFrames(1800, 30), "01:00");
  assert.equal(formatFramesPrecise(150, 30), "00:05.00");
});

test("clamp 不产生越界播放头", () => {
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
});
