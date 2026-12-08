/**
 * scenes：让 Agent 直接为每个镜头生成自由 Scene。
 *
 * 不再依赖 block / slot 版式：LLM 直接写 region + 图层 + 运动；
 * 代码只做 id / 校验 / atWord 边界，不提供模板式兜底。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import type { Scene, Shot } from "@video/spec";
import { makeLlmCallBudget } from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import {
  FREEFORM_SCENE_SYSTEM,
  buildFreeformSceneMessages,
} from "../generation/prompts.js";
import { FreeformSceneDraftSchema, type FreeformSceneDraft } from "../generation/schemas.js";
import { buildFreeformScene } from "../generation/scenePlan.js";
import {
  applyArtDirectionToTheme,
  deriveArtDirection,
} from "../generation/artDirection.js";
import { expandCinematicScene } from "../generation/sceneExpand.js";
import { callStructured } from "../llm/structured.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId, rethrowIfInsufficient } from "./shared.js";
import { visualV2Enabled } from "../lib/visualMode.js";

/**
 * 一次让模型画 3 个镜头。
 *
 * 自由画面每个镜头 3–8 个图层，4 镜的 JSON + 推理会在 8192 max_tokens 处被截断；
 * 截断后 content 可能是空字符串，重试 2 次也只是重复撞同一上限。
 * 批次之间互不依赖，并行发可以避免十几镜串行 5 分钟以上。
 */
export const SCENE_BATCH_SIZE = 3;
const SCENE_MAX_TOKENS = 8192;

function isTruncation(error: unknown): boolean {
  return /finish_reason=length|max_tokens/iu.test(errorMessage(error));
}

/** 画面构建失败后，带着具体几何错误让模型重画；最多再修 2 轮。 */
export const MAX_SCENE_REPAIRS = 2;

type SceneDraftShot = FreeformSceneDraft["shots"][number];

function sceneFailureText(error: unknown): string {
  const base = errorMessage(error);
  const fields = error as { expected?: unknown; actual?: unknown; suggestion?: unknown };
  const extras: string[] = [];
  if (typeof fields.expected === "string" && fields.expected.length > 0) {
    extras.push(`期望：${fields.expected}`);
  }
  if (typeof fields.actual === "string" && fields.actual.length > 0) {
    extras.push(`实际：${fields.actual}`);
  }
  if (typeof fields.suggestion === "string" && fields.suggestion.length > 0) {
    extras.push(`建议：${fields.suggestion}`);
  }
  return extras.length > 0 ? `${base}（${extras.join("；")}）` : base;
}

export function createScenesNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    // Phase 0 回滚开关：关掉 V2 时保留 shots 的 legacy 视觉，scenes 不再覆盖。
    if (!visualV2Enabled()) return {};
    const draft = state.specDraft;
    if (!draft?.chapter.shots || !draft.chapter.measurement) {
      return abort("SCENES_INPUT_INCOMPLETE", "scenes 需要 shots 与 measurement");
    }

    const shots = draft.chapter.shots;
    const words = draft.chapter.measurement.words;
    const scriptText = draft.chapter.text;
    const sampleRate = draft.sampleRate;
    const totalSamples = draft.chapter.measurement.asset.durationSamples;
    const llmBudget = makeLlmCallBudget(state.budget);
    const artDirection = deriveArtDirection({
      brief: state.brief,
      outline: state.outline,
      scriptText,
    });

    const startSampleOf = (shot: Shot): number => words[shot.fromWord]?.startSample ?? 0;
    const endSampleOf = (shot: Shot): number => {
      const next = shots[shots.indexOf(shot) + 1];
      return next ? (words[next.fromWord]?.startSample ?? totalSamples) : totalSamples;
    };

    async function generateBatch(batch: Shot[]): Promise<Map<string, Scene>> {
      const built = new Map<string, Scene>();
      let pendingShots = batch;
      let repair: { failures: Array<{ shotId: string; message: string }>; previous: unknown } | undefined;

      for (let attempt = 0; ; attempt += 1) {
        const batchIds = new Set(pendingShots.map((shot) => shot.id));
        const result = await callStructured({
          model: deps.model,
          ledger: deps.ledger,
          threadId: getThreadId(config),
          node: "scenes",
          round: attempt,
          budget: llmBudget,
          system: FREEFORM_SCENE_SYSTEM,
          messages: buildFreeformSceneMessages({
            shots: pendingShots.map((shot) => ({
              id: shot.id,
              fromWord: shot.fromWord,
              toWord: shot.toWord,
              ...(shot.title ? { title: shot.title } : {}),
            })),
            words,
            scriptText,
            artDirection,
            ...(state.brief ? { brief: state.brief } : {}),
            ...(state.outline ? { outline: state.outline } : {}),
            ...(repair ? { repair } : {}),
          }),
          schema: FreeformSceneDraftSchema,
          schemaName: "FreeformSceneDraft",
          temperature: 0.7,
          maxTokens: SCENE_MAX_TOKENS,
          ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        });

        const draftById = new Map<string, SceneDraftShot>();
        for (const item of result.data.shots) {
          // 模型偶尔会多画本批之外的镜头；只收本批 id，避免跨批覆盖。
          if (batchIds.has(item.shotId)) draftById.set(item.shotId, item);
        }

        const failures: Array<{ shotId: string; message: string }> = [];
        const failedDrafts: unknown[] = [];
        for (const shot of pendingShots) {
          const sceneDraft = draftById.get(shot.id);
          if (!sceneDraft) {
            failures.push({ shotId: shot.id, message: "没有返回这个镜头的画面" });
            continue;
          }
          try {
            built.set(
              shot.id,
              buildFreeformScene({
                shot,
                draft: sceneDraft,
                words,
                shotStartSample: startSampleOf(shot),
                shotEndSample: endSampleOf(shot),
                sampleRate,
                scriptText,
              }),
            );
          } catch (error) {
            failures.push({ shotId: shot.id, message: sceneFailureText(error) });
            failedDrafts.push(sceneDraft);
          }
        }

        if (failures.length === 0) return built;
        if (attempt >= MAX_SCENE_REPAIRS) {
          throw new Error(
            `画面连续 ${attempt + 1} 次未通过校验：${failures
              .map((failure) => `${failure.shotId} ${failure.message}`)
              .join("；")}`,
          );
        }
        pendingShots = failures.map((failure) => shots.find((shot) => shot.id === failure.shotId)!);
        repair = { failures, previous: failedDrafts };
      }
    }



    /** 撞到输出上限时不要把整条会话判死：拆半重画，单镜仍截断才失败。 */
    async function generateBatchResilient(batch: Shot[]): Promise<Map<string, Scene>> {
      try {
        return await generateBatch(batch);
      } catch (error) {
        if (!isTruncation(error) || batch.length <= 1) throw error;
        const middle = Math.ceil(batch.length / 2);
        const [left, right] = await Promise.all([
          generateBatchResilient(batch.slice(0, middle)),
          generateBatchResilient(batch.slice(middle)),
        ]);
        const merged = new Map(left);
        for (const [shotId, scene] of right) merged.set(shotId, scene);
        return merged;
      }
    }

    const sceneById = new Map<string, Scene>();
    try {
      const batches: Shot[][] = [];
      for (let offset = 0; offset < shots.length; offset += SCENE_BATCH_SIZE) {
        batches.push(shots.slice(offset, offset + SCENE_BATCH_SIZE));
      }
      const settled = await Promise.allSettled(batches.map((batch) => generateBatchResilient(batch)));
      // 余额不足必须抛回图外，不能因为另一个批次的普通失败被降级成 abort。
      for (const result of settled) {
        if (result.status === "rejected") rethrowIfInsufficient(result.reason);
      }
      const rejected = settled.find(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      if (rejected) {
        return {
          budget: { ...state.budget, llmCalls: llmBudget.used },
          ...abort("SCENE_BUILD_FAILED", errorMessage(rejected.reason)),
        };
      }
      for (const result of settled) {
        if (result.status !== "fulfilled") continue;
        for (const [shotId, scene] of result.value) sceneById.set(shotId, scene);
      }
    } catch (error) {
      rethrowIfInsufficient(error);
      return {
        budget: { ...state.budget, llmCalls: llmBudget.used },
        ...abort("SCENE_GENERATION_FAILED", errorMessage(error)),
      };
    }

    const next = structuredClone(draft);
    next.theme = applyArtDirectionToTheme(next.theme, artDirection);
    const usedTitles = new Set<string>();
    for (let index = 0; index < shots.length; index += 1) {
      const shot = shots[index]!;
      const scene = sceneById.get(shot.id);
      if (!scene) {
        return abort("SCENE_DRAFT_MISSING", `Agent 没有为镜头 ${shot.id} 生成画面`);
      }
      const expanded = expandCinematicScene({
        scene,
        index,
        total: shots.length,
        direction: artDirection,
        narration: words
          .slice(shot.fromWord, shot.toWord + 1)
          .map((word) => word.t)
          .join(""),
        avoid: usedTitles,
      });
      const title = expanded.layers.find((layer) => layer.kind === "text");
      if (title?.kind === "text") usedTitles.add(title.text);
      next.chapter.shots![index] = {
        ...shot,
        scene: expanded,
      };
    }

    return {
      specDraft: next,
      budget: {
        ...state.budget,
        llmCalls: llmBudget.used,
      },
    };
  };
}
