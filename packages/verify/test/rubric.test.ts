import assert from "node:assert/strict";
import { test } from "node:test";

import { parseVlmResponse, verdictFor, zeroFactors } from "../src/rubric";
import { sampleIssues, summarizeAudit, applyVerdicts } from "../src/audit";
import type { Issue, VideoResult } from "../src/types";

const fullScores = {
  scores: {
    topic: { score: 5, reason: "12 字能转述" },
    motion: { score: 4, reason: "ASL 1.0s 有呼吸" },
    texture: { score: 3, reason: "背景粗糙" },
    style: { score: 4, reason: "红黑金贯穿" },
    idea: { score: 5, reason: "熟悉 × 反差" },
    layout: { score: 4, reason: "HUD 系统" },
  },
  summary: "质感是短板",
  verdict: "值得投币",
};

test("VLM 解析：容忍 markdown 代码块，总分 = 六维之和", () => {
  const text = "```json\n" + JSON.stringify(fullScores) + "\n```";
  const parsed = parseVlmResponse(text);
  assert.equal(parsed.total, 25);
  assert.equal(parsed.scores.texture?.score, 3);
  assert.equal(parsed.verdict, "值得投币");
});

test("VLM 解析：缺维时 total 为 null（不拿半张卡冒充总分）", () => {
  const text = JSON.stringify({ scores: { topic: 4, motion: 3 }, summary: "缺维" });
  const parsed = parseVlmResponse(text);
  assert.equal(parsed.total, null);
  assert.equal(parsed.scores.topic?.score, 4);
});

test("VLM 解析：分数夹到 0–5", () => {
  const text = JSON.stringify({ scores: { topic: { score: 9, reason: "" } } });
  assert.equal(parseVlmResponse(text).scores.topic?.score, 5);
});

test("判定与归零：≤26 合格，任一维 ≤1 单独点名", () => {
  assert.equal(verdictFor(19), "可发布不可沉淀");
  assert.equal(verdictFor(20), "合格");
  assert.equal(verdictFor(26), "合格");
  assert.equal(verdictFor(27), "值得投币");
  const parsed = parseVlmResponse(JSON.stringify({ scores: { ...fullScores.scores, texture: { score: 1, reason: "" } } }));
  assert.deepEqual(zeroFactors(parsed.scores), ["texture"]);
});

function issue(id: string, rule: Issue["rule"], severity: Issue["severity"], timeMs: number): Issue {
  return {
    id,
    videoId: "v1",
    chapterId: "ch01",
    shotId: "sh001",
    stage: "video",
    timeMs,
    severity,
    rule,
    evidenceFrame: null,
    evidencePath: null,
    suggestion: "",
    detail: "",
    confidence: 0.8,
  };
}

function video(id: string, issues: Issue[]): VideoResult {
  return {
    id,
    file: `${id}.mp4`,
    metrics: {
      durationMs: 10_000,
      width: 1280,
      height: 720,
      fps: 30,
      hasAudio: true,
      sampleFps: 6,
      shotCount: 5,
      aslMs: 2000,
      cutsPerMinute: 30,
      silenceRatio: 0,
      captionRatio: 0,
      measuredLufs: -14,
      truePeakDb: -2,
      dominantColors: [],
      hookSharpness: 10,
      medianSharpness: 10,
      endingSharpness: 10,
      infoGapMs: 0,
    },
    shots: [],
    chapters: [],
    checks: [],
    issues,
    vlm: { status: "skipped", model: null, scores: {}, total: null, verdict: null, summary: null },
    evidenceDir: "",
    ms: 0,
  };
}

test("抽查：分层可复现，同一输入两次抽样一致", () => {
  const issues = [
    ...Array.from({ length: 5 }, (_, index) => issue(`v1/shot-duration/0${index}`, "shot-duration", "warn", index * 1000)),
    ...Array.from({ length: 3 }, (_, index) => issue(`v1/palette/0${index}`, "palette", "warn", index * 1000)),
    issue("v1/loudness/01", "loudness", "error", 0),
  ];
  const videos = [video("v1", issues)];
  const first = sampleIssues(videos, 6);
  const second = sampleIssues(videos, 6);
  assert.deepEqual(first.map((entry) => entry.issueId), second.map((entry) => entry.issueId));
  assert.equal(first.length, 6);
  assert.ok(first.some((entry) => entry.rule === "palette"));
  assert.ok(first.some((entry) => entry.rule === "loudness"));
});

test("抽查：误报率只算已复核条目", () => {
  const entries = sampleIssues([video("v1", [issue("v1/palette/01", "palette", "warn", 0), issue("v1/loudness/01", "loudness", "error", 0)])], 2);
  const reviewed = applyVerdicts(entries, {
    [entries[0]?.issueId ?? ""]: { verdict: "false-positive", note: "字幕实际没贴边" },
  });
  const summary = summarizeAudit(reviewed);
  assert.equal(summary.reviewed, 1);
  assert.equal(summary.falsePositiveRate, 1);
  assert.equal(summary.target, 0.15);
});
