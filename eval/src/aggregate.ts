/**
 * 汇总与门禁。
 *
 * 门禁只读 `thresholds.json` 与 `baseline/report.json` 的数字，
 * 不读任何环境变量、不读报告里的手写字段 —— 避免「改报告让它变绿」。
 */

import type { CaseResult, GateResult, Metrics, Percentiles, ProducerKind, Report, Thresholds } from "./types.js";

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index]!;
}

export function buildMetrics(cases: readonly CaseResult[], elapsedMs: number): Metrics {
  const total = cases.length;
  const passed = cases.filter((item) => item.pass).length;
  const previews = cases.flatMap((item) => (item.render ? [item.render.previewMs] : []));
  const renders = cases.flatMap((item) => (item.render ? [item.render.renderMs] : []));

  let framesCompared = 0;
  let framesMatched = 0;
  let shotKeysStable = true;
  let mp4FramesEqual = true;
  for (const item of cases) {
    if (!item.render) continue;
    framesCompared += item.render.consistency.framesCompared;
    framesMatched += item.render.consistency.framesMatched;
    shotKeysStable &&= item.render.consistency.shotKeysStable;
    mp4FramesEqual &&= item.render.consistency.mp4FramesEqual;
  }

  const humanTotals = cases.map((item) => item.human.total).sort((left, right) => left - right);
  const mid = Math.floor(humanTotals.length / 2);
  const humanMedian =
    humanTotals.length === 0
      ? 0
      : humanTotals.length % 2 === 1
        ? humanTotals[mid]!
        : (humanTotals[mid - 1]! + humanTotals[mid]!) / 2;
  const humanTopShare =
    total === 0 ? 0 : humanTotals.filter((score) => score >= 26).length / total;

  const tokensIn = cases.reduce((sum, item) => sum + (item.usage?.tokensIn ?? 0), 0);
  const tokensOut = cases.reduce((sum, item) => sum + (item.usage?.tokensOut ?? 0), 0);
  const credits = cases.reduce((sum, item) => sum + (item.usage?.credits ?? 0), 0);

  return {
    passRate: total === 0 ? 0 : passed / total,
    passed,
    total,
    humanMedian,
    humanTopShare,
    previewMs: stats(previews),
    renderMs: stats(renders),
    consistency: {
      framesCompared,
      framesMatched,
      ratio: framesCompared === 0 ? 0 : framesMatched / framesCompared,
      shotKeysStable,
      mp4FramesEqual,
    },
    tokens: { in: tokensIn, out: tokensOut },
    credits,
    elapsedMs,
  };
}

function stats(values: readonly number[]): Percentiles {
  if (values.length === 0) return { samples: 0, p50: 0, p90: 0, max: 0 };
  return {
    samples: values.length,
    p50: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    max: Math.max(...values),
  };
}

export interface GateInput {
  cases: readonly CaseResult[];
  metrics: Metrics;
  thresholds: Thresholds;
  baseline: Report | null;
  /** 本次是否真的渲了片（--render=off 时一致性不参与门禁，但会把检查标成 skipped）。 */
  renderedCases: readonly string[];
  /** 是否把耗时也跟基线比（跨机器 CI 默认关闭，避免机器差异造成假红）。 */
  compareTiming?: boolean;
  /** 当前 producer 类型与切换日；用于识别「跨 producer 基线」。 */
  producerKind?: ProducerKind;
  producerSplitDate?: string;
}

export function evaluateGate(input: GateInput): GateResult {
  const { metrics, thresholds, cases, baseline, renderedCases } = input;
  const checks: GateResult["checks"] = [];
  const failures: string[] = [];

  const record = (id: string, ok: boolean, detail: string) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(`${id}: ${detail}`);
  };

  record(
    "passRate",
    metrics.passRate >= thresholds.passRate.min,
    `${(metrics.passRate * 100).toFixed(1)}%（${metrics.passed}/${metrics.total}），目标 ≥${(
      thresholds.passRate.target * 100
    ).toFixed(0)}% / 红线 <${(thresholds.passRate.min * 100).toFixed(0)}%`,
  );

  record(
    "humanMedian",
    metrics.humanMedian >= thresholds.human.medianMin,
    `${metrics.humanMedian.toFixed(1)}/30，目标 ≥${thresholds.human.medianTarget} / 红线 <${thresholds.human.medianMin}`,
  );

  record(
    "humanTopShare",
    metrics.humanTopShare >= thresholds.human.topShareMin,
    `${(metrics.humanTopShare * 100).toFixed(0)}% 条目 ≥26 分，目标 ≥${(
      thresholds.human.topShareTarget * 100
    ).toFixed(0)}%`,
  );

  /* ---------- 渲染 ---------- */
  if (renderedCases.length === 0) {
    record("render.samples", false, "没有渲染样本（--render=off 只能用于本地排查，不能过门禁）");
  } else {
    record(
      "render.samples",
      renderedCases.length >= thresholds.consistency.requireSamples,
      `渲染样本 ${renderedCases.length} 条（要求 ≥${thresholds.consistency.requireSamples}）`,
    );
  }

  const renderErrors = cases.filter((item) => item.render?.renderError);
  record("render.errors", renderErrors.length === 0, renderErrors.length === 0 ? "无渲染异常" : `${renderErrors.length} 条渲染异常`);

  const p90Preview = metrics.previewMs.p90;
  record(
    "preview.p90",
    metrics.previewMs.samples > 0 && p90Preview <= thresholds.preview.maxMs,
    `${p90Preview.toFixed(0)}ms（${thresholds.preview.frames} 帧 @0.5 分辨率），目标 ≤${thresholds.preview.targetMs}ms / 红线 >${thresholds.preview.maxMs}ms`,
  );

  const p90Render = metrics.renderMs.p90;
  record(
    "render.p90",
    metrics.renderMs.samples > 0 && p90Render <= thresholds.render.maxMs,
    `${p90Render.toFixed(0)}ms（${thresholds.render.frames} 帧 @0.5 分辨率），目标 ≤${thresholds.render.targetMs}ms / 红线 >${thresholds.render.maxMs}ms`,
  );

  const ratio = metrics.consistency.ratio;
  record(
    "consistency.ratio",
    metrics.consistency.framesCompared === 0 ? false : ratio >= thresholds.consistency.minRatio,
    `${metrics.consistency.framesMatched}/${metrics.consistency.framesCompared} 帧一致（${(ratio * 100).toFixed(1)}%），要求 ${
      thresholds.consistency.minRatio * 100
    }%`,
  );
  record(
    "consistency.frames",
    metrics.consistency.mp4FramesEqual && metrics.consistency.shotKeysStable,
    `mp4 总帧数一致=${metrics.consistency.mp4FramesEqual} / props 哈希一致=${metrics.consistency.shotKeysStable}`,
  );

  /* ---------- 与基线比：退化即红（只比较同 producer） ---------- */
  if (baseline) {
    const currentKind = input.producerKind ?? "stub";
    const baselineKind = baseline.environment.producerKind ?? "stub";
    if (currentKind !== baselineKind) {
      // 决策：不做 stub/live 跨 producer 退化比较（口径不同，比较没有意义）
      record(
        "regression.skipped",
        true,
        `基线 producer=${baselineKind}，当前 producer=${currentKind}；按决策跳过跨 producer 退化比较`,
      );
    } else {
      const drop = baseline.metrics.passRate - metrics.passRate;
      record(
        "regression.passRate",
        drop <= thresholds.regression.passRateDrop,
        `通过率 ${(metrics.passRate * 100).toFixed(1)}% vs 基线 ${(baseline.metrics.passRate * 100).toFixed(
          1,
        )}%（允许下降 ≤${(thresholds.regression.passRateDrop * 100).toFixed(0)}%）`,
      );

      const limit = (value: number) => value * thresholds.regression.timeFactor + thresholds.regression.extraMs;
      if (input.compareTiming) {
        record(
          "regression.preview",
          metrics.previewMs.p90 <= limit(baseline.metrics.previewMs.p90),
          `预览 p90 ${metrics.previewMs.p90.toFixed(0)}ms vs 基线上限 ${limit(baseline.metrics.previewMs.p90).toFixed(0)}ms`,
        );
        record(
          "regression.render",
          metrics.renderMs.p90 <= limit(baseline.metrics.renderMs.p90),
          `渲染 p90 ${metrics.renderMs.p90.toFixed(0)}ms vs 基线上限 ${limit(baseline.metrics.renderMs.p90).toFixed(0)}ms`,
        );
      }
      record(
        "regression.consistency",
        metrics.consistency.ratio >= (baseline.metrics.consistency.ratio || 1) * thresholds.consistency.minRatio - 1e-9,
        `一致性 ${(metrics.consistency.ratio * 100).toFixed(1)}% vs 基线 ${(baseline.metrics.consistency.ratio * 100).toFixed(1)}%`,
      );
    }
  }

  return { ok: failures.length === 0, checks, failures };
}

/** 给报告用的「最差条目」：只取 major，避免报告被 minor 淹没。 */
export function majorIssues(cases: readonly CaseResult[]): Array<{ id: string; code: string; message: string }> {
  return cases.flatMap((item) =>
    item.issues
      .filter((issue) => issue.severity === "major")
      .map((issue) => ({ id: item.id, code: issue.code, message: issue.message })),
  );
}
