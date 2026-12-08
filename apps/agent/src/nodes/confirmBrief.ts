/**
 * confirmBrief：第一个确认点。
 *
 * interrupt 之前没有任何副作用；resume 只做 patch 合并与路由。
 * 拒绝 → briefApproved=false，边回到本节点重新展示草稿。
 */

import { interrupt } from "@langchain/langgraph";
import { BudgetExceededError, assertTurnAllowed } from "../budgets.js";
import {
  ConfirmBriefInterruptSchema,
  ContractValidationError,
  parseBriefResume,
} from "../contracts.js";
import {
  applyBriefPatch,
  filterQuestions,
  finalizeBrief,
  unresolvedAfterPatch,
} from "../lib/brief.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

export function createConfirmBriefNode() {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.briefDraft) {
      return abort("BRIEF_DRAFT_MISSING", "intake 没有产出 briefDraft");
    }

    const payload = ConfirmBriefInterruptSchema.parse({
      kind: "confirm_brief" as const,
      brief: state.briefDraft,
      questions: filterQuestions(state.briefQuestions, state.briefUnresolved),
      ...(state.scriptPreview ? { scriptPreview: state.scriptPreview } : {}),
    });

    // 重放时这里会立即返回 resume 值；下面全部是纯计算。
    const raw = interrupt(payload);

    const turns = state.budget.turns + 1;
    try {
      assertTurnAllowed(turns);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_TURNS" : "BRIEF_CONFIRM_FAILED",
          errorMessage(error),
        ),
      };
    }

    let resume;
    try {
      resume = parseBriefResume(raw);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          "INVALID_RESUME",
          error instanceof ContractValidationError ? error.message : errorMessage(error),
        ),
      };
    }

    const nextDraft = applyBriefPatch(state.briefDraft, resume.edits);
    const nextUnresolved = unresolvedAfterPatch(state.briefUnresolved, resume.edits);
    const nextQuestions = filterQuestions(state.briefQuestions, nextUnresolved);

    if (resume.approved) {
      return {
        briefDraft: nextDraft,
        brief: finalizeBrief(nextDraft),
        briefEdits: resume.edits ?? null,
        briefQuestions: nextQuestions,
        briefUnresolved: nextUnresolved,
        briefApproved: true,
        lastResumeKey: resume.idempotencyKey,
        ...(resume.notes ? { directives: resume.notes } : {}),
        budget: { ...state.budget, turns },
      };
    }

    return {
      briefDraft: nextDraft,
      brief: null,
      briefEdits: resume.edits ?? null,
      briefQuestions: nextQuestions,
      briefUnresolved: nextUnresolved,
      briefApproved: false,
      briefRejections: state.briefRejections + 1,
      lastResumeKey: resume.idempotencyKey,
      ...(resume.notes ? { directives: resume.notes } : {}),
      budget: { ...state.budget, turns },
    };
  };
}
