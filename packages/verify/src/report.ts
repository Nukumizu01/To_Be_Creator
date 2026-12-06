/**
 * report.json + 人读摘要（SUMMARY.md）。
 *
 * report.json 是机器契约：videos[].issues[] 的每条都带
 * chapterId / shotId / timeMs / evidenceFrame（帧号）/ evidencePath（证据图）。
 * SUMMARY.md 只做索引，不复制全部 issue（几百条时人读会失效）。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  VIDEO_RULE_IDS,
  type AuditEntry,
  type AuditSummary,
  type Severity,
  type VerifyReport,
  type VideoResult,
  type VideoRuleId,
} from "./types";

export interface BuildReportInput {
  source: string;
  files: string[];
  videos: VideoResult[];
  sampleFps: number;
  ms: number;
  audit?: AuditSummary;
}

export function buildReport(input: BuildReportInput): VerifyReport {
  const bySeverity: Record<Severity, number> = { error: 0, warn: 0, info: 0 };
  const byRule = Object.fromEntries(VIDEO_RULE_IDS.map((rule) => [rule, 0])) as Record<VideoRuleId, number>;
  let issues = 0;
  let durationMs = 0;

  for (const video of input.videos) {
    durationMs += video.metrics.durationMs;
    for (const issue of video.issues) {
      issues += 1;
      bySeverity[issue.severity] += 1;
      // VerifyReport 是 verify.video 产物；still 规则不会进入 VideoResult.issues。
      if (issue.stage === "video") byRule[issue.rule as VideoRuleId] += 1;
    }
  }

  return {
    schema: "verify-report/1",
    generatedAt: new Date().toISOString(),
    tool: { package: "@video/verify", version: "0.1.0", sampleFps: input.sampleFps },
    input: { source: input.source, files: input.files },
    videos: input.videos,
    totals: {
      videos: input.videos.length,
      issues,
      bySeverity,
      byRule,
      durationMs,
      ms: input.ms,
    },
    ...(input.audit ? { audit: input.audit } : {}),
  };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(0)}%`;
}

function severityCell(video: VideoResult): string {
  const error = video.issues.filter((issue) => issue.severity === "error").length;
  const warn = video.issues.filter((issue) => issue.severity === "warn").length;
  const info = video.issues.filter((issue) => issue.severity === "info").length;
  return `${error} / ${warn}${info > 0 ? ` / ${info}` : ""}`;
}

export function renderSummary(report: VerifyReport): string {
  const lines: string[] = [];
  const { totals } = report;

  lines.push("# 评审报告（8 条机检 + VLM 六维）");
  lines.push("");
  lines.push(`- 生成：${report.generatedAt}`);
  lines.push(`- 样本：${totals.videos} 条 / 总时长 ${(totals.durationMs / 60000).toFixed(1)} min / 处理耗时 ${(totals.ms / 1000).toFixed(1)}s`);
  lines.push(`- 机检问题：${totals.issues} 条（error ${totals.bySeverity.error} · warn ${totals.bySeverity.warn} · info ${totals.bySeverity.info}）`);
  lines.push("- 口径：机检是硬门槛，VLM 六维只做参考；播放量不参与任何判定。");
  lines.push("");

  lines.push("## 1. 跑分表");
  lines.push("");
  lines.push("| # | 视频 | 时长 | 镜头 | ASL | 主色 | LUFS | 机检 err/warn | VLM 总分 | 判定 |");
  lines.push("|---|------|------|------|-----|------|------|----------------|----------|------|");
  for (const [index, video] of report.videos.entries()) {
    lines.push(
      `| ${index + 1} | ${video.id} | ${(video.metrics.durationMs / 1000).toFixed(1)}s | ${video.metrics.shotCount} | ${(video.metrics.aslMs / 1000).toFixed(2)}s | ${video.metrics.dominantColors.length} | ${video.metrics.measuredLufs?.toFixed(1) ?? "—"} | ${severityCell(video)} | ${video.vlm.total ?? "—"} | ${video.vlm.verdict ?? "—"} |`,
    );
  }
  lines.push("");

  lines.push("## 2. 8 条规则命中");
  lines.push("");
  lines.push("| 规则 | 命中 | 说明 |");
  lines.push("|------|------|------|");
  const checkIndex = report.videos[0]?.checks ?? [];
  for (const rule of VIDEO_RULE_IDS) {
    const outcome = checkIndex.find((check) => check.rule === rule);
    lines.push(`| ${outcome?.label ?? rule} | ${totals.byRule[rule]} | ${outcome?.detail ?? ""} |`);
  }
  lines.push("");
  lines.push("> 上表的「说明」只展示第 1 条样本的实测值，逐条实测在 report.json 的 videos[].checks[]。");
  lines.push("");

  lines.push("## 3. 每条样本的关键问题（各取前 4 条，按严重度/时间）");
  lines.push("");
  for (const video of report.videos) {
    lines.push(`### ${video.id} · ${video.file}`);
    if (video.issues.length === 0) {
      lines.push("- 机检 8 条全部通过。");
      lines.push("");
      continue;
    }
    const rank: Record<Severity, number> = { error: 0, warn: 1, info: 2 };
    const top = [...video.issues]
      .sort((a, b) => rank[a.severity] - rank[b.severity] || a.timeMs - b.timeMs)
      .slice(0, 4);
    for (const issue of top) {
      lines.push(
        `- \`${issue.severity}\` **${issue.rule}** @ ${(issue.timeMs / 1000).toFixed(2)}s（${issue.chapterId}/${issue.shotId}）：${issue.detail}`,
      );
      if (issue.evidencePath) lines.push(`  - 证据帧：\`${issue.evidencePath}\`（第 ${issue.evidenceFrame} 帧）`);
    }
    lines.push("");
  }

  lines.push("## 4. VLM 六维（good-vido rubric 锚点）");
  lines.push("");
  const columns = ["选题", "动效工艺", "质感细节", "技术风格", "创意惊艳", "设计排版"];
  lines.push(`| 视频 | ${columns.join(" | ")} | 总分 | 归零维 | 小结 |`);
  lines.push(`|------|${columns.map(() => "---").join("|")}|------|--------|------|`);
  for (const video of report.videos) {
    if (video.vlm.status !== "ok") {
      lines.push(`| ${video.id} | — | — | — | — | — | — | ${video.vlm.status === "skipped" ? "未配置 VLM" : `失败：${video.vlm.error ?? ""}`} |`);
      continue;
    }
    const cells = ["topic", "motion", "texture", "style", "idea", "layout"].map((key) => {
      const score = video.vlm.scores[key as keyof typeof video.vlm.scores]?.score;
      return score === undefined ? "—" : String(score);
    });
    const zeros = Object.entries(video.vlm.scores)
      .filter(([, value]) => (value?.score ?? 5) <= 1)
      .map(([key]) => key)
      .join(",");
    lines.push(
      `| ${video.id} | ${cells.join(" | ")} | ${video.vlm.total ?? "—"} | ${zeros || "—"} | ${(video.vlm.summary ?? "").replace(/\|/g, "/")} |`,
    );
  }
  lines.push("");

  if (report.audit) {
    const audit = report.audit;
    lines.push("## 5. 误报抽查");
    lines.push("");
    if (audit.reviewed === 0) {
      lines.push(
        `- 抽样 ${audit.sampled} 条，**尚未人工复核**（0/${audit.sampled}）。误报率待填 \`AUDIT.md\` / \`verdicts.json\` 后计算，当前不声称达标。`,
      );
    } else {
      lines.push(
        `- 抽样 ${audit.sampled} 条，已复核 ${audit.reviewed} 条，误报 ${audit.falsePositives} 条 → **误报率 ${pct(audit.falsePositiveRate)}**（目标 ≤${pct(audit.target)}）`,
      );
    }
    lines.push("");
    lines.push("| issue | 规则 | 时间 | 判定 | 备注 |");
    lines.push("|-------|------|------|------|------|");
    for (const entry of report.audit.entries) {
      lines.push(
        `| ${entry.issueId} | ${entry.rule} | ${(entry.timeMs / 1000).toFixed(2)}s | ${entry.verdict} | ${entry.note.replace(/\|/g, "/")} |`,
      );
    }
    lines.push("");
  }

  lines.push("## 6. 产物");
  lines.push("");
  lines.push("- `report.json`：全量 issue（chapterId / shotId / timeMs / severity / rule / evidenceFrame / evidencePath / suggestion / confidence）");
  lines.push("- `SUMMARY.md`：本文件");
  lines.push("- `evidence/<videoId>/*.jpg`：证据帧（issue 的 timeMs 处的实际画面）");
  lines.push("- `vlm/<videoId>/*.jpg`：9 张均匀采样帧（VLM 的输入）");
  lines.push("");
  return lines.join("\n");
}

export interface WrittenReport {
  jsonFile: string;
  summaryFile: string;
}

/**
 * 抽查单：给 PM/人工看的 20 条 issue + 证据帧。
 * 判定不在这里填，统一写 `verdicts.json`，再由 `--audit-verdicts` 回填，
 * 避免「机器自己说自己是真阳性」。
 */
export function renderAuditSheet(entries: readonly AuditEntry[]): string {
  const reviewed = entries.filter((entry) => entry.verdict !== "unreviewed").length;
  const lines: string[] = [];

  lines.push("# 误报抽查单（人工填写）");
  lines.push("");
  lines.push(`- 抽样：${entries.length} 条（按「规则 × 视频」轮流、error 优先，确定性可复现）`);
  lines.push(`- 当前状态：已复核 ${reviewed}/${entries.length}`);
  lines.push("");
  lines.push("## 怎么填");
  lines.push("");
  lines.push("把判定写进同目录的 `verdicts.json`：");
  lines.push("");
  lines.push("```json");
  lines.push('{');
  lines.push('  "002/shot-duration/01": { "verdict": "true-positive", "note": "2.17s 处确实只有 0.33s" },');
  lines.push('  "003/palette/01": { "verdict": "false-positive", "note": "证据帧里主色只有 2 个" }');
  lines.push("}");
  lines.push("```");
  lines.push("");
  lines.push("```bash");
  lines.push("pnpm --filter @video/verify verify -- --from-report out/samples/report.json \\");
  lines.push("  --out out/samples --audit 20 --audit-verdicts out/samples/verdicts.json");
  lines.push("```");
  lines.push("");
  lines.push("> 判定只认「这条 issue 描述的事实在该时间点是否成立」，不评价样本好坏。");
  lines.push("");
  lines.push("## 抽查清单");
  lines.push("");
  lines.push("| # | issue | 规则 | 时间 | 镜头 | 严重度 | 机检结论 | 判定 |");
  lines.push("|---|-------|------|------|------|--------|----------|------|");
  for (const [index, entry] of entries.entries()) {
    const issue = entry.issueId;
    const verdict = entry.verdict === "unreviewed" ? "☐ TP / ☐ FP" : entry.verdict;
    lines.push(
      `| ${index + 1} | \`${issue}\` | ${entry.rule} | ${(entry.timeMs / 1000).toFixed(2)}s | ${entry.shotId} | ${entry.severity} | ${entry.detail.replace(/\|/g, "/")} | ${verdict} |`,
    );
  }
  lines.push("");
  lines.push("## 证据帧");
  lines.push("");
  for (const entry of entries) {
    lines.push(`### ${entry.issueId}`);
    lines.push("");
    if (entry.evidencePath) {
      lines.push(`![${entry.issueId}](${entry.evidencePath})`);
    } else {
      lines.push("（这条没有证据帧：超出每片 24 张的预算，可用 `--max-evidence` 调大后重跑）");
    }
    lines.push("");
    lines.push(`- 规则：${entry.rule}`);
    lines.push(`- 时间：${(entry.timeMs / 1000).toFixed(2)}s（${entry.shotId}${entry.evidenceFrame === null ? "" : ` · 第 ${entry.evidenceFrame} 帧`}）`);
    lines.push(`- 机检结论：${entry.detail}`);
    lines.push(`- 备注：${entry.note || "—"}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function writeAuditSheet(entries: readonly AuditEntry[], outDir: string): string {
  mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "AUDIT.md");
  writeFileSync(file, renderAuditSheet(entries), "utf8");
  return file;
}

export function writeReport(report: VerifyReport, outDir: string): WrittenReport {
  mkdirSync(outDir, { recursive: true });
  const jsonFile = path.join(outDir, "report.json");
  const summaryFile = path.join(outDir, "SUMMARY.md");
  writeFileSync(jsonFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(summaryFile, renderSummary(report), "utf8");
  return { jsonFile, summaryFile };
}
