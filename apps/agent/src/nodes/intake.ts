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
import { answerProductQuestion } from "../lib/assistantReply.js";
import { buildBriefDraft } from "../lib/brief.js";
import type { BriefField } from "../schemas.js";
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

    // 能力/操作类问题：不抽视频字段，不调 LLM，直接回答后继续讨论。
    const latestText =
      [...(state.discussion ?? [])].reverse().find((turn) => turn.role === "me")?.text ??
      state.userInput;
    const productAnswer = answerProductQuestion(latestText);
    if (productAnswer) {
      const allFields: BriefField[] = ["topic", "duration", "tone", "audience"];
      return {
        briefDraft:
          state.briefDraft ??
          buildBriefDraft({
            topic: "",
            durationSec: null,
            tone: null,
            audience: null,
            missing: allFields,
            questions: [],
          }),
        briefQuestions: [],
        // 已经有 briefDraft 时保留当前的缺口（哪怕是空数组），不能用“全缺”把已完整的需求打回重问。
        briefUnresolved: state.briefDraft ? state.briefUnresolved : allFields,
        intakeReply: productAnswer,
        budget: {
          ...state.budget,
          turns,
        },
      };
    }

    try {
      const result = await callStructured({
        model: deps.model,
        ledger: deps.ledger,
        threadId: getThreadId(config),
        node: "intake",
        round: 0,
        budget: llmBudget,
        system: INTAKE_SYSTEM,
        messages: buildIntakeMessages(state.userInput, state.discussion),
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
        intakeReply: result.data.reply ?? null,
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
