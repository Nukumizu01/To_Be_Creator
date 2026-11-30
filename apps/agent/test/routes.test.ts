import assert from "node:assert/strict";
import test from "node:test";
import { END } from "@langchain/langgraph";
import {
  afterConfirmBrief,
  afterConfirmOutline,
  afterIntake,
  afterOutline,
  afterScript,
  type AgentStateType,
} from "../src/index.js";

function state(patch: Partial<AgentStateType>): AgentStateType {
  return {
    userInput: "",
    briefDraft: null,
    briefQuestions: [],
    briefUnresolved: [],
    brief: null,
    briefEdits: null,
    briefApproved: null,
    briefRejections: 0,
    outline: null,
    outlineEdits: null,
    outlineApproved: null,
    outlineRevision: 0,
    outlineRejections: 0,
    script: null,
    scriptAttempts: 0,
    scriptIssues: [],
    budget: { renders: 0, fixes: 0, turns: 0, ttsCalls: 0, llmCalls: 0 },
    intakeAttempts: 0,
    lastResumeKey: null,
    abortReason: null,
    abortDetail: null,
    ...patch,
  };
}

const brief = {
  topic: "测试",
  durationSec: 60,
  tone: "清晰",
  audience: "普通观众",
};

const outline = {
  title: "测试大纲",
  sections: [
    { id: "sec01", title: "一", points: ["a"], durationSec: 20 },
    { id: "sec02", title: "二", points: ["b"], durationSec: 20 },
    { id: "sec03", title: "三", points: ["c"], durationSec: 20 },
  ],
};

test("abort 一律去 END", () => {
  const aborted = state({ abortReason: "X" });
  assert.equal(afterIntake(aborted), END);
  assert.equal(afterConfirmBrief(aborted), END);
  assert.equal(afterOutline(aborted), END);
  assert.equal(afterConfirmOutline(aborted), END);
  assert.equal(afterScript(aborted), END);
});

test("brief 批准去 outline，拒绝回 confirmBrief", () => {
  assert.equal(
    afterConfirmBrief(state({ brief, briefDraft: brief, briefApproved: true })),
    "writeOutline",
  );
  assert.equal(
    afterConfirmBrief(state({ briefDraft: brief, briefApproved: false })),
    "confirmBrief",
  );
});

test("outline 生成后必须去 confirmOutline", () => {
  assert.equal(afterOutline(state({ outline })), "confirmOutline");
  assert.equal(afterOutline(state({ outline: null })), END);
});

test("outline 批准去 script，拒绝必须回 outline 重生成", () => {
  assert.equal(
    afterConfirmOutline(state({ outline, outlineApproved: true })),
    "writeScript",
  );
  assert.equal(
    afterConfirmOutline(state({ outline, outlineApproved: false })),
    "writeOutline",
  );
});
