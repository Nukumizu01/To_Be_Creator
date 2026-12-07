/**
 * scenes：让 Agent 直接为每个镜头生成自由 Scene。
 *
 * 不再依赖 block / slot 版式：LLM 直接写 region + 图层 + 运动；
 * 代码只做 id / 校验 / atWord 边界，不提供模板式兜底。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import { makeLlmCallBudget } from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import {
  FREEFORM_SCENE_SYSTEM,
  buildFreeformSceneMessages,
} from "../generation/prompts.js";
import { FreeformSceneDraftSchema } from "../generation/schemas.js";
import { buildFreeformScene } from "../generation/scenePlan.js";
import { callStructured } from "../llm/structured.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId, rethrowIfInsufficient } from "./shared.js";

export function createScenesNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft?.chapter.shots || !draft.chapter.measurement) {
      return abort("SCENES_INPUT_INCOMPLETE", "scenes 需要 shots 与 measurement");
    }

    const shots = draft.chapter.shots;
    const words = draft.chapter.measurement.words;
    const scriptText = draft.chapter.text;
    const llmBudget = makeLlmCallBudget(state.budget);

    let result;
    try {
      result = await callStructured({
        model: deps.model,
        ledger: deps.ledger,
        threadId: getThreadId(config),
        node: "scenes",
        round: 0,
        budget: llmBudget,
        system: FREEFORM_SCENE_SYSTEM,
        messages: buildFreeformSceneMessages({
          shots: shots.map((shot) => ({
            id: shot.id,
            fromWord: shot.fromWord,
            toWord: shot.toWord,
            ...(shot.title ? { title: shot.title } : {}),
          })),
          words,
          scriptText,
        }),
        schema: FreeformSceneDraftSchema,
        schemaName: "FreeformSceneDraft",
        temperature: 0.7,
        ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });
    } catch (error) {
      rethrowIfInsufficient(error);
      return abort("SCENE_GENERATION_FAILED", errorMessage(error));
    }

    const byId = new Map(result.data.shots.map((item) => [item.shotId, item]));
    const totalSamples = draft.chapter.measurement.asset.durationSamples;
    const next = structuredClone(draft);

    for (let index = 0; index < shots.length; index += 1) {
      const shot = shots[index]!;
      const sceneDraft = byId.get(shot.id);
      if (!sceneDraft) {
        return abort("SCENE_DRAFT_MISSING", `Agent 没有为镜头 ${shot.id} 生成画面`);
      }
      const startSample = words[shot.fromWord]?.startSample ?? 0;
      const nextShot = shots[index + 1];
      const endSample = nextShot
        ? (words[nextShot.fromWord]?.startSample ?? totalSamples)
        : totalSamples;
      try {
        const scene = buildFreeformScene({
          shot,
          draft: sceneDraft,
          words,
          shotStartSample: startSample,
          shotEndSample: endSample,
          sampleRate: draft.sampleRate,
          scriptText,
        });
        next.chapter.shots![index] = { ...shot, scene };
      } catch (error) {
        return abort("SCENE_BUILD_FAILED", errorMessage(error));
      }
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
