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
import {
  M1_DEMO_DEGRADE,
  RECIPE_COVERAGE,
  RecipeUnsupportedError,
  toRenderRecipe,
} from "../src/lib/recipe.ts";
import { readTrace } from "../src/lib/trace.ts";
import { mockApi, resetMockStore } from "../src/lib/api/mock.ts";
import type { AgentInterrupt, Resume } from "../src/lib/contracts.ts";

const briefInterrupt: AgentInterrupt = {
  kind: "confirm_brief",
  brief: DEFAULT_BRIEF,
  questions: [QUESTION_BANK.tone, QUESTION_BANK.audience],
};

const outlineInterrupt: AgentInterrupt = {
  kind: "confirm_outline",
  outline: OUTLINE,
  editableSections: OUTLINE.sections.map((section) => section.id),
};

const renderInterrupt: AgentInterrupt = { kind: "await_render", jobId: "job_01", progress: 0.35 };

test("三个 interrupt 载荷都能通过后端严格校验", () => {
  for (const payload of [briefInterrupt, outlineInterrupt, renderInterrupt]) {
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

test("Recipe：spec 4 值；渲染层默认拒绝未实现版式，仅 M1 显式降级", () => {
  const specRecipes = [...RecipeSchema.options].sort();
  assert.deepEqual(Object.keys(RECIPE_COVERAGE).sort(), specRecipes);
  assert.deepEqual([...RENDER_RECIPES].sort(), ["keyword", "talking-card"]);

  // 原生版式原样通过
  assert.equal(toRenderRecipe("talking-card"), "talking-card");
  assert.equal(toRenderRecipe("keyword"), "keyword");

  // D 线默认仍拒绝：未实现版式必须抛错，不能静默换版式
  assert.throws(() => toRenderRecipe("data-viz"), RecipeUnsupportedError);
  assert.throws(() => toRenderRecipe("code-demo"), RecipeUnsupportedError);

  // 只有显式 M1 演示策略才降级，且结果必须在渲染层白名单内
  for (const recipe of RecipeSchema.options) {
    const mapped = toRenderRecipe(recipe, M1_DEMO_DEGRADE);
    assert.ok((RENDER_RECIPES as readonly string[]).includes(mapped), `${recipe} → ${mapped} 不在渲染层白名单`);
  }
  assert.equal(toRenderRecipe("data-viz", M1_DEMO_DEGRADE), "keyword");
  assert.equal(toRenderRecipe("code-demo", M1_DEMO_DEGRADE), "keyword");
});

test("mock：4 种版式齐全，预览与出片共用同一个降级结果", () => {
  const spec = buildSpec({ id: "sp_parity01", title: "版式覆盖", ratio: "9:16", voice: VOICES[0]! });
  const shots = spec.chapters[0]!.shots;
  const recipes = new Set(shots.map((shot) => shot.recipe));
  for (const recipe of RecipeSchema.options) assert.ok(recipes.has(recipe), `缺少版式 ${recipe}`);

  for (const shot of shots) {
    // 预览（StageView）与出片（mock 入队）都读这同一个字段
    assert.equal(shot.renderRecipe, toRenderRecipe(shot.recipe, M1_DEMO_DEGRADE), `${shot.id} 版式不一致`);
    assert.equal(shot.degraded, shot.renderRecipe !== shot.recipe, `${shot.id} 降级标记不一致`);
    assert.ok((RENDER_RECIPES as readonly string[]).includes(shot.renderRecipe));
  }

  const degraded = shots.filter((shot) => shot.degraded);
  assert.deepEqual(degraded.map((shot) => shot.recipe).sort(), ["code-demo", "data-viz"]);
  for (const shot of degraded) assert.equal(shot.renderRecipe, "keyword");

  // 图表/代码数据仍保留在 spec 里（渲染层补齐后可直接用），只是 M1 不入画
  assert.ok(shots.find((shot) => shot.recipe === "data-viz")!.chart);
  assert.ok(shots.find((shot) => shot.recipe === "code-demo")!.code);
});

test("出片 trace 记 RECIPE_DEGRADED，同一个 job 不重复记", () => {
  resetMockStore();
  mockApi.applySeed("render");
  mockApi.getThread("th_rain_neon");

  const events = readTrace().filter((event) => event.code === "RECIPE_DEGRADED");
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.jobId, "job_seed");
    assert.equal(event.policy, "m1-demo");
    assert.equal(event.to, "keyword");
    assert.ok(["data-viz", "code-demo"].includes(event.from));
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
