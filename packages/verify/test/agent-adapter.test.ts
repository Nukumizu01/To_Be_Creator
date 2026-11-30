import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  RULE_CODES,
  RULE_CODE_ENTRIES,
  toAgentIssue,
  toAgentResult,
  verifyRun,
} from "../src/adapters/agent";
import { RULE_IDS, type Issue, type VideoResult } from "../src/types";

const here = path.dirname(fileURLToPath(import.meta.url));
const agentVerifyFile = path.resolve(here, "../../../apps/agent/src/tools/verify.ts");

function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "t1/shot-duration/01",
    videoId: "t1",
    chapterId: "ch01",
    shotId: "sh003",
    timeMs: 2170,
    severity: "warn",
    rule: "shot-duration",
    evidenceFrame: "evidence/t1/shot-duration-002170.jpg",
    suggestion: "拆成两个镜头",
    detail: "镜头 0.33s @ 2.17s（下限 0.80s）",
    confidence: 0.9,
    ...overrides,
  };
}

test("映射：rule→code、severity、timeMs、shotId、suggestion、detail→message", () => {
  const mapped = toAgentIssue(issue(), 30);
  assert.equal(mapped.code, "SHOT_DURATION");
  assert.equal(mapped.severity, "warn");
  assert.equal(mapped.timeMs, 2170);
  assert.equal(mapped.shotId, "sh003");
  assert.equal(mapped.suggestion, "拆成两个镜头");
  assert.equal(mapped.message, "镜头 0.33s @ 2.17s（下限 0.80s）");
});

test("映射：evidenceFrame 是帧号（agent 契约 number），路径保留在 evidencePath", () => {
  const mapped = toAgentIssue(issue({ timeMs: 2170 }), 30);
  assert.equal(typeof mapped.evidenceFrame, "number");
  assert.equal(mapped.evidenceFrame, 65); // 2.17s × 30fps
  assert.equal(mapped.evidencePath, "evidence/t1/shot-duration-002170.jpg");

  const noFrame = toAgentIssue(issue({ evidenceFrame: null }), 30);
  assert.equal(noFrame.evidenceFrame, undefined);
  assert.equal(noFrame.evidencePath, undefined);
});

test("映射：8 条规则都有稳定 code，且互不重复", () => {
  assert.equal(RULE_CODE_ENTRIES.length, RULE_IDS.length);
  const codes = RULE_CODE_ENTRIES.map((entry) => entry.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const rule of RULE_IDS) assert.match(RULE_CODES[rule], /^[A-Z][A-Z_]*$/);
});

function video(overrides: Partial<VideoResult> = {}): VideoResult {
  return {
    id: "t1",
    file: "t1.mp4",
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
    issues: [issue()],
    vlm: { status: "skipped", model: null, scores: {}, total: null, verdict: null, summary: null },
    evidenceDir: "evidence/t1",
    ms: 1000,
    ...overrides,
  };
}

test("契约：输出覆盖 apps/agent VerifyIssue 的全部必填字段，severity 取值一致", () => {
  const source = readFileSync(agentVerifyFile, "utf8");

  const interfaceBody = /interface VerifyIssue \{([\s\S]*?)\}/.exec(source)?.[1];
  assert.ok(interfaceBody, "找不到 agent 的 VerifyIssue 定义（契约文件被改名了？）");

  const fields = [...interfaceBody.matchAll(/^\s*(\w+)(\?)?:/gm)].map((match) => ({
    name: match[1] ?? "",
    optional: Boolean(match[2]),
  }));
  assert.ok(fields.length >= 5);

  const mapped = toAgentIssue(issue(), 30) as unknown as Record<string, unknown>;
  for (const field of fields) {
    assert.ok(field.name in mapped, `agent 契约字段 ${field.name} 没有映射`);
    if (!field.optional) assert.notEqual(mapped[field.name], undefined, `必填字段 ${field.name} 为空`);
  }

  const severityUnion = /type VerifySeverity =([^;]+);/.exec(source)?.[1] ?? "";
  for (const value of ["info", "warn", "error"]) {
    assert.ok(severityUnion.includes(`"${value}"`), `severity 联合里缺 ${value}`);
  }
});

test("契约：VLM 未评分时 score 必须是 null，不能伪造", () => {
  const skipped = toAgentResult(video());
  assert.equal(skipped.ok, true);
  assert.equal(skipped.score, null);

  const scored = toAgentResult(
    video({
      vlm: { status: "ok", model: "m", scores: {}, total: 24, verdict: "合格", summary: null },
    }),
  );
  assert.equal(scored.score, 24);
});

test("契约：没有 mp4 时 ok=false 且 code=MP4_MISSING（不触发 ffmpeg）", async () => {
  const result = await verifyRun({ mp4: "D:/definitely/not/here.mp4" }, { withVlm: false });
  assert.equal(result.ok, false);
  assert.equal(result.issues[0]?.code, "MP4_MISSING");
  assert.equal(result.score, null);
});
