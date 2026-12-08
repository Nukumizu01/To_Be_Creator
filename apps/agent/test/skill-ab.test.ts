import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createAgentDeps,
  formatSkillABReport,
  loadGoldenTask,
  materializeSkillVariants,
  rankSkillABVariants,
  runSkillAB,
  type SkillABVariantReport,
} from "../src/index.js";
import { FakeChatModel } from "./helpers.js";

const BASELINE_SKILLS = fileURLToPath(new URL("../skills/", import.meta.url));
const GOLDEN_FIXTURE = fileURLToPath(
  new URL("../fixtures/golden/director-smoke.json", import.meta.url),
);

const TRIMMED_VIDEO_PRODUCTION = `---
name: video-production
version: 1.1.0-trimmed
status: active
description: 精简版视频流程
triggers:
  - 视频
stages:
  - intake
  - script
gates:
  - none
maxContextTokens: 500
compatible: "^1"
owner: test
updatedAt: 2026-01-01
---

# 精简版

只保留 intake 与 script 两个阶段，用于 A/B 成本对比。
`;

function goldenTask() {
  return loadGoldenTask(GOLDEN_FIXTURE);
}

function deps() {
  return createAgentDeps({ model: new FakeChatModel({}) });
}

function variantReport(
  reports: SkillABVariantReport[],
  id: string,
): SkillABVariantReport {
  const found = reports.find((report) => report.id === id);
  assert.ok(found, `缺少变体报告 ${id}`);
  return found;
}

test("skill.ab：materialize 复制 baseline，覆盖/删除生效", () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-skill-ab-"));
  try {
    const variants = materializeSkillVariants(
      BASELINE_SKILLS,
      [
        { id: "baseline" },
        {
          id: "trimmed",
          overrides: {
            "video-production": TRIMMED_VIDEO_PRODUCTION,
            "motion-critic": null,
          },
        },
      ],
      path.join(root, "variants"),
    );
    assert.deepEqual(variants.map((variant) => variant.id), ["baseline", "trimmed"]);

    const baselineDir = variants[0]!.dir;
    const trimmedDir = variants[1]!.dir;
    assert.ok(existsSync(path.join(baselineDir, "video-production.md")));
    assert.ok(existsSync(path.join(baselineDir, "motion-critic.md")));
    assert.match(readFileSync(path.join(trimmedDir, "video-production.md"), "utf8"), /精简版/u);
    assert.equal(existsSync(path.join(trimmedDir, "motion-critic.md")), false);
    assert.ok(existsSync(path.join(trimmedDir, "motion-director.md")), "未覆盖文件保持 baseline");

    assert.throws(
      () =>
        materializeSkillVariants(
          BASELINE_SKILLS,
          [{ id: "a" }, { id: "a" }],
          path.join(root, "dup"),
        ),
      /重复/u,
    );
    assert.throws(
      () =>
        materializeSkillVariants(
          BASELINE_SKILLS,
          [{ id: "baseline" }, { id: "../escape" }],
          path.join(root, "bad"),
        ),
      /非法变体 id/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skill.ab：同一 golden task 双跑，精简 skill 成本更低且仍然通过", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-skill-ab-run-"));
  try {
    const variants = materializeSkillVariants(
      BASELINE_SKILLS,
      [
        { id: "baseline", description: "仓库默认 skills" },
        {
          id: "trimmed",
          description: "精简 video-production",
          overrides: { "video-production": TRIMMED_VIDEO_PRODUCTION },
        },
      ],
      path.join(root, "variants"),
    );
    const report = await runSkillAB({
      variants,
      tasks: [goldenTask()],
      deps: deps(),
      storeRoot: path.join(root, "runs"),
      now: () => 0,
    });

    const baseline = variantReport(report.variants, "baseline");
    const trimmed = variantReport(report.variants, "trimmed");
    assert.equal(baseline.passed, 1);
    assert.equal(trimmed.passed, 1);
    assert.equal(baseline.passRate, 1);
    assert.equal(trimmed.passRate, 1);
    assert.equal(baseline.failed, 0);
    assert.ok(trimmed.skillTokens < baseline.skillTokens, "精简版 skill 上下文更小");
    assert.equal(report.winner, "trimmed");

    const trimmedSkill = trimmed.skills.find((skill) => skill.name === "video-production");
    assert.equal(trimmedSkill?.version, "1.1.0-trimmed");
    const baselineSkill = baseline.skills.find((skill) => skill.name === "video-production");
    assert.equal(baselineSkill?.version, "1.0.0");

    const summary = formatSkillABReport(report);
    assert.match(summary, /\* trimmed: pass=1\/1 \(100%\)/u);
    assert.match(summary, /baseline: pass=1\/1/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skill.ab：缺失 video-production 的变体通过率下降，baseline 胜出", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "vv-skill-ab-miss-"));
  try {
    const variants = materializeSkillVariants(
      BASELINE_SKILLS,
      [
        { id: "baseline" },
        { id: "broken", overrides: { "video-production": null } },
      ],
      path.join(root, "variants"),
    );
    const report = await runSkillAB({
      variants,
      tasks: [goldenTask()],
      deps: deps(),
      storeRoot: path.join(root, "runs"),
      now: () => 0,
    });

    const broken = variantReport(report.variants, "broken");
    assert.equal(broken.passed, 0);
    assert.equal(broken.failed, 1);
    assert.equal(broken.passRate, 0);
    assert.equal(broken.failures[0]?.taskId, "director-smoke");
    assert.ok(broken.failures[0]!.diffs.length > 0);
    assert.equal(
      broken.skills.some((skill) => skill.name === "video-production"),
      false,
    );
    assert.equal(report.winner, "baseline");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skill.ab：排序先看通过率，再看步数/tokens", () => {
  const base: SkillABVariantReport = {
    id: "a",
    taskCount: 2,
    passed: 1,
    failed: 1,
    passRate: 0.5,
    steps: 4,
    toolCalls: 4,
    llmCalls: 0,
    llmTokens: 0,
    skillTokens: 100,
    skills: [],
    skillErrors: [],
    failures: [],
  };
  const cheap = { ...base, id: "b", passRate: 1, steps: 9, skillTokens: 999 };
  const fast = { ...base, id: "c", passRate: 1, steps: 3, skillTokens: 999 };
  assert.deepEqual(rankSkillABVariants([base, cheap, fast]), ["c", "b", "a"]);
});
