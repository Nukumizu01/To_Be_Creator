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
import { produceStub } from "./producer/stub.js";
import { printSummary, toMarkdown } from "./report.js";
import {
  ThresholdsSchema,
  type CaseResult,
  type Issue,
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
  };

  for (const arg of argv) {
    if (arg === "--gate") options.gate = true;
    else if (arg === "--record") options.record = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg === "--timing-baseline") options.compareTiming = true;
    else if (arg.startsWith("--render=")) options.render = arg.slice("--render=".length);
    else if (arg.startsWith("--out=")) options.outDir = path.resolve(arg.slice("--out=".length));
    else if (arg.startsWith("--baseline=")) options.baselinePath = path.resolve(arg.slice("--baseline=".length));
    else if (arg.startsWith("--thresholds=")) options.thresholdsPath = path.resolve(arg.slice("--thresholds=".length));
    else if (arg.startsWith("--producer=")) options.producer = arg.slice("--producer=".length);
    else if (arg.startsWith("--")) throw new Error(`未知参数：${arg}`);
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

  if (options.producer !== "stub") {
    throw new Error(
      `producer=${options.producer} 尚未接入：仓库目前只有 offline-stub（不调 LLM / TTS）。` +
        `live producer 落地前，任何通过率都只代表契约/渲染/门禁，不代表模型质量。` +
        `接入点在 src/producer/live.ts + cli.ts 的 producer 选择（见 README §6）。`,
    );
  }

  const thresholds = loadThresholds(options.thresholdsPath);
  const golden = loadGoldenSet();
  const renderedCases = new Set(selectRenderCases(golden.cases, options.render));

  const results: CaseResult[] = [];
  const artifacts = new Map<string, ReturnType<typeof produceStub>>();
  for (const caseItem of golden.cases) {
    const artifact = produceStub(caseItem);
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

  let baseline: Report | null = null;
  try {
    baseline = JSON.parse(readFileSync(options.baselinePath, "utf8")) as Report;
  } catch {
    baseline = null;
  }

  const gate = evaluateGate({
    cases: results,
    metrics,
    thresholds,
    baseline,
    renderedCases: [...renderedCases],
    compareTiming: options.compareTiming,
  });

  const report: Report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      cpus: os.cpus().length,
      producer: "offline-stub（不调 LLM / TTS）",
    },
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
