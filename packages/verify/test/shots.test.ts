import assert from "node:assert/strict";
import { test } from "node:test";

import { detectCuts, findIncrements, findInfoGaps } from "../src/shots";
import { buildHist, type AnalysisFrame } from "../src/metrics";

function frame(index: number, color: [number, number, number], diff: number): AnalysisFrame {
  const rgb = new Uint8Array(4 * 4 * 3);
  for (let i = 0; i < 16; i += 1) {
    rgb[i * 3] = color[0];
    rgb[i * 3 + 1] = color[1];
    rgb[i * 3 + 2] = color[2];
  }
  return {
    index,
    timeMs: Math.round((index / 6) * 1000),
    luma: 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2],
    lumaStd: 0,
    edge: 0,
    hist: buildHist(rgb),
    diff,
    bottom: { edge: 0, luma: 0, textBox: null },
    top: { edge: 0, luma: 0, textBox: null },
  };
}

test("切镜：颜色突变 + 像素差同时满足才算剪切", () => {
  const frames = [
    frame(0, [255, 0, 0], 0),
    frame(1, [255, 0, 0], 0.01),
    frame(2, [0, 0, 255], 0.4),
    frame(3, [0, 0, 255], 0.01),
    frame(4, [0, 255, 0], 0.05), // 颜色够变，但像素差太小 → 不切
  ];
  const cuts = detectCuts(frames);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0]?.index, 2);
});

test("切镜：flash 转场的进出两次切点合并成一次，不产生 0.17s 假镜头", () => {
  const frames = [
    frame(0, [20, 20, 20], 0),
    frame(1, [245, 180, 40], 0.8), // 进入闪白
    frame(2, [30, 40, 50], 0.8), // 闪白结束，新镜头
    frame(3, [30, 40, 50], 0.01),
  ];
  const cuts = detectCuts(frames);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0]?.index, 2);
  // 开场 flash：第一个采样点还是闪白，切点落在大约 0.17s，不能算成片头镜头。
  assert.equal(detectCuts([frame(0, [245, 180, 40], 0), frame(1, [30, 40, 50], 0.8)]).length, 0);
});

test("切镜：渐变不产生密集假剪切", () => {
  const frames = Array.from({ length: 20 }, (_, index) => {
    const step = Math.round((index / 19) * 255);
    return frame(index, [step, step, step], 0.02);
  });
  assert.equal(detectCuts(frames).length, 0);
});

test("信息增量：声音落点补齐空档，空档 >3s 才报", () => {
  const frames = [frame(0, [10, 10, 10], 0), frame(1, [10, 10, 10], 0.001)];
  const audio = new Array(60).fill(-50);
  audio[5] = -12;
  const events = findIncrements(frames, [], audio, { audioWindowMs: 100 });
  const gaps = findInfoGaps(events, 6000, { maxGapMs: 3000 });
  assert.ok(events.some((event) => event.kind === "audio"));
  assert.equal(gaps.length, 1);
  assert.ok(gaps.every((gap) => gap.durationMs > 3000));
});
