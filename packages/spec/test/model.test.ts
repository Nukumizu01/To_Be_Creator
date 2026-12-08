import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSpec, safeParseSpec, type VideoSpec } from "../src/index.js";
import { loadValid } from "./helpers.js";

function mutated(mutate: (spec: Record<string, unknown>) => void): Record<string, unknown> {
  const spec = structuredClone(loadValid("spec-1ch-60s.json")) as Record<string, unknown>;
  mutate(spec);
  return spec;
}

function expectRejected(input: unknown): string[] {
  const result = safeParseSpec(input);
  assert.equal(result.success, false);
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.code);
}

test("模型闸门：旧的 scene.tts 结构（v0.2）被拒绝", () => {
  const codes = expectRejected({
    schemaVersion: "0.2.0",
    id: "sp_old001",
    revision: 1,
    status: "timed",
    size: { width: 1080, height: 1920, fps: 30 },
    theme: { palette: ["#000000", "#FFFFFF"], font: "Noto Sans SC", caption: { maxCharsPerLine: 12, maxLines: 2, safeBottomPx: 240, style: "brand" } },
    audio: { bgm: null, targetLufs: -14 },
    scenes: [{ id: "sc_hook01", kind: "talking-card", tts: { text: "旧模型" } }],
  });

  assert.ok(codes.some((code) => code.startsWith("SCHEMA_")), codes.join(", "));
  assert.ok(codes.includes("SCHEMA_UNRECOGNIZED_KEYS"), `应指出 scenes 是多余字段：${codes.join(", ")}`);
});

test("模型闸门：status 只接受 timed / rendered（草稿不是 spec）", () => {
  const codes = expectRejected(mutated((spec) => (spec["status"] = "draft")));
  assert.ok(codes.some((code) => code.startsWith("SCHEMA_")));
});

test("模型闸门：顶层多余字段被拒（防止塞字段绕过契约）", () => {
  const codes = expectRejected(mutated((spec) => (spec["sceneTts"] = true)));
  assert.ok(codes.includes("SCHEMA_UNRECOGNIZED_KEYS"), codes.join(", "));
});

test("模型闸门：shot.block 是可选字段且解析后保留", () => {
  const spec = mutated((input) => {
    const chapters = input["chapters"] as Array<{ shots: Array<Record<string, unknown>> }>;
    chapters[0]!.shots[0]!["block"] = "hero-statement";
  });
  const parsed = parseSpec(spec);
  assert.equal(parsed.chapters[0]!.shots[0]!.block, "hero-statement");
});

test("模型闸门：镜头内多余字段被拒", () => {
  const spec = mutated((draft) => {
    const chapters = draft["chapters"] as Array<{ shots: Array<Record<string, unknown>> }>;
    chapters[0]!.shots[0]!["ttsText"] = "偷偷加字段";
  });
  const result = safeParseSpec(spec);
  assert.equal(result.success, false);
  if (result.success) return;
  const issue = result.error.issues.find((candidate) => candidate.code === "SCHEMA_UNRECOGNIZED_KEYS");
  assert.ok(issue, result.error.issues.map((candidate) => candidate.code).join(", "));
  assert.match(issue.jsonPath, /^\$\.chapters\[0\]\.shots\[0\]$/);
  assert.match(issue.message, /ttsText/);
});

test("模型闸门：必填字段缺失被拒，并定位到字段", () => {
  const spec = mutated((draft) => {
    delete draft["chapters"];
  });
  const result = safeParseSpec(spec);
  assert.equal(result.success, false);
  if (result.success) return;
  assert.ok(result.error.jsonPaths.includes("$.chapters"), result.error.jsonPaths.join(", "));
});

test("模型闸门：revision 从 1 开始，id / chapter.id 格式受约束", () => {
  assert.ok(expectRejected(mutated((spec) => (spec["revision"] = 0))).length > 0);
  assert.ok(expectRejected(mutated((spec) => (spec["id"] = "video-1"))).length > 0);

  const spec = mutated((draft) => {
    const chapters = draft["chapters"] as Array<Record<string, unknown>>;
    chapters[0]!["id"] = "chapter-1";
  });
  const result = safeParseSpec(spec);
  assert.equal(result.success, false);
  if (result.success) return;
  assert.ok(result.error.jsonPaths.includes("$.chapters[0].id"), result.error.jsonPaths.join(", "));
});

test("模型闸门：合法样本经过字符串往返仍然合法（JSON 是唯一传输格式）", () => {
  const raw = loadValid("spec-8ch-10min.json");
  const roundTripped = JSON.parse(JSON.stringify(raw)) as unknown;
  const spec: VideoSpec = parseSpec(roundTripped);
  assert.equal(spec.chapters.length, 8);
});
