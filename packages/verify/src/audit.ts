/**
 * 误报抽查。
 *
 * 验收要求「机检误报率 ≤15%（人工抽查 20 条）」，所以抽样必须可复现：
 * 按规则分层、每条规则轮流取 1 条（先 error 后 warn），固定排序，
 * 同一个 report.json 抽出来的 20 条永远一样。
 */

import { existsSync } from "node:fs";
import path from "node:path";

import { toRelativeEvidencePath } from "./evidencePath";
import type { AuditEntry, AuditSummary, Issue, Severity, VideoResult } from "./types";

const SEVERITY_RANK: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

export interface AuditVerdict {
  verdict: AuditEntry["verdict"];
  note: string;
}

export function sampleIssues(videos: readonly VideoResult[], size = 20): AuditEntry[] {
  // rule → video → issues（每层都固定排序，保证抽样可复现）
  const byRule = new Map<string, Map<string, Issue[]>>();
  for (const video of videos) {
    for (const issue of video.issues) {
      const perVideo = byRule.get(issue.rule) ?? new Map<string, Issue[]>();
      const bucket = perVideo.get(video.id);
      if (bucket) bucket.push(issue);
      else perVideo.set(video.id, [issue]);
      byRule.set(issue.rule, perVideo);
    }
  }

  const rules = [...byRule.keys()].sort();
  for (const rule of rules) {
    const perVideo = byRule.get(rule);
    if (!perVideo) continue;
    for (const bucket of perVideo.values()) {
      bucket.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.timeMs - b.timeMs);
    }
  }

  const picked: Issue[] = [];
  const seen = new Set<string>();
  const order = rules.map((rule) => {
    const perVideo = byRule.get(rule);
    // 视频之间轮流取：同一规则不会只抽到 003 的 issue
    const buckets = [...(perVideo?.entries() ?? [])]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, issues]) => issues);
    const flat: Issue[] = [];
    for (let index = 0; ; index += 1) {
      let advancedThisRound = false;
      for (const bucket of buckets) {
        const issue = bucket[index];
        if (!issue) continue;
        flat.push(issue);
        advancedThisRound = true;
      }
      if (!advancedThisRound) break;
    }
    return { rule, issues: flat };
  });

  let cursor = 0;
  while (picked.length < size) {
    let advanced = false;
    for (const [ruleIndex, entry] of order.entries()) {
      if (entry.issues.length === 0) continue;
      // 每个规则错开起始位置：同一规则不会总抽到同一条视频
      const issue = entry.issues[(cursor + ruleIndex) % entry.issues.length];
      if (!issue || seen.has(issue.id)) continue;
      seen.add(issue.id);
      picked.push(issue);
      advanced = true;
      if (picked.length >= size) break;
    }
    if (!advanced) break;
    cursor += 1;
  }

  return picked.map((issue) => ({
    issueId: issue.id,
    videoId: issue.videoId,
    rule: issue.rule,
    severity: issue.severity,
    timeMs: issue.timeMs,
    shotId: issue.shotId,
    detail: issue.detail,
    evidenceFrame: issue.evidenceFrame,
    evidencePath: issue.evidencePath,
    verdict: "unreviewed",
    note: "",
  }));
}

export function applyVerdicts(entries: readonly AuditEntry[], verdicts: Record<string, AuditVerdict>): AuditEntry[] {
  return entries.map((entry) => {
    const verdict = verdicts[entry.issueId];
    if (!verdict) return entry;
    return { ...entry, verdict: verdict.verdict, note: verdict.note };
  });
}

export function summarizeAudit(entries: readonly AuditEntry[], target = 0.15): AuditSummary {
  const reviewed = entries.filter((entry) => entry.verdict !== "unreviewed");
  const falsePositives = reviewed.filter((entry) => entry.verdict === "false-positive").length;
  return {
    sampled: entries.length,
    reviewed: reviewed.length,
    falsePositives,
    falsePositiveRate: reviewed.length > 0 ? falsePositives / reviewed.length : 0,
    target,
    entries: [...entries],
  };
}

/**
 * 补证据帧：证据预算只覆盖 error 优先的 issue，抽查抽到 warn 时可能没有图。
 * 抽查只有 20 条，这里按需再截一张，保证「每一条都能看图」。
 */
export async function fillMissingEvidence(
  entries: readonly AuditEntry[],
  videos: readonly VideoResult[],
  outDir: string,
  capture: (file: string, timeMs: number, output: string) => Promise<string>,
): Promise<AuditEntry[]> {
  const byId = new Map(videos.map((video) => [video.id, video]));
  const filled: AuditEntry[] = [];

  for (const entry of entries) {
    if (entry.evidencePath) {
      filled.push(entry);
      continue;
    }
    const video = byId.get(entry.videoId);
    if (!video) {
      filled.push(entry);
      continue;
    }
    const name = `${entry.rule}-${String(entry.timeMs).padStart(6, "0")}.jpg`;
    const output = path.join(outDir, "evidence", entry.videoId, name);
    try {
      await capture(video.file, entry.timeMs, output);
      const relative = toRelativeEvidencePath(outDir, output);
      const frame = Math.max(0, Math.round((entry.timeMs / 1000) * Math.max(1, video.metrics.fps)));
      const issue = video.issues.find((item) => item.id === entry.issueId);
      if (issue) {
        issue.evidencePath = relative;
        issue.evidenceFrame = frame;
      }
      filled.push({ ...entry, evidencePath: relative, evidenceFrame: frame });
    } catch {
      filled.push(entry);
    }
  }
  return filled;
}
