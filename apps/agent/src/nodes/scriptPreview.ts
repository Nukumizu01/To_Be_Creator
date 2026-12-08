/**
 * scriptPreview：需求确认前的完整文稿。
 *
 * 放在 discuss 之后、confirmBrief 之前，只产出可读文本；
 * 真正的 sections Script 仍在确认大纲后生成。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import { makeLlmCallBudget } from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import { callStructured } from "../llm/structured.js";
import {
  SCRIPT_PREVIEW_SYSTEM,
  buildScriptPreviewMessages,
} from "../llm/prompts/scriptPreview.js";
import { ScriptPreviewSchema } from "../schemas.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, getThreadId, rethrowIfInsufficient } from "./shared.js";

export function createScriptPreviewNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.briefDraft) {
      return abort("BRIEF_DRAFT_MISSING", "scriptPreview 需要先有 briefDraft");
    }

    const llmBudget = makeLlmCallBudget(state.budget);
    try {
      const result = await callStructured({
        model: deps.model,
        ledger: deps.ledger,
        threadId: getThreadId(config),
        node: "scriptPreview",
        round: 0,
        budget: llmBudget,
        system: SCRIPT_PREVIEW_SYSTEM,
        messages: buildScriptPreviewMessages(state.briefDraft, state.directives),
        schema: ScriptPreviewSchema,
        schemaName: "ScriptPreview",
        temperature: 0.5,
        ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });

      return {
        scriptPreview: `《${result.data.title}》\n\n${result.data.text}`,
        budget: {
          ...state.budget,
          llmCalls: llmBudget.used,
        },
      };
    } catch (error) {
      rethrowIfInsufficient(error);
      // 预览失败不阻断确认；confirmBrief 仍然可以展示需求卡。
      return {
        scriptPreview: null,
        budget: {
          ...state.budget,
          llmCalls: llmBudget.used,
        },
      };
    }
  };
}
