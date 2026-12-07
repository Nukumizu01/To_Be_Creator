/**
 * outline：Brief + 创作契约 → 分节大纲。
 *
 * 模型只给内容与相对时长；id 与整数秒由 lib/outline 装配。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import {
  BudgetExceededError,
  assertTurnAllowed,
  makeLlmCallBudget,
} from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import { assembleOutline } from "../lib/outline.js";
import { OUTLINE_SYSTEM, buildOutlineMessages } from "../llm/prompts/outline.js";
import { callStructured } from "../llm/structured.js";
import { OutlineDraftSchema } from "../schemas.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId, rethrowIfInsufficient } from "./shared.js";

export function createOutlineNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.brief) {
      return abort("BRIEF_MISSING", "outline 需要先有已确认的 brief");
    }

    const revision = state.outlineRevision + 1;
    const llmBudget = makeLlmCallBudget(state.budget);

    try {
      assertTurnAllowed(state.budget.turns);
    } catch (error) {
      return abort(
        error instanceof BudgetExceededError ? "MAX_TURNS" : "OUTLINE_FAILED",
        errorMessage(error),
      );
    }

    let contract;
    try {
      contract = await deps.tools.goodVido.brief({
        intent: state.brief.topic,
        durationSec: state.brief.durationSec,
      });
    } catch {
      // 工具失败时不让整条链路断：用空契约继续，时长缩放仍由代码保证。
      contract = {
        durationSec: state.brief.durationSec,
        layers: [],
        aslSec: 2.5,
        commonFailures: [],
      };
    }

    try {
      const result = await callStructured({
        model: deps.model,
        ledger: deps.ledger,
        threadId: getThreadId(config),
        node: "outline",
        round: revision - 1,
        budget: llmBudget,
        system: OUTLINE_SYSTEM,
        messages: buildOutlineMessages({
          brief: state.brief,
          contract,
          previousOutline: state.outline,
          edits: state.outlineEdits,
          revision,
          directives: state.directives,
        }),
        schema: OutlineDraftSchema,
        schemaName: "OutlineDraft",
        temperature: 0.6,
        ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });

      const outline = assembleOutline(
        result.data,
        state.brief.durationSec,
        state.outlineEdits ?? undefined,
      );

      return {
        outline,
        outlineApproved: false,
        outlineRevision: revision,
        outlineEdits: null,
        budget: {
          ...state.budget,
          llmCalls: llmBudget.used,
        },
      };
    } catch (error) {
      rethrowIfInsufficient(error);
      return {
        budget: {
          ...state.budget,
          llmCalls: llmBudget.used,
        },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_LLM_CALLS" : "OUTLINE_FAILED",
          errorMessage(error),
        ),
      };
    }
  };
}
