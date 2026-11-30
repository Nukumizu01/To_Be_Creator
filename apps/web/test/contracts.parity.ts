/**
 * 契约对齐的“编译期”断言（由 `pnpm check:contract` 跑 tsc）。
 *
 * 双向赋值 = 两边类型等价：
 *   前端 AgentInterrupt / Resume / Brief / Question / Outline / *Edits
 *     ≡ apps/agent/src/contracts.ts + schemas.ts 的 z.infer 结果
 *   前端 Recipe ≡ packages/spec 的 Recipe（4 值）
 *   前端 Recipe ≡ packages/render 的 m1-demo 映射（唯一来源，2 值）
 *
 * 这些是 no-op 赋值，只为了让 tsc 在契约漂移时直接红掉。
 */

import type {
  AgentInterrupt as BackendInterrupt,
  RenderResume as BackendRenderResume,
  Resume as BackendResume,
  TimelineEntry as BackendTimelineEntry,
} from "../../agent/src/contracts.ts";
import type {
  Brief as BackendBrief,
  BriefPatch as BackendBriefPatch,
  Outline as BackendOutline,
  OutlinePatch as BackendOutlinePatch,
  Question as BackendQuestion,
} from "../../agent/src/schemas.ts";
import type { Recipe as SpecRecipe, Shot as SpecShotType } from "../../../packages/spec/src/chapter.ts";
import { RECIPES as RENDER_RECIPES } from "../../../packages/render/src/types.ts";
import type {
  AgentInterrupt,
  Brief,
  BriefEdits,
  Outline,
  OutlineEdits,
  Question,
  Recipe,
  Resume,
  SpecShot,
  TimelineEntry,
} from "../src/lib/contracts.ts";
import { m1RenderRecipe } from "@video/render/m1-demo";
import { RECIPE_COVERAGE } from "../src/lib/recipe.ts";
import type { RenderRecipe } from "../src/lib/contracts.ts";

declare const webInterrupt: AgentInterrupt;
declare const backendInterrupt: BackendInterrupt;

// interrupt：双向等价
const interruptToBackend: BackendInterrupt = webInterrupt;
const interruptToWeb: AgentInterrupt = backendInterrupt;

declare const webResume: Resume;
declare const backendResume: BackendResume;
const resumeToBackend: BackendResume = webResume;
const resumeToWeb: Resume = backendResume;

declare const webRenderResume: Extract<Resume, { kind: "render" }>;
declare const backendRenderResume: BackendRenderResume;
const renderResumeToBackend: BackendRenderResume = webRenderResume;
const renderResumeToWeb: Extract<Resume, { kind: "render" }> = backendRenderResume;

declare const webTimeline: TimelineEntry;
declare const backendTimeline: BackendTimelineEntry;
const timelineToBackend: BackendTimelineEntry = webTimeline;
const timelineToWeb: TimelineEntry = backendTimeline;

declare const webBrief: Brief;
declare const backendBrief: BackendBrief;
const briefToBackend: BackendBrief = webBrief;
const briefToWeb: Brief = backendBrief;

declare const webQuestion: Question;
declare const backendQuestion: BackendQuestion;
const questionToBackend: BackendQuestion = webQuestion;
const questionToWeb: Question = backendQuestion;

declare const webOutline: Outline;
declare const backendOutline: BackendOutline;
const outlineToBackend: BackendOutline = webOutline;
const outlineToWeb: Outline = backendOutline;

declare const webBriefEdits: BriefEdits;
declare const backendBriefPatch: BackendBriefPatch;
const briefEditsToBackend: BackendBriefPatch = webBriefEdits;
const briefPatchToWeb: BriefEdits = backendBriefPatch;

declare const webOutlineEdits: OutlineEdits;
declare const backendOutlinePatch: BackendOutlinePatch;
const outlineEditsToBackend: BackendOutlinePatch = webOutlineEdits;
const outlinePatchToWeb: OutlineEdits = backendOutlinePatch;

// Recipe：spec 4 值双向等价；渲染层 2 值是它的显式子集
declare const webRecipe: Recipe;
declare const specRecipe: SpecRecipe;
const recipeToSpec: SpecRecipe = webRecipe;
const specToRecipe: Recipe = specRecipe;

const degradedToRender: RenderRecipe = m1RenderRecipe("data-viz");
const renderUnion: (typeof RENDER_RECIPES)[number] = degradedToRender;
const recipeCoverage: Record<Recipe, true> = RECIPE_COVERAGE;

// SpecShot：前端只读投影由 spec Shot 派生（recipe 4 值一致，帧号原样透传）
declare const specShot: SpecShotType;
const mappedShotRecipe: RenderRecipe = m1RenderRecipe(specShot.recipe);
const shotProjection: SpecShot = {
  id: specShot.id,
  fromWord: specShot.fromWord,
  toWord: specShot.toWord,
  recipe: specShot.recipe,
  title: specShot.title ?? "",
  ...(specShot.kicker ? { kicker: specShot.kicker } : {}),
  ...(specShot.bullets ? { bullets: specShot.bullets } : {}),
  ...(specShot.chart ? { chart: specShot.chart } : {}),
  ...(specShot.code ? { code: specShot.code } : {}),
  startFrame: specShot.startFrame,
  durationInFrames: specShot.durationInFrames,
  renderRecipe: mappedShotRecipe,
  degraded: mappedShotRecipe !== specShot.recipe,
};

// 运行时用得着，避免 noUnusedLocals 报错（本文件只做断言）
export const __assertions = {
  interruptToBackend,
  interruptToWeb,
  resumeToBackend,
  resumeToWeb,
  renderResumeToBackend,
  renderResumeToWeb,
  timelineToBackend,
  timelineToWeb,
  briefToBackend,
  briefToWeb,
  questionToBackend,
  questionToWeb,
  outlineToBackend,
  outlineToWeb,
  briefEditsToBackend,
  briefPatchToWeb,
  outlineEditsToBackend,
  outlinePatchToWeb,
  recipeToSpec,
  specToRecipe,
  renderUnion,
  recipeCoverage,
  shotProjection,
};
