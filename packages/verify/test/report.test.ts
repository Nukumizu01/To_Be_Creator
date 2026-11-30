import assert from "node:assert/strict";
import { test } from "node:test";

import { renderAuditSheet, renderSummary } from "../src/report";
import { summarizeAudit } from "../src/audit";
import type { AuditEntry, VerifyReport } from "../src/types";

function entry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    issueId: "t1/shot-duration/01",
    videoId: "t1",
    rule: "shot-duration",
    severity: "warn",
    timeMs: 2170,
    shotId: "sh003",
    detail: "镜头 0.33s @ 2.17s（下限 0.80s）",
    evidenceFrame: 65,
    evidencePath: "evidence/t1/shot-duration-002170.jpg",
    verdict: "unreviewed",
    note: "",
    ...overrides,
  };
}

test("抽查单：未复核时给出勾选项与证据图链接，不预填结论", () => {
  const sheet = renderAuditSheet([entry()]);
  assert.ok(sheet.includes("已复核 0/1"));
  assert.ok(sheet.includes("☐ TP / ☐ FP"));
  assert.ok(sheet.includes("](evidence/t1/shot-duration-002170.jpg)"));
  assert.ok(sheet.includes("第 65 帧"));
});

function report(audit: VerifyReport["audit"]): VerifyReport {
  return {
    schema: "verify-report/1",
    generatedAt: "2026-11-30T00:00:00.000Z",
    tool: { package: "@video/verify", version: "0.1.0", sampleFps: 6 },
    input: { source: "t", files: [] },
    videos: [],
    totals: {
      videos: 0,
      issues: 0,
      bySeverity: { error: 0, warn: 0, info: 0 },
      byRule: {
        "shot-duration": 0,
        "info-increment": 0,
        "caption-overflow": 0,
        "black-frame-silence": 0,
        loudness: 0,
        "hook-first-frame": 0,
        "ending-freeze": 0,
        palette: 0,
      },
      durationMs: 0,
      ms: 0,
    },
    ...(audit ? { audit } : {}),
  };
}

test("摘要：未复核时明确写「不声称达标」，不能说成 0% 误报", () => {
  const text = renderSummary(report(summarizeAudit([entry()])));
  assert.ok(text.includes("尚未人工复核"));
  assert.ok(text.includes("不声称达标"));
  assert.ok(!text.includes("误报率 0%"));
});

test("摘要：复核后才计算误报率", () => {
  const reviewed = summarizeAudit([
    entry({ issueId: "a", verdict: "false-positive" }),
    entry({ issueId: "b", verdict: "true-positive" }),
  ]);
  assert.equal(reviewed.reviewed, 2);
  assert.equal(reviewed.falsePositiveRate, 0.5);
  const text = renderSummary(report(reviewed));
  assert.ok(text.includes("误报率 50%"));
});
