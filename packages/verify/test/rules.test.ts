import assert from "node:assert/strict";
import { test } from "node:test";

import type { RuleContext } from "../src/rules/common";
import type { AnalysisFrame } from "../src/metrics";
import type { Shot } from "../src/types";
import { shotDuration } from "../src/rules/shotDuration";
import { captionOverflow } from "../src/rules/captionOverflow";
import { blackFrameSilence } from "../src/rules/blackFrameSilence";
import { palette } from "../src/rules/palette";
import { endingFreeze } from "../src/rules/ending";
import { infoIncrement } from "../src/rules/infoIncrement";

const emptyHist = new Float32Array(64);

function frame(index: number, overrides: Partial<AnalysisFrame> = {}): AnalysisFrame {
  return {
    index,
    timeMs: Math.round((index / 6) * 1000),
    luma: 120,
    lumaStd: 40,
    edge: 10,
    hist: emptyHist,
    diff: 0.01,
    bottom: { edge: 1, luma: 100, textBox: null },
    top: { edge: 1, luma: 100, textBox: null },
    ...overrides,
  };
}

function shot(id: string, startMs: number, endMs: number): Shot {
  return { id, chapterId: startMs < 90_000 ? "ch01" : "ch02", startMs, endMs, durationMs: endMs - startMs };
}

function context(overrides: Partial<RuleContext>): RuleContext {
  const shots = overrides.shots ?? [shot("sh001", 0, 10_000)];
  return {
    durationMs: 10_000,
    sampleFps: 6,
    frames: [],
    shots,
    chapters: [{ id: "ch01", startMs: 0, endMs: 10_000, shotIds: shots.map((item) => item.id) }],
    cuts: [],
    increments: [],
    gaps: [],
    silences: [],
    audioWindows: [],
    loudness: { integratedLufs: -14, truePeakDb: -2, lra: 7 },
    palette: [],
    captionRatio: 0,
    medianSharpness: 10,
    maxIssues: 40,
    ...overrides,
  };
}

test("规则 1：镜头越界；口播模式放宽到 12s", () => {
  const shots = [shot("sh001", 0, 500), shot("sh002", 500, 9500)];
  const normal = shotDuration(context({ shots, durationMs: 9500 }));
  assert.equal(normal.issues.length, 2);
  assert.ok(normal.outcome.detail.includes("2 个镜头越界"));

  const talk = shotDuration(context({ shots, durationMs: 9500, captionRatio: 0.6 }));
  assert.equal(talk.issues.length, 1);
  assert.equal(talk.issues[0]?.shotId, "sh001");
  assert.equal(talk.outcome.measured?.["talkMode"], "true");
});

test("规则 2：只有 >3s 空档才报，空档 2s 不报", () => {
  const short = infoIncrement(
    context({ gaps: [{ startMs: 1000, endMs: 3000, durationMs: 2000 }] }),
  );
  assert.equal(short.issues.length, 0);

  const long = infoIncrement(context({ gaps: [{ startMs: 1000, endMs: 5000, durationMs: 4000 }] }));
  assert.equal(long.issues.length, 1);
  assert.equal(long.issues[0]?.timeMs, 1000);
});

test("规则 3：字幕贴边连续 ≥0.3s 才报一条，居中不报", () => {
  const edgeBox = { x0: 0.005, y0: 0.8, x1: 0.99, y1: 0.94 };
  const frames = [0, 1, 2, 3].map((index) =>
    frame(index, { bottom: { edge: 8, luma: 100, textBox: edgeBox } }),
  );
  const overflow = captionOverflow(context({ frames, durationMs: 1000, captionRatio: 0.6 }));
  assert.equal(overflow.issues.length, 1);
  assert.equal(overflow.issues[0]?.rule, "caption-overflow");

  const uiOnly = captionOverflow(context({ frames, durationMs: 1000, captionRatio: 0.03 }));
  assert.equal(uiOnly.issues.length, 0);
  assert.ok(uiOnly.outcome.detail.includes("HUD"));

  const centered = { x0: 0.2, y0: 0.8, x1: 0.8, y1: 0.9 };
  const safe = captionOverflow(
    context({
      captionRatio: 0.6,
      frames: [0, 1, 2, 3].map((index) => frame(index, { bottom: { edge: 8, luma: 100, textBox: centered } })),
    }),
  );
  assert.equal(safe.issues.length, 0);
});

test("规则 4：连续黑帧报 error，静音 >0.5s 报 warn", () => {
  const frames = [0, 1, 2, 3].map((index) => frame(index, { luma: 5, lumaStd: 2 }));
  const result = blackFrameSilence(
    context({
      frames,
      durationMs: 1000,
      silences: [{ startMs: 200, endMs: 900, durationMs: 700 }],
    }),
  );
  assert.equal(result.issues.length, 2);
  assert.equal(result.issues.filter((issue) => issue.severity === "error").length, 1);
  assert.equal(result.issues.filter((issue) => issue.severity === "warn").length, 1);
});

test("规则 7：渐隐黑场直接判 error", () => {
  const frames = Array.from({ length: 12 }, (_, index) =>
    frame(index, index >= 9 ? { luma: 8, edge: 1 } : { luma: 120, edge: 10 }),
  );
  const result = endingFreeze(context({ frames, durationMs: 2000 }));
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.severity, "error");
});

test("规则 7：纯白 logo 收尾说成「纯色卡」，不要说成锐度 0", () => {
  const frames = Array.from({ length: 12 }, (_, index) => frame(index, { luma: 248, edge: 6 }));
  const result = endingFreeze(context({ frames, durationMs: 2000 }));
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.severity, "warn");
  assert.ok(result.issues[0]?.detail.includes("纯色卡"));
});

test("规则 8：4 个主色报一条", () => {
  const result = palette(
    context({
      palette: [
        { hex: "#ff0000", r: 255, g: 0, b: 0, share: 0.3 },
        { hex: "#00ff00", r: 0, g: 255, b: 0, share: 0.25 },
        { hex: "#0000ff", r: 0, g: 0, b: 255, share: 0.25 },
        { hex: "#ffff00", r: 255, g: 255, b: 0, share: 0.2 },
      ],
    }),
  );
  assert.equal(result.issues.length, 1);
  assert.equal(result.outcome.measured?.["dominantColors"], 4);
});
