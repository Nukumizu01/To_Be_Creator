/**
 * M1 采集主流程：加载任务 + 四份输入 → 计算 → 写 metrics.json / report.md。
 *
 * 这里不生成任何输入；缺文件 / 过期 / 结构不符都抛 `M1InputError`。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT } from "../cases.js";
import { loadM1Tasks } from "./cases.js";
import { loadM1Inputs, type M1LoadedInputs } from "./inputs.js";
import { computeM1Metrics } from "./metrics.js";
import { toM1Markdown } from "./report.js";
import { loadM1Thresholds, M1_THRESHOLDS_PATH } from "./thresholds.js";
import type { M1Metrics, M1Thresholds } from "./types.js";

export interface M1CollectOptions {
  inputDir: string;
  /** 缺省时用输入目录名（必须等于某个 m1-NN）。 */
  caseId?: string;
  outDir?: string;
  thresholdsPath?: string;
  generatedAt?: string;
}

export interface M1CollectResult {
  caseId: string;
  metrics: M1Metrics;
  thresholds: M1Thresholds;
  inputs: M1LoadedInputs;
  markdown: string;
  metricsFile: string;
  reportFile: string;
}

export function resolveCaseId(inputDir: string, caseId: string | undefined, ids: readonly string[]): string {
  const candidate = caseId ?? path.basename(path.resolve(inputDir));
  if (!ids.includes(candidate)) {
    throw new Error(`未知 M1 任务 "${candidate}"；可选：${ids.join(", ")}`);
  }
  return candidate;
}

export function collectM1(options: M1CollectOptions): M1CollectResult {
  const tasks = loadM1Tasks();
  const caseId = resolveCaseId(
    options.inputDir,
    options.caseId,
    tasks.tasks.map((task) => task.id),
  );
  const task = tasks.byId.get(caseId);
  if (!task) throw new Error(`M1 任务索引缺失：${caseId}`);

  const thresholds = loadM1Thresholds(options.thresholdsPath ?? M1_THRESHOLDS_PATH);
  const inputs = loadM1Inputs(options.inputDir);
  const metrics = computeM1Metrics(inputs, task, thresholds, {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    inputs: inputs.files,
    inputDir: path.resolve(options.inputDir),
  });

  const outDir = options.outDir ?? path.join(PACKAGE_ROOT, "out", "m1", caseId);
  mkdirSync(outDir, { recursive: true });
  const metricsFile = path.join(outDir, "metrics.json");
  const reportFile = path.join(outDir, "report.md");
  const markdown = toM1Markdown(metrics);
  writeFileSync(metricsFile, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
  writeFileSync(reportFile, markdown, "utf8");

  return { caseId, metrics, thresholds, inputs, markdown, metricsFile, reportFile };
}
