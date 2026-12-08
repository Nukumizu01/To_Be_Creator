/**
 * Beat / ShotPlan / ScenePlan 六个 write/patch 工具。
 *
 * 写入者唯一：
 * - create：beats.write / shotPlan.write / scenePlan.write
 * - patch：beats.patch / shotPlan.patch / scenePlan.patch（同一 artifact 的白名单 patch）
 *
 * 旧 shots.plan 仍是默认 fallback；只有 generation=beats 时才注册本组工具。
 */

import type { z } from "zod";
import { z as zod } from "zod";
import type { Shot, Word } from "@video/spec";
import { KIT_MANIFEST_VERSION } from "@video/render";
import { BudgetExceededError, makeLlmCallBudget } from "../../budgets.js";
import { callStructured } from "../../llm/structured.js";
import { ScriptSchema, type Brief, type Outline } from "../../schemas.js";
import type { SpecDraft } from "../../spec/draft.js";
import {
  BEAT_MAX_COUNT,
  assertBeatPlan,
  beatsArtifact,
  postprocessBeats,
} from "../../generation/beats.js";
import {
  buildBeatsMessages,
  buildScenePlanMessages,
  buildShotPlanMessages,
  BEATS_SYSTEM,
  SCENE_PLAN_SYSTEM,
  SHOT_PLAN_SYSTEM,
} from "../../generation/prompts.js";
import { buildScenePlan } from "../../generation/scenePlan.js";
import { expandCinematicScene } from "../../generation/sceneExpand.js";
import {
  applyArtDirectionToTheme,
  deriveArtDirection,
} from "../../generation/artDirection.js";
import {
  buildShotPlan,
  coerceShotPlanDraft,
  shotPlanArtifact,
  validateShotPlan,
} from "../../generation/shotPlan.js";
import {
  BeatsDraftSchema,
  ScenePlanDraftSchema,
  ScenePlanPatchSchema,
  ShotPlanDraftSchema,
  ShotPlanPatchSchema,
} from "../../generation/schemas.js";
import type {
  Beat,
  BeatsArtifact,
  ScenePlanArtifact,
  ShotPlanArtifact,
  ShotPlanShot,
} from "../../generation/types.js";
import type { ToolContext, ToolDefinition } from "../types.js";
import { toolError } from "../errors.js";
import {
  artifactPrecondition,
  asRecord,
  defineTool,
  latestOrFail,
  ok,
  videoProductionSkillPrecondition,
} from "./helpers.js";

const ExpectedRevision = zod.number().int().min(1).nullable();
const BeatId = zod.string().regex(/^bt\d{2,3}$/);
const ShotId = zod.string().regex(/^sh\d{2,3}$/);

interface LlmToolResult<T> {
  data: T;
  llmCalls: number;
  llmTokens: number;
}

async function callDirectorModel<T>(
  ctx: ToolContext,
  input: {
    node: string;
    schema: z.ZodType<T>;
    schemaName: string;
    system: string;
    messages: Array<{ role: "user"; content: string }>;
    temperature?: number;
    /** 生成类节点输出可达数万字符；默认 4096 token 会在 scenePlan 上截断成非法 JSON。 */
    maxTokens?: number;
  },
): Promise<LlmToolResult<T>> {
  const before = ctx.run.budget.llmCalls;
  const budget = makeLlmCallBudget({ ...legacyBudget(ctx), llmCalls: before });
  try {
    const result = await callStructured({
      model: ctx.deps.model,
      ledger: ctx.deps.ledger,
      threadId: ctx.run.runId,
      node: input.node,
      round: 0,
      budget,
      system: input.system,
      messages: input.messages,
      schema: input.schema,
      schemaName: input.schemaName,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(ctx.deps.creditPricing ? { creditPricing: ctx.deps.creditPricing } : {}),
      ...(ctx.deps.now ? { now: ctx.deps.now } : {}),
    });
    return {
      data: result.data,
      llmCalls: Math.max(1, budget.used - before),
      llmTokens: result.usage.in + result.usage.out,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const budgetExceeded = error instanceof BudgetExceededError;
    throw toolError({
      code: budgetExceeded ? "BUDGET_EXCEEDED" : "TOOL_INTERNAL_ERROR",
      message: `${input.node} LLM 调用失败：${message}`,
      path: `tools.${input.node}`,
      expected: "结构化输出通过 Zod 校验",
      actual: message,
      retryable: !budgetExceeded,
      suggestion: budgetExceeded ? "提高预算或缩短稿件" : "按结构化错误重试",
      nextActions: budgetExceeded ? ["ask_user"] : [input.node],
    });
  }
}

function legacyBudget(ctx: ToolContext) {
  return {
    renders: ctx.run.budget.legacy.renders,
    fixes: ctx.run.budget.legacy.fixes,
    turns: ctx.run.budget.legacy.turns,
    ttsCalls: ctx.run.budget.legacy.ttsCalls,
    llmCalls: ctx.run.budget.llmCalls,
  };
}

function recordOf(content: unknown, path: string): Record<string, unknown> {
  try {
    return asRecord(content);
  } catch {
    throw toolError({
      code: "TOOL_INTERNAL_ERROR",
      message: `${path} 不是 JSON 对象`,
      path,
      expected: "object",
      actual: typeof content,
      suggestion: "检查上游写入",
      nextActions: ["artifact.get"],
    });
  }
}

function wordsOf(content: unknown): Word[] {
  const record = recordOf(content, "artifacts.words");
  if (!Array.isArray(record["words"])) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "words artifact 缺少 words[]",
      path: "artifacts.words.words",
      expected: "words[]",
      actual: typeof record["words"],
      suggestion: "先完成 align.run",
      nextActions: ["align.run"],
    });
  }
  return record["words"] as Word[];
}

function sampleRateOf(content: unknown): number {
  const record = recordOf(content, "artifacts.words");
  const value = record["sampleRate"];
  return typeof value === "number" ? value : 32_000;
}

function totalSamplesOf(content: unknown, words: readonly Word[]): number {
  const record = recordOf(content, "artifacts.words");
  const draft = record["specDraft"];
  if (draft && typeof draft === "object") {
    const chapter = asRecord(asRecord(draft)["chapter"] ?? {});
    const measurement = asRecord(chapter["measurement"] ?? {});
    const asset = asRecord(measurement["asset"] ?? {});
    const duration = asset["durationSamples"];
    if (typeof duration === "number" && duration > 0) return duration;
  }
  return words[words.length - 1]?.endSample ?? 0;
}

function specDraftOf(content: unknown): SpecDraft {
  const record = recordOf(content, "artifacts.words");
  const draft = record["specDraft"];
  if (!draft || typeof draft !== "object") {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "words artifact 没有 specDraft，无法生成 scenePlan",
      path: "artifacts.words.specDraft",
      expected: "SpecDraft",
      actual: typeof draft,
      suggestion: "先完成 tts.synthesize / align.run",
      nextActions: ["tts.synthesize", "align.run"],
    });
  }
  const chapter = asRecord(asRecord(draft)["chapter"] ?? {});
  if (!Array.isArray(chapter["segments"]) || !chapter["measurement"]) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "specDraft 缺少 segments / measurement",
      path: "artifacts.words.specDraft.chapter",
      expected: "segments + measurement",
      actual: "missing",
      suggestion: "先完成 tts / align",
      nextActions: ["tts.synthesize", "align.run"],
    });
  }
  return draft as SpecDraft;
}

function scriptTextOf(content: unknown): string {
  const record = recordOf(content, "artifacts.script");
  const parsed = ScriptSchema.safeParse(record);
  if (!parsed.success) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "script artifact 不合法",
      path: "artifacts.script",
      expected: "script schema",
      actual: parsed.error.issues.map((issue) => issue.message).join("；"),
      suggestion: "重新生成 script",
      nextActions: ["script.write"],
    });
  }
  return parsed.data.text;
}

function beatsOf(content: unknown): { beats: Beat[]; artifact: BeatsArtifact } {
  const record = recordOf(content, "artifacts.beats");
  if (!Array.isArray(record["beats"])) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "beats artifact 缺少 beats[]",
      path: "artifacts.beats.beats",
      expected: "beats[]",
      actual: typeof record["beats"],
      suggestion: "先运行 beats.write",
      nextActions: ["beats.write"],
    });
  }
  return { beats: record["beats"] as Beat[], artifact: record as unknown as BeatsArtifact };
}

function shotsOf(content: unknown): { shots: ShotPlanShot[]; artifact: ShotPlanArtifact } {
  const record = recordOf(content, "artifacts.shotPlan");
  if (!Array.isArray(record["shots"])) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: "shotPlan artifact 缺少 shots[]",
      path: "artifacts.shotPlan.shots",
      expected: "shots[]",
      actual: typeof record["shots"],
      suggestion: "先运行 shotPlan.write",
      nextActions: ["shotPlan.write"],
    });
  }
  return { shots: record["shots"] as ShotPlanShot[], artifact: record as unknown as ShotPlanArtifact };
}

function recipeFor(block: string): "talking-card" | "keyword" | "data-viz" | "code-demo" {
  if (block === "data-chart" || block === "stat-slam") return "data-viz";
  if (block === "split-compare") return "keyword";
  return "talking-card";
}

function specShotsOf(
  records: ScenePlanArtifact["shots"],
  shots: readonly ShotPlanShot[],
): Shot[] {
  return records.map((record, index) => {
    const shot = shots[index]!;
    return {
      id: record.shotId,
      fromWord: record.fromWord,
      toWord: record.toWord,
      recipe: recipeFor(record.block),
      intent: shot.intent,
      beatType: shot.beatType,
      visualClaim: record.visualClaim,
      textRole: record.textRole,
      block: record.block,
      scene: record.scene,
      startFrame: 0,
      durationInFrames: 1,
    };
  });
}

function metricsOf(result: LlmToolResult<unknown>, started: number, ctx: ToolContext) {
  return {
    llmCalls: result.llmCalls,
    llmTokens: result.llmTokens,
    wallMs: ctx.now() - started,
  };
}

export function createGenerationTools(): ToolDefinition[] {
  return [
    /* ------------------------------------------------------------------ *
     * beats.write
     * ------------------------------------------------------------------ */
    defineTool({
      name: "beats.write",
      category: "write",
      description: "words + script → 8 类 Beat 新 revision；代码做覆盖 / 吸附切点 / 合并短拍 / 拆长拍。",
      inputSchema: zod.strictObject({ expectedRevision: ExpectedRevision }),
      outputSchema: zod.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("words", "beats.write 需要 words"),
        artifactPrecondition("script", "beats.write 需要 script"),
      ],
      sideEffects: { writes: ["beats"] },
      cost: { llmCalls: 1, llmTokens: 4_000, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 30_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `beats|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      // 真实 LLM 生成 25–30 拍 + 代码后处理；60s 会在 DeepSeek 长输出上误伤。
      timeout: { softMs: 120_000, hardMs: 240_000 },
      execute: async (input, ctx) => {
        const [wordsFound, scriptFound] = await Promise.all([
          latestOrFail(ctx, "words"),
          latestOrFail(ctx, "script"),
        ]);
        const words = wordsOf(wordsFound.content);
        const sampleRate = sampleRateOf(wordsFound.content);
        const totalSamples = totalSamplesOf(wordsFound.content, words);
        const scriptText = scriptTextOf(scriptFound.content);
        const brief = (await ctx.store.latest("brief"))?.content ?? null;
        const outline = (await ctx.store.latest("outline"))?.content ?? null;
        const started = ctx.now();

        const llm = await callDirectorModel(ctx, {
          node: "beats",
          schema: BeatsDraftSchema,
          schemaName: "BeatsDraft",
          system: BEATS_SYSTEM,
          messages: buildBeatsMessages({ brief, outline, scriptText, words }),
          temperature: 0.3,
          maxTokens: 8_000,
        });
        const processed = postprocessBeats(llm.data, words, sampleRate, totalSamples);
        const artifact = beatsArtifact(processed, {
          wordsRevision: wordsFound.ref.revision,
          scriptRevision: scriptFound.ref.revision,
          sampleRate,
          totalWords: words.length,
          totalSamples,
        });
        if (artifact.beats.length > BEAT_MAX_COUNT) {
          throw toolError({
            code: "BEAT_COVERAGE",
            message: `beat 数超过 ${BEAT_MAX_COUNT}`,
            path: "beats",
            expected: `<= ${BEAT_MAX_COUNT}`,
            actual: String(artifact.beats.length),
            suggestion: "合并相邻同主张短拍",
            nextActions: ["beats.write"],
          });
        }
        const ref = await ctx.store.write("beats", artifact, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`Beats r${ref.revision}：${artifact.beats.length} 拍`, {
          artifacts: [ref],
          data: {
            beats: artifact.beats.map((beat) => ({
              id: beat.id,
              beatType: beat.beatType,
              fromWord: beat.fromWord,
              toWord: beat.toWord,
            })),
            warnings: artifact.warnings,
          },
          metrics: metricsOf(llm, started, ctx),
          warnings: artifact.warnings,
          nextActions: [{ tool: "shotPlan.write", reason: "把 beat 映射成镜头" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * beats.patch
     * ------------------------------------------------------------------ */
    defineTool({
      name: "beats.patch",
      category: "write",
      description: "patch 单个 beat 的语义字段（beatType / keyPhrase / intent / energy）；词区间不可改。",
      patchOf: "beats.write",
      inputSchema: zod
        .strictObject({
          expectedRevision: ExpectedRevision,
          beatId: BeatId,
          beatType: zod.enum([
            "hook",
            "claim",
            "evidence",
            "mechanism",
            "contrast",
            "process",
            "example",
            "payoff",
          ]).optional(),
          keyPhrase: zod.string().min(1).max(40).optional(),
          intent: zod.string().min(1).max(120).optional(),
          energy: zod.enum(["low", "mid", "high"]).optional(),
        })
        .refine((value) => Object.keys(value).length > 2, "patch 至少改一个字段"),
      outputSchema: zod.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("beats", "beats.patch 需要 beats"),
      ],
      sideEffects: { writes: ["beats"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 5_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `beatsPatch|${String(input.expectedRevision)}|${input.beatId}|${JSON.stringify({
            beatType: input.beatType,
            keyPhrase: input.keyPhrase,
            intent: input.intent,
            energy: input.energy,
          })}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 10_000 },
      execute: async (input, ctx) => {
        const found = await latestOrFail(ctx, "beats");
        const { beats, artifact } = beatsOf(found.content);
        const index = beats.findIndex((beat) => beat.id === input.beatId);
        if (index < 0) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: `beats 里没有 ${input.beatId}`,
            path: "beats",
            expected: beats.map((beat) => beat.id).join(" / "),
            actual: input.beatId,
            suggestion: "先读取最新 beats",
            nextActions: ["artifact.get beats"],
          });
        }
        const next = [...beats];
        next[index] = {
          ...next[index]!,
          ...(input.beatType ? { beatType: input.beatType } : {}),
          ...(input.keyPhrase ? { keyPhrase: input.keyPhrase } : {}),
          ...(input.intent ? { intent: input.intent } : {}),
          ...(input.energy ? { energy: input.energy } : {}),
        };
        const { assertBeatPlan } = await import("../../generation/beats.js");
        const wordsFound = await latestOrFail(ctx, "words");
        const words = wordsOf(wordsFound.content);
        assertBeatPlan(next, words, artifact.sampleRate, artifact.totalSamples);
        const updated: BeatsArtifact = { ...artifact, beats: next };
        const ref = await ctx.store.write("beats", updated, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`Beats r${ref.revision}：patched ${input.beatId}`, {
          artifacts: [ref],
          data: { beat: next[index] },
          metrics: { wallMs: ctx.now() },
          nextActions: [{ tool: "shotPlan.write", reason: "beat 变更后重算镜头" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * shotPlan.write
     * ------------------------------------------------------------------ */
    defineTool({
      name: "shotPlan.write",
      category: "write",
      description: "beats → 每镜 visualClaim / block / textRole / primaryCarrier / revealPlan。",
      inputSchema: zod.strictObject({ expectedRevision: ExpectedRevision }),
      outputSchema: zod.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("beats", "shotPlan.write 需要 beats"),
        artifactPrecondition("words", "shotPlan.write 需要 words"),
        artifactPrecondition("script", "shotPlan.write 需要 script"),
      ],
      sideEffects: { writes: ["shotPlan"] },
      cost: { llmCalls: 1, llmTokens: 4_000, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 30_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `shotPlan|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      // 25+ 镜的 shotPlan 结构化输出实测 >60s；超时会留下“LLM 已返回、工具已失败”的脏状态。
      timeout: { softMs: 180_000, hardMs: 300_000 },
      execute: async (input, ctx) => {
        const [beatsFound, wordsFound, scriptFound] = await Promise.all([
          latestOrFail(ctx, "beats"),
          latestOrFail(ctx, "words"),
          latestOrFail(ctx, "script"),
        ]);
        const { beats } = beatsOf(beatsFound.content);
        const words = wordsOf(wordsFound.content);
        const scriptText = scriptTextOf(scriptFound.content);
        const started = ctx.now();
        const llm = await callDirectorModel(ctx, {
          node: "shotPlan",
          schema: ShotPlanDraftSchema,
          schemaName: "ShotPlanDraft",
          system: SHOT_PLAN_SYSTEM,
          messages: buildShotPlanMessages({ beats, words, scriptText }),
          temperature: 0.3,
          maxTokens: 8_000,
        });
        const coerced = coerceShotPlanDraft(llm.data, beats, scriptText);
        const built = buildShotPlan(coerced.draft, beats, scriptText, {
          allowDiversityFallback: true,
        });
        const warnings = [...new Set([...coerced.warnings, ...built.warnings])];
        const artifact = shotPlanArtifact(built.shots, {
          beatsRevision: beatsFound.ref.revision,
          wordsRevision: wordsFound.ref.revision,
          warnings,
        });
        const ref = await ctx.store.write("shotPlan", artifact, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`ShotPlan r${ref.revision}：${artifact.shots.length} 镜`, {
          artifacts: [ref],
          data: {
            shots: artifact.shots.map((shot) => ({
              id: shot.id,
              block: shot.block,
              beatId: shot.beatId,
              textRole: shot.textRole,
            })),
            warnings: artifact.warnings,
          },
          metrics: metricsOf(llm, started, ctx),
          warnings: artifact.warnings,
          nextActions: [{ tool: "scenePlan.write", reason: "把镜头展开成 scene" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * shotPlan.patch
     * ------------------------------------------------------------------ */
    defineTool({
      name: "shotPlan.patch",
      category: "write",
      description: "patch 单镜的 block / visualClaim / textRole 等视觉字段；词区间与 beat 不可改。",
      patchOf: "shotPlan.write",
      inputSchema: zod.strictObject({
        expectedRevision: ExpectedRevision,
        shotId: ShotId,
        patch: ShotPlanPatchSchema,
      }),
      outputSchema: zod.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("shotPlan", "shotPlan.patch 需要 shotPlan"),
        artifactPrecondition("beats", "shotPlan.patch 需要 beats"),
        artifactPrecondition("script", "shotPlan.patch 需要 script"),
      ],
      sideEffects: { writes: ["shotPlan"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 5_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `shotPlanPatch|${String(input.expectedRevision)}|${input.shotId}|${JSON.stringify(input.patch)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 10_000 },
      execute: async (input, ctx) => {
        const [planFound, beatsFound, scriptFound] = await Promise.all([
          latestOrFail(ctx, "shotPlan"),
          latestOrFail(ctx, "beats"),
          latestOrFail(ctx, "script"),
        ]);
        const { shots, artifact } = shotsOf(planFound.content);
        const { beats } = beatsOf(beatsFound.content);
        const scriptText = scriptTextOf(scriptFound.content);
        const index = shots.findIndex((shot) => shot.id === input.shotId);
        if (index < 0) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: `shotPlan 里没有 ${input.shotId}`,
            path: "shotPlan",
            expected: shots.map((shot) => shot.id).join(" / "),
            actual: input.shotId,
            suggestion: "先读取最新 shotPlan",
            nextActions: ["artifact.get shotPlan"],
          });
        }
        const next = [...shots];
        next[index] = { ...next[index]!, ...input.patch };
        validateShotPlan(next, beats, scriptText);
        const updated: ShotPlanArtifact = { ...artifact, shots: next };
        const ref = await ctx.store.write("shotPlan", updated, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`ShotPlan r${ref.revision}：patched ${input.shotId}`, {
          artifacts: [ref],
          data: { shot: next[index] },
          metrics: { wallMs: ctx.now() },
          nextActions: [{ tool: "scenePlan.write", reason: "block 变更后重建 scene" }],
        });
      },
    }),

    /* ------------------------------------------------------------------ *
     * scenePlan.write
     * ------------------------------------------------------------------ */
    defineTool({
      name: "scenePlan.write",
      category: "write",
      description: "shotPlan → 每镜 Scene（槽位/文本/图表/运动/atWord）；代码写 id/z/字号/布局。",
      inputSchema: zod.strictObject({ expectedRevision: ExpectedRevision }),
      outputSchema: zod.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("shotPlan", "scenePlan.write 需要 shotPlan"),
        artifactPrecondition("words", "scenePlan.write 需要 words"),
        artifactPrecondition("script", "scenePlan.write 需要 script"),
      ],
      sideEffects: { writes: ["scenePlan"] },
      cost: { llmCalls: 1, llmTokens: 6_000, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 40_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `scenePlan|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      // scenePlan 与 shotPlan 同量级；给足结构化输出时间。
      timeout: { softMs: 180_000, hardMs: 300_000 },
      execute: async (input, ctx) => {
        const [planFound, wordsFound, scriptFound] = await Promise.all([
          latestOrFail(ctx, "shotPlan"),
          latestOrFail(ctx, "words"),
          latestOrFail(ctx, "script"),
        ]);
        const { shots } = shotsOf(planFound.content);
        const words = wordsOf(wordsFound.content);
        const sampleRate = sampleRateOf(wordsFound.content);
        const totalSamples = totalSamplesOf(wordsFound.content, words);
        const scriptText = scriptTextOf(scriptFound.content);
        const draft = structuredClone(specDraftOf(wordsFound.content));
        const [briefFound, outlineFound] = await Promise.all([
          ctx.store.latest("brief"),
          ctx.store.latest("outline"),
        ]);
        const artDirection = deriveArtDirection({
          brief: (briefFound?.content ?? null) as Brief | null,
          outline: (outlineFound?.content ?? null) as Outline | null,
          scriptText,
        });
        const started = ctx.now();

        const llm = await callDirectorModel(ctx, {
          node: "scenePlan",
          schema: ScenePlanDraftSchema,
          schemaName: "ScenePlanDraft",
          system: SCENE_PLAN_SYSTEM,
          messages: buildScenePlanMessages({ shots, words, scriptText, artDirection }),
          temperature: 0.4,
          maxTokens: 12_000,
        });
        const built = buildScenePlan(llm.data, shots, words, sampleRate, totalSamples, scriptText);
        // Director 的 beats 链路和旧 scenes 节点必须收敛到同一套舞台语法，
        // 否则新脚本 E2E 会退回到「自由几何 + 小标签」。
        const usedTitles = new Set<string>();
        built.records.forEach((record, index) => {
          record.scene = expandCinematicScene({
            scene: record.scene,
            index,
            total: built.records.length,
            direction: artDirection,
            avoid: usedTitles,
          });
        });
        draft.theme = applyArtDirectionToTheme(draft.theme, artDirection);
        draft.chapter.shots = specShotsOf(built.records, shots);
        const artifact: ScenePlanArtifact = {
          shotPlanRevision: planFound.ref.revision,
          wordsRevision: wordsFound.ref.revision,
          blockManifestVersion: KIT_MANIFEST_VERSION,
          shots: built.records,
          specDraft: draft,
          warnings: built.warnings,
        };
        const ref = await ctx.store.write("scenePlan", artifact, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(
          `ScenePlan r${ref.revision}：${built.records.length} 镜 / ${built.records.reduce((sum, record) => sum + record.scene.layers.length, 0)} 层`,
          {
            artifacts: [ref],
            data: {
              shots: built.records.map((record) => ({
                shotId: record.shotId,
                block: record.block,
                layers: record.scene.layers.length,
              })),
              warnings: built.warnings,
            },
            metrics: metricsOf(llm, started, ctx),
            warnings: built.warnings,
            nextActions: [{ tool: "spec.resolve", reason: "atWord → 帧" }],
          },
        );
      },
    }),

    /* ------------------------------------------------------------------ *
     * scenePlan.patch
     * ------------------------------------------------------------------ */
    defineTool({
      name: "scenePlan.patch",
      category: "write",
      description: "patch 单镜 scene 的槽位/文本/图表/运动/atWord，并重新跑槽位与锚点校验。",
      patchOf: "scenePlan.write",
      inputSchema: zod.strictObject({
        expectedRevision: ExpectedRevision,
        shotId: ShotId,
        patch: ScenePlanPatchSchema,
      }),
      outputSchema: zod.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        artifactPrecondition("scenePlan", "scenePlan.patch 需要 scenePlan"),
        artifactPrecondition("shotPlan", "scenePlan.patch 需要 shotPlan"),
        artifactPrecondition("words", "scenePlan.patch 需要 words"),
        artifactPrecondition("script", "scenePlan.patch 需要 script"),
      ],
      sideEffects: { writes: ["scenePlan"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 10_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `scenePlanPatch|${String(input.expectedRevision)}|${input.shotId}|${JSON.stringify(input.patch)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 10_000, hardMs: 20_000 },
      execute: async (input, ctx) => {
        const [sceneFound, planFound, wordsFound, scriptFound] = await Promise.all([
          latestOrFail(ctx, "scenePlan"),
          latestOrFail(ctx, "shotPlan"),
          latestOrFail(ctx, "words"),
          latestOrFail(ctx, "script"),
        ]);
        const artifact = recordOf(sceneFound.content, "artifacts.scenePlan") as unknown as ScenePlanArtifact;
        const { shots } = shotsOf(planFound.content);
        const words = wordsOf(wordsFound.content);
        const sampleRate = sampleRateOf(wordsFound.content);
        const totalSamples = totalSamplesOf(wordsFound.content, words);
        const scriptText = scriptTextOf(scriptFound.content);
        const index = artifact.shots.findIndex((record) => record.shotId === input.shotId);
        if (index < 0) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: `scenePlan 里没有 ${input.shotId}`,
            path: "scenePlan",
            expected: artifact.shots.map((record) => record.shotId).join(" / "),
            actual: input.shotId,
            suggestion: "先读取最新 scenePlan",
            nextActions: ["artifact.get scenePlan"],
          });
        }

        const drafts = artifact.shots.map((record) => {
          if (record.shotId !== input.shotId) return record.input;
          return {
            ...record.input,
            ...input.patch,
            shotId: record.shotId,
          };
        });
        const rebuilt = buildScenePlan(
          { shots: drafts },
          shots,
          words,
          sampleRate,
          totalSamples,
          scriptText,
        );
        const [briefFound, outlineFound] = await Promise.all([
          ctx.store.latest("brief"),
          ctx.store.latest("outline"),
        ]);
        const artDirection = deriveArtDirection({
          brief: (briefFound?.content ?? null) as Brief | null,
          outline: (outlineFound?.content ?? null) as Outline | null,
          scriptText,
        });
        const usedTitles = new Set<string>();
        rebuilt.records.forEach((record, index) => {
          record.scene = expandCinematicScene({
            scene: record.scene,
            index,
            total: rebuilt.records.length,
            direction: artDirection,
            avoid: usedTitles,
          });
        });
        const nextDraft = structuredClone(artifact.specDraft);
        nextDraft.chapter.shots = specShotsOf(rebuilt.records, shots);
        const updated: ScenePlanArtifact = {
          ...artifact,
          shots: rebuilt.records,
          specDraft: nextDraft,
          warnings: [...artifact.warnings, ...rebuilt.warnings],
        };
        const ref = await ctx.store.write("scenePlan", updated, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`ScenePlan r${ref.revision}：patched ${input.shotId}`, {
          artifacts: [ref],
          data: { shot: rebuilt.records[index]! },
          metrics: { wallMs: ctx.now() },
          nextActions: [{ tool: "spec.resolve", reason: "scene 变更后重新投影帧" }],
        });
      },
    }),
  ];
}
