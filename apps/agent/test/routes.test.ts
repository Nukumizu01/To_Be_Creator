import assert from "node:assert/strict";
import test from "node:test";
import { END } from "@langchain/langgraph";
import {
  afterAlign,
  afterConcat,
  afterConfirmBrief,
  afterConfirmOutline,
  afterIntake,
  afterOutline,
  afterResolve,
  afterRender,
  afterScript,
  afterShots,
  afterSplit,
  afterSynth,
  afterValidate,
  type AgentStateType,
  type SpecDraft,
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
    specDraft: null,
    specId: null,
    specRevision: 1,
    specStatus: "none",
    dirtySegments: null,
    specSummary: null,
    droppedCues: [],
    shotWarnings: [],
    segmentCount: 0,
    wordCount: 0,
    shotCount: 0,
    renderJobId: null,
    renderMp4: null,
    renderTimeline: [],
    renderStatus: "idle",
    verifyIssues: [],
    verifyScore: null,
    m1Substitutions: [],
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

test("中段顺序：script → split → synth → concat → align → shots → resolve → validate", () => {
  const script = { title: "t", text: "第一句。", targetDurationSec: 60 } as never;
  const draft = {
    chapter: {
      segments: [],
      measurement: { words: [{ t: "第" }] },
      shots: [],
    },
  } as unknown as SpecDraft;

  assert.equal(afterScript(state({ script })), "split");
  assert.equal(afterSplit(state({ specDraft: draft })), "synth");
  assert.equal(afterSynth(state({ specDraft: draft })), "concat");
  assert.equal(afterConcat(state({ specDraft: draft })), "align");
  assert.equal(afterAlign(state({ specDraft: draft })), "shots");
  assert.equal(afterShots(state({ specDraft: draft })), "resolve");
  assert.equal(afterResolve(state({ specDraft: draft })), "validate");
  assert.equal(afterValidate(state({ specDraft: draft })), END);
  assert.equal(afterValidate(state({ specDraft: draft, specId: "sp_abcdef" })), "render");
  assert.equal(afterRender(state({ specId: "sp_abcdef", renderMp4: "final.mp4" })), END);
});
