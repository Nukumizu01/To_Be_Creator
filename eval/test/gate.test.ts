import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateGate } from "../src/aggregate.js";
import { ThresholdsSchema, type Metrics, type Report } from "../src/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");
const thresholds = ThresholdsSchema.parse(JSON.parse(readFileSync(path.join(evalRoot, "thresholds.json"), "utf8")));

const goodMetrics: Metrics = {
  passRate: 0.5,
  passed: 10,
  total: 20,
  humanMedian: 23.5,
  humanTopShare: 0.25,
  previewMs: { samples: 4, p50: 4000, p90: 5000, max: 6000 },
  renderMs: { samples: 4, p50: 8000, p90: 9000, max: 10000 },
  consistency: { framesCompared: 20, framesMatched: 20, ratio: 1, shotKeysStable: true, mp4FramesEqual: true },
  tokens: { in: 0, out: 0 },
  credits: 0,
  elapsedMs: 1000,
};

function gate(metrics: Metrics, baseline: Report | null = null, rendered = ["tech-01", "life-01", "business-01", "education-01"]) {
  return evaluateGate({ cases: [], metrics, thresholds, baseline, renderedCases: rendered });
}

test("满足门槛 → 通过", () => {
  assert.equal(gate(goodMetrics).ok, true);
});

test("一次通过率跌破红线 → 红", () => {
  const result = gate({ ...goodMetrics, passRate: 0.39, passed: 7 });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("passRate")));
});

test("同 spec 一致性不是 100% → 红", () => {
  const result = gate({ ...goodMetrics, consistency: { ...goodMetrics.consistency, framesMatched: 16, ratio: 0.8 } });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("consistency.ratio")));
});

test("预览耗时超过红线 → 红（改坏阈值也会红）", () => {
  const result = gate({ ...goodMetrics, previewMs: { samples: 4, p50: 13000, p90: 13000, max: 14000 } });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("preview.p90")));

  const strict = { ...thresholds, preview: { ...thresholds.preview, maxMs: 1 } };
  const strictResult = evaluateGate({ cases: [], metrics: goodMetrics, thresholds: strict, baseline: null, renderedCases: ["tech-01"] });
  assert.equal(strictResult.ok, false);
  assert.ok(strictResult.failures.some((line) => line.startsWith("preview.p90")));
});

test("渲染耗时超过红线 → 红", () => {
  const result = gate({ ...goodMetrics, renderMs: { samples: 4, p50: 26000, p90: 26000, max: 27000 } });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("render.p90")));
});

test("人工参考分跌破红线 → 红", () => {
  const result = gate({ ...goodMetrics, humanMedian: 19, humanTopShare: 0.05 });
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("humanMedian")));
  assert.ok(result.failures.some((line) => line.startsWith("humanTopShare")));
});

test("渲染样本不足 → 红（--render=off 不能过门禁）", () => {
  const result = gate(goodMetrics, null, []);
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("render.samples")));

  const moreSamples = { ...thresholds, consistency: { ...thresholds.consistency, requireSamples: 6 } };
  const strict = evaluateGate({ cases: [], metrics: goodMetrics, thresholds: moreSamples, baseline: null, renderedCases: ["a"] });
  assert.equal(strict.ok, false);
});

test("与基线比退化 → 红", () => {
  const baseline = {
    environment: { node: "test", platform: "test", cpus: 1, producer: "stub", producerKind: "stub" },
    producerSplitDate: "2026-11-30",
    metrics: {
      ...goodMetrics,
      passRate: 0.85,
      previewMs: { samples: 4, p50: 2000, p90: 2500, max: 3000 },
      renderMs: { samples: 4, p50: 4000, p90: 5000, max: 6000 },
      consistency: { ...goodMetrics.consistency, ratio: 1 },
    },
  } as unknown as Report;
  const result = gate(
    {
      ...goodMetrics,
      passRate: 0.7,
      passed: 14,
      previewMs: { samples: 4, p50: 3900, p90: 5000, max: 6000 },
    },
    baseline,
  );
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((line) => line.startsWith("regression.passRate")));
});

test("stub → live 不跨 producer 比较基线（退化不误报）", () => {
  const liveBaseline = {
    environment: { node: "test", platform: "test", cpus: 1, producer: "live", producerKind: "live" },
    producerSplitDate: "2026-12-01",
    metrics: { ...goodMetrics, passRate: 0.9 },
  } as unknown as Report;
  const result = evaluateGate({
    cases: [],
    metrics: { ...goodMetrics, passRate: 0.5 },
    thresholds,
    baseline: liveBaseline,
    renderedCases: ["tech-01"],
    producerKind: "stub",
    producerSplitDate: "2026-11-30",
  });
  assert.equal(result.ok, true);
  assert.ok(result.checks.some((check) => check.id === "regression.skipped" && check.ok));
  assert.ok(!result.checks.some((check) => check.id === "regression.passRate"));
});

test("CLI --gate 在门禁失败时退出码为 1", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "eval-gate-"));
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      "--gate",
      "--render=off",
      "--quiet",
      `--out=${path.join(dir, "out")}`,
      `--baseline=${path.join(dir, "baseline.json")}`,
    ],
    { cwd: evalRoot, encoding: "utf8", timeout: 180_000 },
  );
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(readFileSync(path.join(dir, "out", "report.json"), "utf8")) as Report;
  assert.equal(report.gate.ok, false);
});

test("坏阈值组合可以被 schema 拒绝（防止把红线写成负数）", () => {
  const parsed = ThresholdsSchema.safeParse({ ...thresholds, passRate: { target: 0.5, min: -1 } });
  assert.equal(parsed.success, false);
  writeFileSync(path.join(os.tmpdir(), "eval-thresholds-probe.json"), JSON.stringify(thresholds));
});
