/**
 * CLI：
 *   pnpm --filter @video/verify verify -- --input D:\Project\VedioCreation\videos --out out/samples
 *
 * 选项：
 *   --input <dir|file>      样本目录或单个 mp4（默认 D:\Project\VedioCreation\videos）
 *   --out <dir>             报告目录（默认 packages/verify/out/samples）
 *   --only 002,003          只跑指定 id
 *   --limit 3               只跑前 N 条（试跑用）
 *   --sample-fps 6          采样帧率
 *   --max-issues 40         每条规则最多列出多少条 issue
 *   --max-evidence 24       每条视频最多多少张证据帧
 *   --no-vlm                跳过 VLM
 *   --vlm-base-url/--vlm-model/--vlm-api-key  覆盖环境变量
 *   --audit 20              抽样 N 条做误报复核（写 audit.json）
 *   --audit-verdicts <file> 回填人工判定 { "<issueId>": { "verdict": "true-positive"|"false-positive", "note": "" } }
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyVerdicts, fillMissingEvidence, sampleIssues, summarizeAudit, type AuditVerdict } from "./audit";
import { captureFrameFromVideo } from "./evidence";
import { findUnsafeEvidencePaths } from "./evidencePath";
import { buildReport, writeAuditSheet, writeReport } from "./report";
import { DEFAULT_OPTIONS, verifyVideo, type VerifyOptions } from "./pipeline";
import { loadVlmConfig } from "./vlm";
import type { AuditEntry, VideoResult, VerifyReport } from "./types";

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const result: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    if (key.startsWith("no-")) {
      result[key.slice(3)] = false;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      result[key] = true;
    } else {
      result[key] = next;
      i += 1;
    }
  }
  return result;
}

function asString(value: string | boolean | undefined, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: string | boolean | undefined, fallback: number): number {
  if (typeof value !== "string") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const args = parseArgs(process.argv.slice(2));
const input = path.resolve(asString(args["input"], "D:\\Project\\VedioCreation\\videos"));
const outDir = path.resolve(asString(args["out"], path.join("out", "samples")));
const sampleFps = asNumber(args["sample-fps"], DEFAULT_OPTIONS.sampleFps);
const maxIssuesPerRule = asNumber(args["max-issues"], DEFAULT_OPTIONS.maxIssuesPerRule);
const maxEvidence = asNumber(args["max-evidence"], DEFAULT_OPTIONS.maxEvidence);
const withVlm = args["vlm"] !== false;
const only = asString(args["only"], "")
  .split(/[,\s]+/)
  .map((item) => item.trim())
  .filter(Boolean);
const limit = asNumber(args["limit"], 0);

function listVideos(target: string): string[] {
  if (!existsSync(target)) throw new Error(`输入不存在：${target}`);
  if (statSync(target).isFile()) return [target];
  return readdirSync(target)
    .filter((name) => name.toLowerCase().endsWith(".mp4"))
    .sort()
    .map((name) => path.join(target, name));
}

/** 抽样 + 补证据帧 + 回填人工判定，写 audit.json 和 report.audit。 */
async function runAudit(report: VerifyReport, size: number, verdictFile: string): Promise<void> {
  let entries = sampleIssues(report.videos, size);
  entries = await fillMissingEvidence(entries, report.videos, outDir, (file: string, timeMs: number, output: string) =>
    captureFrameFromVideo(file, timeMs, output, { width: DEFAULT_OPTIONS.evidenceWidth }),
  );
  if (verdictFile && existsSync(verdictFile)) {
    const verdicts = JSON.parse(readFileSync(verdictFile, "utf8")) as Record<string, AuditVerdict>;
    entries = applyVerdicts(entries, verdicts);
  }
  report.audit = summarizeAudit(entries);
  writeFileSync(
    path.join(outDir, "audit.json"),
    `${JSON.stringify({ entries, reviewFile: verdictFile || null }, null, 2)}\n`,
    "utf8",
  );
  const sheet = writeAuditSheet(entries, outDir);
  console.log(`抽查单：${sheet}`);
}

/** 写报告前的最后一道闸：evidencePath 必须是安全的相对路径。 */
function assertReportEvidencePaths(report: VerifyReport): void {
  const problems = findUnsafeEvidencePaths(report);
  if (problems.length === 0) return;
  for (const problem of problems.slice(0, 20)) {
    console.error(`非法 evidencePath：${problem.videoId} ${problem.issueId ?? "(video)"} ${problem.evidencePath}`);
  }
  throw new Error(`${problems.length} 条 evidencePath 不合规，拒绝写报告`);
}

// 只重算抽查/摘要：读已有 report.json，不重新解视频（改判定时用，别重跑 6 分钟）
const fromReport = asString(args["from-report"], "");
if (fromReport) {
  const report = JSON.parse(readFileSync(fromReport, "utf8")) as VerifyReport;
  const auditSize = asNumber(args["audit"], 20);
  await runAudit(report, auditSize, asString(args["audit-verdicts"], ""));
  assertReportEvidencePaths(report);
  const written = writeReport(report, outDir);
  console.log(`报告：${written.jsonFile}`);
  console.log(`摘要：${written.summaryFile}`);
  if (report.audit) {
    const audit = report.audit;
    console.log(
      audit.reviewed === 0
        ? `抽查 ${audit.sampled} 条 / 尚未复核（误报率待人工填写，见 AUDIT.md）`
        : `抽查 ${audit.sampled} 条 / 复核 ${audit.reviewed} 条 / 误报 ${audit.falsePositives} 条 → ${(audit.falsePositiveRate * 100).toFixed(0)}%`,
    );
  }
  process.exit(0);
}

const files = listVideos(input).filter((file) => {
  if (only.length === 0) return true;
  const id = path.basename(file, path.extname(file));
  return only.includes(id);
});
if (limit > 0) files.splice(limit);
if (files.length === 0) throw new Error("没有找到可评审的 mp4");

const vlm = withVlm
  ? loadVlmConfig(process.env, {
      baseUrl: typeof args["vlm-base-url"] === "string" ? args["vlm-base-url"] : undefined,
      model: typeof args["vlm-model"] === "string" ? args["vlm-model"] : undefined,
      apiKey: typeof args["vlm-api-key"] === "string" ? args["vlm-api-key"] : undefined,
    })
  : null;

const options: VerifyOptions = {
  sampleFps,
  sampleWidth: DEFAULT_OPTIONS.sampleWidth,
  maxIssuesPerRule,
  maxEvidence,
  evidenceWidth: DEFAULT_OPTIONS.evidenceWidth,
  withVlm,
  vlm,
  outDir,
  log: (message) => console.log(message),
};

console.log(
  `评审 ${files.length} 条 · 采样 ${sampleFps}fps · VLM ${vlm ? vlm.model : withVlm ? "未配置（跳过）" : "关闭"} · 输出 ${outDir}`,
);

const started = Date.now();
const videos: VideoResult[] = [];
const failures: Array<{ file: string; error: string }> = [];

for (const [index, file] of files.entries()) {
  const id = path.basename(file, path.extname(file));
  console.log(`\n[${index + 1}/${files.length}] ${id}`);
  try {
    const result = await verifyVideo(file, id, options);
    videos.push(result);
    console.log(
      `  完成 ${(result.ms / 1000).toFixed(1)}s · ${result.issues.length} issue · 证据帧 ${result.issues.filter((issue) => issue.evidencePath).length}`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push({ file, error: message });
    console.error(`  失败：${message}`);
  }
}

const totalMs = Date.now() - started;
const report = buildReport({
  source: input,
  files,
  videos,
  sampleFps,
  ms: totalMs,
});

const auditSize = asNumber(args["audit"], 0);
if (auditSize > 0) {
  await runAudit(report, auditSize, asString(args["audit-verdicts"], ""));
}

assertReportEvidencePaths(report);
const written = writeReport(report, outDir);
console.log(`\n报告：${written.jsonFile}`);
console.log(`摘要：${written.summaryFile}`);
console.log(
  `问题 ${report.totals.issues} 条（error ${report.totals.bySeverity.error} / warn ${report.totals.bySeverity.warn}）· 耗时 ${(totalMs / 1000).toFixed(1)}s`,
);
if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} 条：`);
  for (const failure of failures) console.error(`- ${path.basename(failure.file)}：${failure.error}`);
  process.exitCode = 1;
}
