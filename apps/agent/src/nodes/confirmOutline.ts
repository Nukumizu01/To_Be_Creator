/**
 * confirmOutline：第二个确认点。
 *
 * 拒绝时一定写回 outlineEdits（至少一条重生成指令），
 * 路由 afterConfirmOutline 会去 outline 重生成，而不是回到本节点空转。
 */

import { interrupt } from "@langchain/langgraph";
import { BudgetExceededError, assertTurnAllowed } from "../budgets.js";
import {
  ConfirmOutlineInterruptSchema,
  ContractValidationError,
  parseOutlineResume,
} from "../contracts.js";
import { ensureOutlineRegenerationPatch } from "../lib/outline.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

export function createConfirmOutlineNode() {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.outline) {
      return abort("OUTLINE_MISSING", "confirmOutline 没有可确认的大纲");
    }

    const payload = ConfirmOutlineInterruptSchema.parse({
      kind: "confirm_outline" as const,
      outline: state.outline,
      editableSections: state.outline.sections.map((section) => section.id),
    });

    const raw = interrupt(payload);

    const turns = state.budget.turns + 1;
    try {
      assertTurnAllowed(turns);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_TURNS" : "OUTLINE_CONFIRM_FAILED",
          errorMessage(error),
        ),
      };
    }

    let resume;
    try {
      resume = parseOutlineResume(raw);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          "INVALID_RESUME",
          error instanceof ContractValidationError ? error.message : errorMessage(error),
        ),
      };
    }

    const knownIds = new Set(state.outline.sections.map((section) => section.id));
    for (const section of resume.edits?.sections ?? []) {
      if (!knownIds.has(section.id)) {
        return abort(
          "INVALID_RESUME",
          `outline resume 指向不存在的章节：${section.id}`,
        );
      }
    }

    if (resume.approved) {
      return {
        outlineApproved: true,
        outlineEdits: resume.edits ?? null,
        lastResumeKey: resume.idempotencyKey,
        ...(resume.notes ? { directives: resume.notes } : {}),
        budget: { ...state.budget, turns },
      };
    }

    return {
      outlineApproved: false,
      outlineEdits: ensureOutlineRegenerationPatch(resume.edits),
      outlineRejections: state.outlineRejections + 1,
      lastResumeKey: resume.idempotencyKey,
      ...(resume.notes ? { directives: resume.notes } : {}),
      budget: { ...state.budget, turns },
    };
  };
}
