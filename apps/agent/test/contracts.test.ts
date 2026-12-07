import assert from "node:assert/strict";
import test from "node:test";
import {
  AgentInterruptSchema,
  BriefResumeSchema,
  ConfirmBriefInterruptSchema,
  DiscussInterruptSchema,
  DiscussResumeSchema,
  OutlineResumeSchema,
  RenderResumeSchema,
  ResumeSchema,
  parseAgentInterrupt,
  parseBriefResume,
  parseDiscussResume,
  parseOutlineResume,
  parseRenderResume,
  type Brief,
  type Outline,
} from "../src/index.js";

const brief: Brief = {
  topic: "为什么天空是蓝色的",
  durationSec: 60,
  tone: "清晰、可信、口语化",
  audience: "普通观众",
};

const outline: Outline = {
  title: "天空为什么是蓝的",
  sections: [
    { id: "sec01", title: "现象", points: ["白天是蓝色"], durationSec: 20 },
    { id: "sec02", title: "原因", points: ["瑞利散射"], durationSec: 30 },
    { id: "sec03", title: "结论", points: ["不是反射海洋"], durationSec: 10 },
  ],
};

test("三个 interrupt 载荷都能通过 schema", () => {
  const discussPayload = DiscussInterruptSchema.parse({
    kind: "discuss",
    message: "我先复述一下理解……",
    questions: [{ field: "duration", question: "多长？", options: ["三十秒", "两分钟"] }],
    ready: false,
    round: 1,
  });
  assert.equal(discussPayload.kind, "discuss");
  assert.equal(
    AgentInterruptSchema.parse({
      kind: "discuss",
      message: "要按这个方向开始吗？",
      questions: [],
      ready: true,
      round: 2,
    }).kind,
    "discuss",
  );

  const briefPayload = ConfirmBriefInterruptSchema.parse({
    kind: "confirm_brief",
    brief,
    questions: [{ field: "duration", question: "多长？", options: ["三十秒", "两分钟"] }],
  });
  assert.equal(briefPayload.kind, "confirm_brief");

  const outlinePayload = AgentInterruptSchema.parse({
    kind: "confirm_outline",
    outline,
    editableSections: ["sec01", "sec02", "sec03"],
  });
  assert.equal(outlinePayload.kind, "confirm_outline");

  const renderPayload = AgentInterruptSchema.parse({
    kind: "await_render",
    jobId: "job_mock_1",
    progress: 0.4,
  });
  assert.equal(renderPayload.kind, "await_render");
});

test("discuss resume 只需要 text + idempotencyKey，start 可省略", () => {
  assert.equal(DiscussResumeSchema.safeParse({ kind: "discuss", text: "好" }).success, false);
  const parsed = parseDiscussResume({
    kind: "discuss",
    text: "开始生成",
    idempotencyKey: "d1",
  });
  assert.equal(parsed.start, false);
  assert.equal(parsed.text, "开始生成");
});

test("brief / outline resume 必须带 idempotencyKey", () => {
  assert.equal(
    BriefResumeSchema.safeParse({ kind: "brief", approved: true }).success,
    false,
  );
  assert.equal(
    OutlineResumeSchema.safeParse({ kind: "outline", approved: false, edits: {} }).success,
    false,
  );

  const parsed = parseBriefResume({
    kind: "brief",
    approved: true,
    edits: { tone: "更轻松" },
    idempotencyKey: "idem_1",
  });
  assert.equal(parsed.idempotencyKey, "idem_1");
  assert.equal(parseOutlineResume({ kind: "outline", approved: true, idempotencyKey: "i2" }).kind, "outline");
});

test("render resume：done 必须带 mp4 和非空 timeline", () => {
  assert.equal(
    RenderResumeSchema.safeParse({ kind: "render", status: "done", mp4: "a.mp4" }).success,
    false,
  );
  assert.equal(
    RenderResumeSchema.safeParse({ kind: "render", status: "failed" }).success,
    false,
  );

  const done = parseRenderResume({
    kind: "render",
    status: "done",
    mp4: "final.mp4",
    timeline: [{ shotId: "sh01", startSample: 0, endSample: 1000 }],
  });
  assert.equal(done.status, "done");
});

test("ResumeSchema 是 discriminated union，kind 决定分支", () => {
  assert.equal(
    ResumeSchema.safeParse({ kind: "brief", approved: true, idempotencyKey: "x" }).success,
    true,
  );
  assert.equal(
    ResumeSchema.safeParse({ kind: "render", status: "done" }).success,
    false,
  );
});

test("非法 interrupt 载荷会被拒绝", () => {
  assert.throws(() =>
    parseAgentInterrupt({ kind: "await_render", jobId: "", progress: 2 }),
  );
});
