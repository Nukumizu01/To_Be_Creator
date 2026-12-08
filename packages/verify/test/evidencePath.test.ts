import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import {
  toRelativeEvidencePath,
  isSafeEvidencePath,
  resolveEvidencePath,
  findUnsafeEvidencePaths,
} from "../src/evidencePath";
import type { VerifyReport } from "../src/types";

const reportDir = path.resolve("/tmp/verify-report");

test("证据图路径：始终是相对 report 目录的 POSIX 路径", () => {
  const file = path.join(reportDir, "evidence", "002", "loudness-000000.jpg");
  const relative = toRelativeEvidencePath(reportDir, file);
  assert.equal(relative, "evidence/002/loudness-000000.jpg");
  assert.ok(isSafeEvidencePath(relative));
});

test("安全判定：拒绝 .. / 绝对路径 / 盘符 / 协议头 / 反斜杠 / 空段 / 编码穿越", () => {
  const unsafe = [
    "../etc/passwd",
    "evidence/../../etc/passwd",
    "/etc/passwd",
    "C:/Windows/win.ini",
    "http://evil/x.jpg",
    "javascript:alert(1)",
    "evidence\\002\\x.jpg",
    "evidence//002/x.jpg",
    "evidence/./x.jpg",
    "evidence/%2e%2e/x.jpg",
    "008/x.jpg",
    "",
    "evidence/002",
  ];
  for (const value of unsafe) {
    assert.equal(isSafeEvidencePath(value), false, `应拒绝：${JSON.stringify(value)}`);
  }
});

test("拼接：合法路径解析到 report 目录之内", () => {
  const resolved = resolveEvidencePath(reportDir, "evidence/002/loudness-000000.jpg");
  assert.equal(resolved, path.join(reportDir, "evidence", "002", "loudness-000000.jpg"));

  assert.equal(resolveEvidencePath(reportDir, null), null);
});

test("拼接：穿越路径直接抛错，不返回可疑结果", () => {
  assert.throws(() => resolveEvidencePath(reportDir, "evidence/../../secret.jpg"));
  assert.throws(() => resolveEvidencePath(reportDir, "C:/Windows/win.ini"));
});

function reportWith(evidencePath: string | null): VerifyReport {
  return {
    schema: "verify-report/1",
    generatedAt: "2026-11-30T00:00:00.000Z",
    tool: { package: "@video/verify", version: "0.1.0", sampleFps: 6 },
    input: { source: "t", files: [] },
    videos: [
      {
        id: "002",
        file: "002.mp4",
        metrics: {
          durationMs: 1000,
          width: 1280,
          height: 720,
          fps: 30,
          hasAudio: true,
          sampleFps: 6,
          shotCount: 1,
          aslMs: 1000,
          cutsPerMinute: 1,
          silenceRatio: 0,
          captionRatio: 0,
          measuredLufs: -14,
          truePeakDb: -1,
          dominantColors: [],
          hookSharpness: 1,
          medianSharpness: 1,
          endingSharpness: 1,
          infoGapMs: 0,
        },
        shots: [],
        chapters: [],
        checks: [],
        issues: [
          {
            id: "002/loudness/01",
            videoId: "002",
            chapterId: "ch01",
            shotId: "sh001",
            stage: "video",
            timeMs: 0,
            severity: "error",
            rule: "loudness",
            evidenceFrame: 0,
            evidencePath,
            suggestion: "",
            detail: "",
            confidence: 0.9,
          },
        ],
        vlm: { status: "skipped", model: null, scores: {}, total: null, verdict: null, summary: null },
        evidenceDir: "evidence/002",
        ms: 0,
      },
    ],
    totals: {
      videos: 1,
      issues: 1,
      bySeverity: { error: 1, warn: 0, info: 0 },
      byRule: {
        "shot-duration": 0,
        "info-increment": 0,
        "caption-overflow": 0,
        "black-frame-silence": 0,
        loudness: 1,
        "hook-first-frame": 0,
        "ending-freeze": 0,
        palette: 0,
      },
      durationMs: 1000,
      ms: 0,
    },
  };
}

test("报告体检：坏路径能被点名，好路径不误报", () => {
  assert.deepEqual(findUnsafeEvidencePaths(reportWith("evidence/002/x.jpg")), []);
  const problems = findUnsafeEvidencePaths(reportWith("../x.jpg"));
  assert.equal(problems.length, 1);
  assert.equal(problems[0]?.issueId, "002/loudness/01");
  assert.equal(problems[0]?.evidencePath, "../x.jpg");
});
