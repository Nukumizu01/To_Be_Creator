/**
 * 一条命令跑完：`pnpm eval`（根目录）→ `tsx src/cli.ts`。
 *
 * 退出码：`--gate` 且门禁失败 → 1；其余情况 0（报告仍然写盘）。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { contentHash } from "@video/spec";
import { buildMetrics, evaluateGate } from "./aggregate.js";
import { loadGoldenSet, PACKAGE_ROOT } from "./cases.js";
import { gradeContract, toCaseResult } from "./graders/contract.js";
import { runRenderProbe } from "./graders/render.js";
import { resolveProducer } from "./producer/index.js";
import { printSummary, toMarkdown } from "./report.js";
import {
  ThresholdsSchema,
  type CaseResult,
  type Issue,
  type ProducedArtifact,
  type Report,
  type Thresholds,
} from "./types.js";

interface Options {
  gate: boolean;
  record: boolean;
  render: string;
  outDir: string;
  baselinePath: string;
  thresholdsPath: string;
  producer: string;
  quiet: boolean;
  compareTiming: boolean;
  splitDate: string;
  acceptProducerSwitch: boolean;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseArgs(argv: readonly string[]): Options {
  const options: Options = {
    gate: false,
    record: false,
    render: "domain",
    outDir: path.join(PACKAGE_ROOT, "out"),
    baselinePath: path.join(PACKAGE_ROOT, "baseline", "report.json"),
    thresholdsPath: path.join(PACKAGE_ROOT, "thresholds.json"),
    producer: "stub",
    quiet: false,
    compareTiming: false,
    splitDate: today(),
    acceptProducerSwitch: false,
  };

  for (const arg of argv) {
    if (arg === "--gate") options.gate = true;
    else if (arg === "--record") options.record = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg === "--timing-baseline") options.compareTiming = true;
    else if (arg === "--accept-producer-switch") options.acceptProducerSwitch = true;
    else if (arg.startsWith("--split-date=")) options.splitDate = arg.slice("--split-date=".length);
    else if (arg.startsWith("--render=")) options.render = arg.slice("--render=".length);
    else if (arg.startsWith("--out=")) options.outDir = path.resolve(arg.slice("--out=".length));
    else if (arg.startsWith("--baseline=")) options.baselinePath = path.resolve(arg.slice("--baseline=".length));
    else if (arg.startsWith("--thresholds=")) options.thresholdsPath = path.resolve(arg.slice("--thresholds=".length));
    else if (arg.startsWith("--producer=")) options.producer = arg.slice("--producer=".length);
    else if (arg.startsWith("--")) throw new Error(`未知参数：${arg}`);
  }

  if (!/^\d{4}-\d{2}-\d{2}$/u.test(options.splitDate)) {
    throw new Error(`--split-date 必须是 YYYY-MM-DD，收到：${options.splitDate}`);
  }
  return options;
}

function loadThresholds(file: string): Thresholds {
  const parsed = ThresholdsSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`thresholds.json 校验失败：${detail}`);
  }
  return parsed.data;
}

/** 读基线；旧文件没有 producerKind / splitDate 时按 stub + 生成日补齐，保证向后兼容。 */
function loadBaseline(file: string): Report | null {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Report;
    const splitDate = raw.producerSplitDate ?? (raw.generatedAt ?? "").slice(0, 10) ?? "unknown";
    return {
      ...raw,
      environment: { ...raw.environment, producerKind: raw.environment?.producerKind ?? "stub" },
      producerSplitDate: splitDate || "unknown",
    };
  } catch {
    return null;
  }
}

/** 决策：stub → live 覆盖基线前，先用 tag/commit 保留旧基线；本函数只做「拒绝 + 提示」。 */
function assertRecordSwitchSafe(options: Options, producerKind: "stub" | "live", baseline: Report | null): void {
  if (!options.record || !baseline) return;
  const baselineKind = baseline.environment.producerKind ?? "stub";
  if (baselineKind === producerKind || options.acceptProducerSwitch) return;
  throw new Error(
    [
      `拒绝覆盖不同 producer 的基线（旧=${baselineKind}，新=${producerKind}）。`,
      `按决策：先 git tag baseline-${baselineKind}-${baseline.producerSplitDate} 保留旧基线，`,
      `再带 --accept-producer-switch 重跑 --record；旧文件会自动归档到 baseline/archive/。`,
    ].join(""),
  );
}

function archiveBaseline(options: Options, producerKind: "stub" | "live", baseline: Report | null): void {
  if (!options.record || !baseline) return;
  const baselineKind = baseline.environment.producerKind ?? "stub";
  if (baselineKind === producerKind) return;
  const dir = path.join(path.dirname(options.baselinePath), "archive");
  mkdirSync(dir, { recursive: true });
  const stamp = `${baselineKind}-${baseline.producerSplitDate}`;
  const file = path.join(dir, `${stamp}.json`);
  writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
  console.log(`旧基线已归档：${path.relative(PACKAGE_ROOT, file)}（建议 git tag baseline-${stamp}）`);
}

function selectRenderCases(cases: readonly { id: string; domain: string }[], mode: string): string[] {
  if (mode === "off") return [];
  if (mode === "all") return cases.map((item) => item.id);
  if (mode === "domain") {
    const seen = new Set<string>();
    const picked: string[] = [];
    for (const item of cases) {
      if (seen.has(item.domain)) continue;
      seen.add(item.domain);
      picked.push(item.id);
    }
    return picked;
  }
  if (mode === "1") return cases.slice(0, 1).map((item) => item.id);
  const count = Number(mode);
  if (Number.isInteger(count) && count > 0) return cases.slice(0, count).map((item) => item.id);
  throw new Error(`--render 只接受 off | 1 | domain | all | 正整数，收到：${mode}`);
}

function addRenderIssues(result: CaseResult): void {
  const probe = result.render;
  if (!probe) return;
  const issues = result.issues;

  if (probe.renderError) {
    issues.push(major("RENDER_FAILED", probe.renderError.slice(0, 400)));
  } else {
    if (probe.consistency.ratio < 1 || !probe.consistency.mp4FramesEqual || !probe.consistency.shotKeysStable) {
      issues.push(
        major(
          "RENDER_INCONSISTENT",
          `同 spec 一致性 ${probe.consistency.framesMatched}/${probe.consistency.framesCompared}，` +
            `mp4 帧数一致=${probe.consistency.mp4FramesEqual}，props 哈希一致=${probe.consistency.shotKeysStable}`,
          `${probe.chapterId}`,
        ),
      );
    }
    if (!probe.captions.ok) {
      issues.push(major("M3_CAPTION_OVERFLOW", `字幕结构异常：${probe.captions.failures.join("; ")}`));
    }
    if (!probe.loudness) {
      issues.push(major("M5_LOUDNESS_MISSING", "终混没有测到响度（loudnorm 未执行）"));
    } else {
      if (Math.abs(probe.loudness.lufs - -14) > 1.5) {
        issues.push(major("M5_LOUDNESS", `响度 ${probe.loudness.lufs.toFixed(2)} LUFS，偏离 -14±1.5`));
      }
      if (probe.loudness.truePeakDb > -1.0) {
        issues.push(major("M5_TRUE_PEAK", `真峰值 ${probe.loudness.truePeakDb.toFixed(2)} dB，需 ≤-1.0`));
      }
    }
  }

  result.pass = issues.every((issue) => issue.severity !== "major");
}

function major(code: string, message: string, where?: string): Issue {
  return { code, message, severity: "major", ...(where ? { where } : {}) };
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const started = Date.now();

  // 默认 stub；live 是显式开关。未接入时在跑任何 case 之前失败，避免静默回退。
  const producer = resolveProducer(options.producer);
  await producer.ready();

  const thresholds = loadThresholds(options.thresholdsPath);
  const golden = loadGoldenSet();
  const renderedCases = new Set(selectRenderCases(golden.cases, options.render));

  // 基线先读、先做 producer 切换检查：避免跑完 20 条渲染才发现要归档旧基线。
  const baseline = loadBaseline(options.baselinePath);
  assertRecordSwitchSafe(options, producer.name, baseline);

  const results: CaseResult[] = [];
  const artifacts = new Map<string, ProducedArtifact>();
  for (const caseItem of golden.cases) {
    const artifact = await producer.produce(caseItem);
    artifacts.set(caseItem.id, artifact);
    const grade = gradeContract(caseItem, artifact);
    const result = toCaseResult(
      caseItem,
      artifact,
      grade,
      artifact.usage ?? { tokensIn: 0, tokensOut: 0, credits: 0 },
      contentHash(artifact.spec),
    );
    results.push(result);
  }

  // 渲染串行：AGENTS.md 本机约束（TTS 与渲染不并发，渲染并发固定 2）
  for (const result of results) {
    if (!renderedCases.has(result.id)) continue;
    const artifact = artifacts.get(result.id)!;
    process.stdout.write(`渲染探针 ${result.id} … `);
    try {
      const probe = await runRenderProbe(
        artifact.spec,
        result.id,
        path.join(options.outDir, "render", result.id),
        {
          previewFrames: thresholds.preview.frames,
          renderFrames: thresholds.render.frames,
          scale: 0.5,
          log: () => undefined,
        },
      );
      result.render = probe;
      console.log(`完成（预览 ${probe.previewMs}ms / 渲染 ${probe.renderMs}ms / 一致 ${probe.consistency.framesMatched}/${probe.consistency.framesCompared}）`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log("失败");
      result.render = {
        caseId: result.id,
        chapterId: "ch01",
        scale: 0.5,
        size: { width: 0, height: 0 },
        frames: { preview: thresholds.preview.frames, render: thresholds.render.frames },
        previewMs: 0,
        renderMs: 0,
        consistency: {
          framesCompared: 0,
          framesMatched: 0,
          ratio: 0,
          shotKeysStable: false,
          mp4FramesEqual: false,
        },
        loudness: null,
        captions: { pages: 0, ok: false, failures: [message.slice(0, 200)] },
        renderError: message,
      };
    }
    addRenderIssues(result);
  }

  // 没渲染的 case 也要把 render 相关的通过判定说清楚：契约层已判过，渲染层未采样
  const metrics = buildMetrics(results, Date.now() - started);

  const gate = evaluateGate({
    cases: results,
    metrics,
    thresholds,
    baseline,
    renderedCases: [...renderedCases],
    compareTiming: options.compareTiming,
    producerKind: producer.name,
    producerSplitDate: options.splitDate,
  });

  const report: Report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      cpus: os.cpus().length,
      producer: producer.label,
      producerKind: producer.name,
    },
    producerSplitDate: options.splitDate,
    renderedCases: [...renderedCases],
    cases: results,
    metrics,
    thresholds,
    gate,
  };

  mkdirSync(options.outDir, { recursive: true });
  const jsonFile = path.join(options.outDir, "report.json");
  const mdFile = path.join(options.outDir, "report.md");
  writeFileSync(jsonFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(mdFile, toMarkdown(report), "utf8");

  if (options.record) {
    archiveBaseline(options, producer.name, baseline);
    mkdirSync(path.dirname(options.baselinePath), { recursive: true });
    writeFileSync(options.baselinePath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    const baselineMd = options.baselinePath.replace(/\.json$/u, ".md");
    writeFileSync(baselineMd, toMarkdown(report), "utf8");
  }

  if (!options.quiet) printSummary(report);
  console.log(`报告：${path.relative(PACKAGE_ROOT, mdFile)} · ${path.relative(PACKAGE_ROOT, jsonFile)}`);
  console.log(`golden set 哈希：${golden.hash} · 基线：${baseline ? path.basename(options.baselinePath) : "无"}`);

  return options.gate && !gate.ok ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  });
