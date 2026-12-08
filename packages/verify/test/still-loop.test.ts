import assert from "node:assert/strict";
import { test } from "node:test";
import type { VideoSpec } from "@video/spec";
import { runStillGateLoop, type StillGateResult, type StillLoopStep } from "../src/index.js";

function gate(pass: boolean): StillGateResult {
  return {
    gateId: "verify.stills",
    stage: "still",
    pass,
    issues: [],
    errors: pass
      ? []
      : [
          {
            id: "sp/x/01",
            videoId: "sp",
            chapterId: "ch01",
            shotId: "sh01",
            stage: "still",
            timeMs: 0,
            severity: "error",
            rule: "visual-anchor",
            detail: "纯文字",
            suggestion: "加锚点",
            confidence: 1,
            evidenceFrame: null,
            evidencePath: null,
          },
        ],
    warns: [],
    acceptedWithWarnings: false,
    metrics: {} as StillGateResult["metrics"],
    evidence: {} as StillGateResult["evidence"],
    nextActions: [],
  };
}

test("still loop：失败 → 修 → 再验，直到通过", async () => {
  const spec = { id: "sp", revision: 1 } as VideoSpec;
  let evaluations = 0;
  const result = await runStillGateLoop(spec, {
    evaluate: () => {
      evaluations += 1;
      return gate(evaluations >= 3);
    },
    fix: (current: VideoSpec) => ({ ...current, revision: current.revision + 1 }),
  });
  assert.equal(result.passed, true);
  assert.equal(result.evaluations, 3);
  assert.equal(result.fixRounds, 2);
  assert.deepEqual(
    result.steps.map((step: StillLoopStep) => step.applied),
    [false, true, true],
  );
});

test("still loop：fixer 返回 null 时立即停，不浪费渲染", async () => {
  const spec = { id: "sp", revision: 1 } as VideoSpec;
  let evaluations = 0;
  const result = await runStillGateLoop(spec, {
    evaluate: () => {
      evaluations += 1;
      return gate(false);
    },
    fix: () => null,
  });
  assert.equal(result.passed, false);
  assert.equal(result.evaluations, 1);
  assert.equal(result.fixRounds, 0);
});

test("still loop：maxFixRounds 限制修复次数", async () => {
  const spec = { id: "sp", revision: 1 } as VideoSpec;
  let evaluations = 0;
  const result = await runStillGateLoop(spec, {
    maxFixRounds: 1,
    evaluate: () => {
      evaluations += 1;
      return gate(false);
    },
    fix: (current: VideoSpec) => ({ ...current, revision: current.revision + 1 }),
  });
  assert.equal(result.passed, false);
  assert.equal(result.evaluations, 2);
  assert.equal(result.fixRounds, 1);
});
