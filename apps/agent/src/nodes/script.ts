/**
 * script：逐节写稿 + 五条规则检查 + 带定性反馈重试。
 *
 * 规则门槛全部在 lib/scriptRules.ts；这里只编排“写 → 规范化 → 检查 → 重写”。
 */

import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import {
  AGENT_LIMITS,
  BudgetExceededError,
  makeLlmCallBudget,
} from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import { assembleScript } from "../lib/script.js";
import { checkScript, formatScriptIssuesForPrompt } from "../lib/scriptRules.js";
import { SCRIPT_SYSTEM, buildScriptMessages } from "../llm/prompts/script.js";
import { callStructured } from "../llm/structured.js";
import { ScriptDraftSchema } from "../schemas.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId, rethrowIfInsufficient } from "./shared.js";

export function createScriptNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.brief || !state.outline) {
      return abort("SCRIPT_INPUT_MISSING", "script 需要已确认的 brief 和 outline");
    }

    const llmBudget = makeLlmCallBudget(state.budget);
    const contract = await safeContract(deps, state);
    let feedback: string | null = null;
    let lastIssues: string[] = [];

    for (let attempt = 1; attempt <= AGENT_LIMITS.maxScriptAttempts; attempt += 1) {
      let draft;
      try {
        const result = await callStructured({
          model: deps.model,
          ledger: deps.ledger,
          threadId: getThreadId(config),
          node: "script",
          round: attempt - 1,
          budget: llmBudget,
          system: SCRIPT_SYSTEM,
          messages: buildScriptMessages({
            brief: state.brief,
            outline: state.outline,
            contract,
            feedback,
            directives: state.directives,
          }),
          schema: ScriptDraftSchema,
          schemaName: "ScriptDraft",
          temperature: 0.7,
          ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        });
        draft = result.data;
      } catch (error) {
        rethrowIfInsufficient(error);
        return {
          budget: { ...state.budget, llmCalls: llmBudget.used },
          scriptAttempts: attempt,
          scriptIssues: lastIssues,
          ...abort(
            error instanceof BudgetExceededError ? "MAX_LLM_CALLS" : "SCRIPT_LLM_FAILED",
            errorMessage(error),
          ),
        };
      }

      const assembled = assembleScript(draft, state.outline, state.brief.durationSec);
      if (!assembled.ok) {
        lastIssues = [`SCRIPT_SECTION_MISMATCH: ${assembled.error}`];
        feedback = assembled.error;
        continue;
      }

      const checked = checkScript(assembled.script.text, state.brief.durationSec);
      if (checked.ok) {
        return {
          script: assembled.script,
          scriptAttempts: attempt,
          scriptIssues: [],
          budget: { ...state.budget, llmCalls: llmBudget.used },
        };
      }

      lastIssues = checked.issues.map((issue) => `${issue.code}: ${issue.message}`);
      feedback = formatScriptIssuesForPrompt(checked.issues);
    }

    return {
      budget: { ...state.budget, llmCalls: llmBudget.used },
      script: null,
      scriptAttempts: AGENT_LIMITS.maxScriptAttempts,
      scriptIssues: lastIssues,
      ...abort("SCRIPT_RULES_FAILED", lastIssues.join("\n")),
    };
  };
}

async function safeContract(deps: AgentDeps, state: AgentStateType) {
  try {
    return await deps.tools.goodVido.brief({
      intent: state.brief!.topic,
      durationSec: state.brief!.durationSec,
    });
  } catch {
    return {
      durationSec: state.brief!.durationSec,
      layers: [],
      aslSec: 2.5,
      commonFailures: [],
    };
  }
}
