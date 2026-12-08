/**
 * shots：LLM 只写锚点/recipe/视觉/cues；确定性后处理补连续区间、合并/拆分、cue 归位。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import { BudgetExceededError, makeLlmCallBudget } from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import { finalizeShots } from "../lib/shots.js";
import { buildShotsMessages, SHOTS_SYSTEM } from "../llm/prompts/shots.js";
import { callStructured } from "../llm/structured.js";
import { ShotDraftListSchema } from "../schemas.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId, rethrowIfInsufficient } from "./shared.js";

export function createShotsNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft) return abort("SHOTS_INPUT_MISSING", "shots 需要 specDraft");
    if (!state.brief || !state.outline || !state.script) {
      return abort("SHOTS_CONTEXT_MISSING", "shots 需要 brief/outline/script");
    }
    const measurement = draft.chapter.measurement;
    if (!measurement || measurement.words.length === 0) {
      return abort("SHOTS_WORDS_MISSING", "shots 需要 align 产出的 words");
    }

    const llmBudget = makeLlmCallBudget(state.budget);

    let result;
    try {
      result = await callStructured({
        model: deps.model,
        ledger: deps.ledger,
        threadId: getThreadId(config),
        node: "shots",
        round: 0,
        budget: llmBudget,
        system: SHOTS_SYSTEM,
        messages: buildShotsMessages({
          brief: state.brief,
          outline: state.outline,
          script: state.script,
          words: measurement.words,
          directives: state.directives,
        }),
        schema: ShotDraftListSchema,
        schemaName: "ShotDraftList",
        temperature: 0.4,
        // 90s 视频的分镜 JSON 可能超过默认 4096；撞上限会被截断成非法 JSON。
        maxTokens: 8192,
        ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });
    } catch (error) {
      rethrowIfInsufficient(error);
      return {
        budget: { ...state.budget, llmCalls: llmBudget.used },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_LLM_CALLS" : "SHOTS_FAILED",
          errorMessage(error),
        ),
      };
    }

    let finalized;
    try {
      finalized = finalizeShots(
        result.data.shots,
        measurement.words,
        draft.sampleRate,
        measurement.asset.durationSamples,
      );
    } catch (error) {
      return {
        budget: { ...state.budget, llmCalls: llmBudget.used },
        ...abort("SHOTS_POSTPROCESS_FAILED", errorMessage(error)),
      };
    }

    const next = structuredClone(draft);
    next.chapter.shots = finalized.shots;
    next.droppedCues = finalized.droppedCues;

    return {
      specDraft: next,
      droppedCues: finalized.droppedCues,
      shotWarnings: finalized.warnings,
      shotCount: finalized.shots.length,
      budget: { ...state.budget, llmCalls: llmBudget.used },
    };
  };
}
