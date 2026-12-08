/**
 * `pnpm --filter @video/eval m1:collect -- --input=<dir> --case=m1-01`
 *
 * 输入目录必须包含：spec.json / storyboard.json / verify-stills.json / trace.jsonl。
 * 输出：<out>/metrics.json + <out>/report.md。
 *
 * `--gate` 时 M1 验收失败退出码 1；不带 `--gate` 只出报告，不阻塞。
 */

import path from "node:path";
import { PACKAGE_ROOT } from "../src/cases.js";
import { collectM1 } from "../src/m1/collect.js";
import { M1InputError } from "../src/m1/inputs.js";

interface Options {
  inputDir: string | null;
  caseId: string | null;
  outDir: string | null;
  thresholdsPath: string | null;
  gate: boolean;
  quiet: boolean;
}

function parseArgs(argv: readonly string[]): Options {
  const options: Options = {
    inputDir: null,
    caseId: null,
    outDir: null,
    thresholdsPath: null,
    gate: false,
    quiet: false,
  };
  for (const arg of argv) {
    if (arg === "--gate") options.gate = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg.startsWith("--input=")) options.inputDir = path.resolve(arg.slice("--input=".length));
    else if (arg.startsWith("--case=")) options.caseId = arg.slice("--case=".length);
    else if (arg.startsWith("--out=")) options.outDir = path.resolve(arg.slice("--out=".length));
    else if (arg.startsWith("--thresholds=")) {
      options.thresholdsPath = path.resolve(arg.slice("--thresholds=".length));
    } else if (arg.startsWith("--")) throw new Error(`未知参数：${arg}`);
  }
  if (!options.inputDir) throw new Error("缺少 --input=<dir>");
  return options;
}

function printSummary(result: ReturnType<typeof collectM1>): void {
  const { metrics } = result;
  const lines: string[] = [];
  lines.push("");
  lines.push("=== M1 指标报告 ===");
  lines.push(
    `${metrics.caseId} · ${metrics.durationSec.toFixed(1)}s · ${metrics.shots} 镜 · block ${metrics.blocks.kinds} 种 · beat ${metrics.beatTypesSeen.length}/8`,
  );
  lines.push(
    `纯文字 ${metrics.textOnlyShots} · 锚点 ${(metrics.anchor.passRate * 100).toFixed(1)}% · 复读 ${(metrics.repetition.rate * 100).toFixed(1)}% · 静帧首轮 ${
      metrics.stillGate.firstPassRate === null ? "n/a" : `${(metrics.stillGate.firstPassRate * 100).toFixed(1)}%`
    }`,
  );
  lines.push(
    `修复 ${metrics.fixes.rounds}/${metrics.fixes.repairedShots}=${metrics.fixes.avgPerRepairedShot.toFixed(2)} · 工具 ${metrics.tools.calls}（${metrics.tools.per60s.toFixed(1)}/60s）· tokens ${metrics.usage.tokens} · 渲染 ${
      metrics.timing.videoRenderMs === null ? "n/a" : `${(metrics.timing.videoRenderMs / 1000).toFixed(1)}s`
    }`,
  );
  lines.push(`验收：${metrics.acceptance.ok ? "通过 ✅" : "失败 ❌"}（${metrics.acceptance.checks.filter((item) => item.ok).length}/${metrics.acceptance.checks.length}）`);
  for (const failure of metrics.acceptance.checks.filter((item) => !item.ok)) {
    lines.push(`  - ${failure.id}: ${failure.actual}（红线 ${failure.redline}）${failure.detail}`);
  }
  lines.push("");
  console.log(lines.join("\n"));
}

function main(): number {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  try {
    const result = collectM1({
      inputDir: options.inputDir!,
      ...(options.caseId ? { caseId: options.caseId } : {}),
      ...(options.outDir ? { outDir: options.outDir } : {}),
      ...(options.thresholdsPath ? { thresholdsPath: options.thresholdsPath } : {}),
    });
    if (!options.quiet) printSummary(result);
    console.log(`报告：${path.relative(PACKAGE_ROOT, result.reportFile)} · ${path.relative(PACKAGE_ROOT, result.metricsFile)}`);
    return options.gate && !result.metrics.acceptance.ok ? 1 : 0;
  } catch (error) {
    if (error instanceof M1InputError) {
      console.error(`[${error.code}] ${error.message}`);
      return 1;
    }
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    return 1;
  }
}

process.exitCode = main();
