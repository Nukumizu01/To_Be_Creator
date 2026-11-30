import assert from "node:assert/strict";
import test from "node:test";
import type { VideoSpec } from "@video/spec";
import { loadGoldenSet } from "../src/cases.js";
import { gradeContract } from "../src/graders/contract.js";
import { produceStub } from "../src/producer/stub.js";

const golden = loadGoldenSet();
const caseItem = golden.byId.get("tech-01")!;
const artifact = produceStub(caseItem);

function tamper(spec: VideoSpec, mutate: (draft: VideoSpec) => void): VideoSpec {
  const draft = structuredClone(spec);
  mutate(draft);
  return draft;
}

test("干净产物零 major", () => {
  const grade = gradeContract(caseItem, artifact);
  assert.deepEqual(
    grade.issues.filter((issue) => issue.severity === "major").map((issue) => issue.code),
    [],
  );
  assert.ok(grade.pass);
  assert.ok(grade.chapters >= 1);
  assert.ok(grade.durationMs > 0);
});

test("镜头超长会同时触发机检与恒等式", () => {
  const broken = tamper(artifact.spec, (draft) => {
    draft.chapters[0]!.shots[0]!.durationInFrames += 600;
  });
  const grade = gradeContract(caseItem, { ...artifact, spec: broken });
  const codes = grade.issues.map((issue) => issue.code);
  assert.ok(codes.some((code) => code.startsWith("IDENTITY_")), `应触发恒等式，实际：${codes.join(",")}`);
  assert.ok(!grade.pass);
});

test("主色超过 3 个会被机检第 8 条拦下", () => {
  const broken = tamper(artifact.spec, (draft) => {
    (draft.theme.palette as string[]) = ["#000000", "#111111", "#222222", "#333333"];
  });
  const grade = gradeContract(caseItem, { ...artifact, spec: broken });
  assert.ok(grade.issues.some((issue) => issue.code === "M8_PALETTE"));
});

test("稿件含阿拉伯数字会被稿件规则拦下", () => {
  const broken = tamper(artifact.spec, (draft) => {
    const chapter = draft.chapters[0]!;
    chapter.script.text = `${chapter.script.text}2026。`;
  });
  const grade = gradeContract(caseItem, { ...artifact, spec: broken });
  const codes = grade.issues.map((issue) => issue.code);
  assert.ok(codes.includes("SCRIPT_ARABIC_DIGITS"), codes.join(","));
  assert.ok(!grade.pass);
});

test("章数与时长偏离作者预期即失败（预期独立于 producer）", () => {
  const strict = { ...caseItem, expect: { chapters: { min: 5, max: 6 }, durationSec: { min: 10, max: 20 } } };
  const grade = gradeContract(strict, artifact);
  const codes = grade.issues.map((issue) => issue.code);
  assert.ok(codes.includes("EXPECT_CHAPTERS"), codes.join(","));
  assert.ok(codes.includes("EXPECT_DURATION"), codes.join(","));
});
