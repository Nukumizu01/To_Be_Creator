/**
 * 契约运行时对齐：把前端真正会发/会收的载荷，逐条过一遍后端 zod schema。
 *
 * 类型等价由 test/contracts.parity.ts + `pnpm check:contract` 保证；
 * 这里保证“样例载荷”确实能通过后端的严格校验（strictObject / superRefine）。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentInterruptSchema, ResumeSchema } from "../../agent/src/contracts.ts";
import { BriefSchema, OutlineSchema } from "../../agent/src/schemas.ts";
import { RecipeSchema, resolveChapterShots, type Chapter } from "@video/spec";
import { RECIPES as RENDER_RECIPES } from "../../../packages/render/src/types.ts";
import { DEFAULT_BRIEF, OUTLINE, QUESTION_BANK, SAMPLE_RATE, buildChapter, buildSpec, VOICES } from "../src/lib/api/fixtures.ts";
import { m1RenderRecipe } from "@video/render/m1-demo";
import { RECIPE_COVERAGE } from "../src/lib/recipe.ts";
import { readTrace } from "../src/lib/trace.ts";
import { mockApi, resetMockStore } from "../src/lib/api/mock.ts";
import type { AgentInterrupt, Resume } from "../src/lib/contracts.ts";

const briefInterrupt: AgentInterrupt = {
  kind: "confirm_brief",
  brief: DEFAULT_BRIEF,
  questions: [QUESTION_BANK.tone, QUESTION_BANK.audience],
};

const discussInterrupt: AgentInterrupt = {
  kind: "discuss",
  message: "我先复述一下理解……",
  questions: [QUESTION_BANK.tone],
  ready: false,
  round: 1,
};

const outlineInterrupt: AgentInterrupt = {
  kind: "confirm_outline",
  outline: OUTLINE,
  editableSections: OUTLINE.sections.map((section) => section.id),
};

const renderInterrupt: AgentInterrupt = { kind: "await_render", jobId: "job_01", progress: 0.35 };

test("四个 interrupt 载荷都能通过后端严格校验", () => {
  for (const payload of [discussInterrupt, briefInterrupt, outlineInterrupt, renderInterrupt]) {
    const parsed = AgentInterruptSchema.parse(payload);
    assert.equal(parsed.kind, payload.kind);
  }
  // brief / outline 的嵌套结构也单独过一遍
  BriefSchema.parse(DEFAULT_BRIEF);
  OutlineSchema.parse(OUTLINE);
});

test("interrupt 拒绝越界 progress 与多余字段（strictObject）", () => {
  assert.throws(() => AgentInterruptSchema.parse({ ...renderInterrupt, progress: 1.5 }));
  assert.throws(() => AgentInterruptSchema.parse({ ...renderInterrupt, node: "intake" }));
  assert.throws(() =>
    AgentInterruptSchema.parse({
      kind: "confirm_brief",
      brief: DEFAULT_BRIEF,
      questions: [{ field: "tone", question: "?", options: ["只有一个"] }],
    }),
  );
});

test("brief / outline resume 与后端一致（含 idempotencyKey）", () => {
  const discussResume: Resume = {
    kind: "discuss",
    text: "开始生成",
    start: true,
    idempotencyKey: "k_discuss_1",
  };
  const briefResume: Resume = {
    kind: "brief",
    approved: true,
    edits: { tone: "克制一点", durationSec: 60 },
    idempotencyKey: "k_brief_1",
  };
  const outlineResume: Resume = {
    kind: "outline",
    approved: false,
    edits: { instruction: "第二节换个角度", sections: [{ id: "sec02", title: "新标题" }] },
    idempotencyKey: "k_outline_1",
  };
  assert.equal(ResumeSchema.parse(briefResume).kind, "brief");
  assert.equal(ResumeSchema.parse(outlineResume).kind, "outline");
  assert.equal(ResumeSchema.parse(discussResume).kind, "discuss");

  // 缺 idempotencyKey / 空串都必须被拒
  assert.throws(() => ResumeSchema.parse({ kind: "brief", approved: true }));
  assert.throws(() => ResumeSchema.parse({ kind: "brief", approved: true, idempotencyKey: "" }));
});

test("render resume 只收 done/failed，done 必须带 mp4 + timeline", () => {
  const done: Resume = {
    kind: "render",
    status: "done",
    mp4: "assets/final.mp4",
    timeline: [{ shotId: "sh01", startSample: 0, endSample: 240000 }],
  };
  assert.equal(ResumeSchema.parse(done).kind, "render");

  assert.throws(() => ResumeSchema.parse({ kind: "render", status: "done", mp4: "a.mp4" }));
  assert.throws(() => ResumeSchema.parse({ kind: "render", status: "failed" }));
  assert.throws(() => ResumeSchema.parse({ kind: "render", status: "done", mp4: "a", timeline: [] }));
  // 前端不会发 render resume，但类型必须允许 worker 的形状
  const failed: Resume = { kind: "render", status: "failed", error: "ffmpeg 退出码 1" };
  assert.equal(ResumeSchema.parse(failed).kind, "render");
});

test("4 个 recipe 的 M1 映射与 D 的 m1RenderRecipe 逐条一致（code-demo → talking-card）", () => {
  const specRecipes = [...RecipeSchema.options].sort();
  assert.deepEqual(Object.keys(RECIPE_COVERAGE).sort(), specRecipes);
  assert.deepEqual([...RENDER_RECIPES].sort(), ["keyword", "talking-card"]);

  // 逐条断言 D 的映射表；前端不再有自己的表
  const table: [string, string][] = [
    ["talking-card", "talking-card"],
    ["keyword", "keyword"],
    ["data-viz", "keyword"],
    ["code-demo", "talking-card"],
  ];
  for (const [from, to] of table) {
    assert.equal(m1RenderRecipe(from), to, `${from} 应映射为 ${to}`);
    assert.ok((RENDER_RECIPES as readonly string[]).includes(to));
  }

  // I-1 的重点：code-demo 是 talking-card，不是 keyword
  assert.equal(m1RenderRecipe("code-demo"), "talking-card");
  assert.notEqual(m1RenderRecipe("code-demo"), "keyword");

  // 未知 recipe 直接抛错，不猜映射
  assert.throws(() => m1RenderRecipe("unknown-recipe"));
});

test("mock：4 种版式齐全，预览与出片共用 m1RenderRecipe 的同一个结果", () => {
  const spec = buildSpec({ id: "sp_parity01", title: "版式覆盖", ratio: "9:16", voice: VOICES[0]! });
  const shots = spec.chapters[0]!.shots;
  const recipes = new Set(shots.map((shot) => shot.recipe));
  for (const recipe of RecipeSchema.options) assert.ok(recipes.has(recipe), `缺少版式 ${recipe}`);

  for (const shot of shots) {
    // 预览（StageView）与出片（mock 入队）都读这同一个字段，值来自 D 的函数
    assert.equal(shot.renderRecipe, m1RenderRecipe(shot.recipe), `${shot.id} 版式不一致`);
    assert.equal(shot.degraded, shot.renderRecipe !== shot.recipe, `${shot.id} 降级标记不一致`);
    assert.ok((RENDER_RECIPES as readonly string[]).includes(shot.renderRecipe));
  }

  const degraded = shots.filter((shot) => shot.degraded);
  assert.deepEqual(degraded.map((shot) => shot.recipe).sort(), ["code-demo", "data-viz"]);
  assert.equal(shots.find((shot) => shot.recipe === "data-viz")!.renderRecipe, "keyword");
  assert.equal(shots.find((shot) => shot.recipe === "code-demo")!.renderRecipe, "talking-card");

  // 图表/代码数据仍保留在 spec 里（渲染层补齐后可直接用），只是 M1 不入画
  assert.ok(shots.find((shot) => shot.recipe === "data-viz")!.chart);
  assert.ok(shots.find((shot) => shot.recipe === "code-demo")!.code);
});

test("出片 trace 记 RECIPE_DEGRADED，to 字段与 D 的映射一致，同一个 job 不重复记", () => {
  resetMockStore();
  mockApi.applySeed("render");
  mockApi.getThread("th_rain_neon");

  const events = readTrace().filter((event) => event.code === "RECIPE_DEGRADED");
  assert.equal(events.length, 2);
  const expected: Record<string, string> = { "data-viz": "keyword", "code-demo": "talking-card" };
  for (const event of events) {
    assert.equal(event.jobId, "job_seed");
    assert.equal(event.policy, "m1-demo");
    assert.equal(event.to, m1RenderRecipe(event.from), `${event.from} 的 trace.to 与 D 的映射不一致`);
    assert.equal(event.to, expected[event.from]);
  }

  mockApi.getThread("th_rain_neon");
  assert.equal(readTrace().filter((event) => event.code === "RECIPE_DEGRADED").length, 2);
});

test("帧号由 @video/spec 的 resolveChapterShots 派生，与 mock 完全一致", () => {
  const size = { width: 1080, height: 1920, fps: 30 };
  const chapter = buildChapter(size, VOICES[0]!);
  const durationSamples = chapter.segments.at(-1)!.endSample;

  // 用与 spec 相同的结构喂给官方解析器；这里只保留 resolve 需要的字段，
  // 其余按 schema 补齐（解析器不读它们，但类型必须完整）。
  const specChapter: Chapter = {
    id: "ch01",
    title: chapter.title,
    script: {
      text: chapter.narration,
      segments: chapter.segments.map((segment) => ({
        id: segment.id,
        text: segment.text,
        pauseAfterMs: 0,
        pauseKind: "none",
        startSample: segment.startSample,
        endSample: segment.endSample,
        pauseSamples: 0,
      })),
    },
    voice: { profileId: "vp_parity", version: "test-1", seed: 1 },
    measurement: {
      asset: {
        id: `sha256:${"0".repeat(64)}`,
        sampleRate: SAMPLE_RATE,
        durationSamples,
      },
      words: chapter.words,
    },
    shots: chapter.shots,
  };

  const resolved = resolveChapterShots(specChapter, size.fps);
  assert.ok(resolved.ok, resolved.ok ? "" : JSON.stringify(resolved.issues));
  if (!resolved.ok) return;

  for (let index = 0; index < chapter.shots.length; index += 1) {
    const mine = chapter.shots[index]!;
    const canonical = resolved.shots[index]!;
    assert.equal(mine.startFrame, canonical.startFrame, `${mine.id} startFrame 与官方解析不一致`);
    assert.equal(mine.durationInFrames, canonical.durationInFrames, `${mine.id} durationInFrames 与官方解析不一致`);
  }
});
