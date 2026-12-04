/**
 * intake：首条消息 → briefDraft + 追问列表。
 *
 * 只做编排：调一次结构化模型，把结果交给 lib/brief 装配。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import {
  BudgetExceededError,
  assertTurnAllowed,
  makeLlmCallBudget,
} from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import { buildBriefDraft } from "../lib/brief.js";
import { INTAKE_SYSTEM, buildIntakeMessages } from "../llm/prompts/intake.js";
import { callStructured } from "../llm/structured.js";
import { IntakeOutputSchema } from "../schemas.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId, rethrowIfInsufficient } from "./shared.js";

export function createIntakeNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (state.userInput.trim().length === 0) {
      return abort("MISSING_INPUT", "首条用户消息为空，无法抽取主题");
    }

    const turns = state.budget.turns + 1;
    try {
      assertTurnAllowed(turns);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_TURNS" : "INTAKE_FAILED",
          errorMessage(error),
        ),
      };
    }

    const llmBudget = makeLlmCallBudget(state.budget);

    try {
      const result = await callStructured({
        model: deps.model,
        ledger: deps.ledger,
        threadId: getThreadId(config),
        node: "intake",
        round: 0,
        budget: llmBudget,
        system: INTAKE_SYSTEM,
        messages: buildIntakeMessages(state.userInput),
        schema: IntakeOutputSchema,
        schemaName: "IntakeOutput",
        temperature: 0.2,
        ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
        ...(deps.now ? { now: deps.now } : {}),
      });

      return {
        briefDraft: buildBriefDraft(result.data),
        briefQuestions: result.data.questions,
        briefUnresolved: result.data.missing,
        intakeAttempts: result.attempts,
        budget: {
          ...state.budget,
          turns,
          llmCalls: llmBudget.used,
        },
      };
    } catch (error) {
      rethrowIfInsufficient(error);
      return {
        budget: {
          ...state.budget,
          turns,
          llmCalls: llmBudget.used,
        },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_LLM_CALLS" : "INTAKE_FAILED",
          errorMessage(error),
        ),
      };
    }
  };
}
