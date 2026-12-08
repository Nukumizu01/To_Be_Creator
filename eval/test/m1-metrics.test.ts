import assert from "node:assert/strict";
import test from "node:test";
import { summarizeSpec } from "@video/spec";
import { loadM1Tasks } from "../src/m1/cases.js";
import { computeM1Metrics } from "../src/m1/metrics.js";
import { loadM1Thresholds } from "../src/m1/thresholds.js";
import type { M1Artifacts } from "../src/m1/inputs.js";
import {
  buildM1Spec,
  buildStoryboard,
  buildTrace,
  buildVerifyReport,
} from "./m1-fixtures.js";

const tasks = loadM1Tasks();
const task = tasks.byId.get("m1-01")!;
const thresholds = loadM1Thresholds();
const spec = buildM1Spec();

function artifacts(overrides: Partial<M1Artifacts> = {}): M1Artifacts {
  const storyboard = overrides.storyboard ?? buildStoryboard(spec);
  const verifyStills = overrides.verifyStills ?? buildVerifyReport(spec, storyboard);
  const trace = overrides.trace ?? buildTrace(spec);
  return {
    spec,
    summary: summarizeSpec(spec),
    storyboard,
    verifyStills,
    trace,
    ...overrides,
  };
}

function compute(input: M1Artifacts = artifacts()) {
  return computeM1Metrics(input, task, thresholds, { generatedAt: "2026-12-05T00:00:00.000Z" });
}

test("默认 M1 产物：核心指标与验收全部通过", () => {
  const metrics = compute();
  assert.equal(metrics.caseId, "m1-01");
  assert.ok(metrics.durationSec >= 60 && metrics.durationSec <= 90);
  assert.ok(metrics.shots >= 6);
  assert.equal(metrics.textOnlyShots, 0);
  assert.equal(metrics.specTextOnlyShots, 0);
  assert.equal(metrics.anchor.passRate, 1);
  assert.equal(metrics.repetition.rate, 0);
  assert.equal(metrics.blocks.kinds, 6);
  assert.ok(metrics.blocks.minWindowKinds >= 3);
  assert.ok(metrics.stillGate.firstPassRate !== null);
  assert.ok(metrics.stillGate.firstPassRate! < 1);
  assert.equal(metrics.stillGate.firstPassSource, "trace");
  assert.equal(metrics.fixes.rounds, 1);
  assert.equal(metrics.fixes.repairedShots, 1);
  assert.equal(metrics.fixes.avgPerRepairedShot, 1);
  assert.equal(metrics.tools.calls, 8);
  assert.ok(metrics.usage.tokens > 4000);
  assert.equal(metrics.timing.videoRenderMs, 220_000);
  assert.equal(metrics.acceptance.ok, true, failureDetail(metrics.acceptance.checks));
});

test("锚点不合格：anchorPassRate 下降并触发红线", () => {
  const storyboard = buildStoryboard(spec, { anchorFailEvery: 5 });
  const metrics = compute(artifacts({ storyboard }));
  assert.ok(metrics.anchor.passRate < 1);
  const check = metrics.acceptance.checks.find((item) => item.id === "anchorPassRate");
  assert.ok(check);
  assert.equal(check.ok, false);
  assert.equal(metrics.acceptance.ok, false);
});

test("纯文字口径不一致：spec 与 verify 报告互相校验", () => {
  const storyboard = buildStoryboard(spec);
  const verifyStills = buildVerifyReport(spec, storyboard, { textOnlyShots: 2 });
  const metrics = compute(artifacts({ storyboard, verifyStills }));
  assert.equal(metrics.textOnlyShots, 2);
  assert.ok(metrics.specTextOnlyShots !== metrics.textOnlyShots);
  const check = metrics.acceptance.checks.find((item) => item.id === "textOnly.consistency");
  assert.ok(check);
  assert.equal(check.ok, false);
  assert.equal(metrics.acceptance.ok, false);
});

test("trace 没有 verify.stills：首轮通过率必须是 n/a，不拿最终报告冒充", () => {
  const metrics = compute(artifacts({ trace: buildTrace(spec, { omitVerify: true }) }));
  assert.equal(metrics.stillGate.firstPassRate, null);
  assert.equal(metrics.stillGate.firstPassSource, "unavailable");
  const check = metrics.acceptance.checks.find((item) => item.id === "stillGateFirstPassRate");
  assert.ok(check);
  assert.equal(check.ok, false);
  assert.equal(metrics.acceptance.ok, false);
});

test("修复轮数过高：平均轮数超过红线", () => {
  const metrics = compute(artifacts({ trace: buildTrace(spec, { patchRounds: 4 }) }));
  assert.equal(metrics.fixes.rounds, 4);
  assert.equal(metrics.fixes.avgPerRepairedShot, 4);
  const check = metrics.acceptance.checks.find((item) => item.id === "fixRounds.avg");
  assert.ok(check);
  assert.equal(check.ok, false);
});

test("token / 成本未校准：阈值 null 时不伪造通过或失败", () => {
  const metrics = compute();
  const tokensCheck = metrics.acceptance.checks.find((item) => item.id === "tokensPer60s");
  const costCheck = metrics.acceptance.checks.find((item) => item.id === "costPer60s");
  assert.ok(tokensCheck && costCheck);
  assert.equal(tokensCheck.ok, true);
  assert.match(tokensCheck.detail, /实测后校准/u);
  assert.equal(costCheck.ok, true);
  assert.match(costCheck.detail, /实测后校准/u);
  assert.equal(metrics.usage.platformCost, null);
});

test("渲染耗时超过红线：renderMs 失败", () => {
  const metrics = compute(artifacts({ trace: buildTrace(spec, { videoRenderMs: 500_000 }) }));
  const check = metrics.acceptance.checks.find((item) => item.id === "renderMs");
  assert.ok(check);
  assert.equal(check.ok, false);
});

function failureDetail(checks: Array<{ id: string; ok: boolean; actual: string; redline: string }>): string {
  return checks
    .filter((item) => !item.ok)
    .map((item) => `${item.id}: ${item.actual} (${item.redline})`)
    .join("; ");
}
