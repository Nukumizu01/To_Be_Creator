/**
 * 把 Director 的 artifact 适配成旧 LangGraph 节点的 state（Phase 1 迁移层）。
 *
 * 旧节点不改；新工具构造一个完整的 AgentStateType 传给节点，再把 update 合并回来。
 * 这样旧图仍是 fallback，新 loop 也可以复用同一套节点逻辑。
 */

import { initialBudget } from "../budgets.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";

export function createLegacyState(partial: Partial<AgentStateType> = {}): AgentStateType {
  return {
    userInput: "",
    discussion: [],
    directives: [],
    discussRounds: 0,
    startRequested: null,
    intakeReply: null,
    scriptPreview: null,
    briefDraft: null,
    briefQuestions: [],
    briefUnresolved: [],
    brief: null,
    briefEdits: null,
    briefApproved: null,
    briefRejections: 0,
    outline: null,
    outlineEdits: null,
    outlineApproved: null,
    outlineRevision: 0,
    outlineRejections: 0,
    script: null,
    scriptAttempts: 0,
    scriptIssues: [],
    specDraft: null,
    specId: null,
    specRevision: 1,
    specStatus: "none",
    dirtySegments: null,
    specSummary: null,
    droppedCues: [],
    shotWarnings: [],
    segmentCount: 0,
    wordCount: 0,
    shotCount: 0,
    renderJobId: null,
    renderMp4: null,
    renderTimeline: [],
    renderStatus: "idle",
    verifyIssues: [],
    verifyScore: null,
    m1Substitutions: [],
    budget: initialBudget(),
    intakeAttempts: 0,
    lastResumeKey: null,
    abortReason: null,
    abortDetail: null,
    ...partial,
  };
}

/**
 * 合并节点 update：旧节点返回的都是整值快照（specDraft 已经结构化 clone），
 * 直接覆盖即可；budget 由调用方单独同步，避免两套计数器互相覆盖。
 */
export function applyLegacyUpdate(
  state: AgentStateType,
  update: AgentStateUpdate,
): AgentStateType {
  const next = { ...state } as AgentStateType;
  for (const [key, value] of Object.entries(update)) {
    if (key === "budget") continue;
    (next as unknown as Record<string, unknown>)[key] = value;
  }
  return next;
}

export function legacyAbort(state: AgentStateType): { code: string; message: string } | null {
  if (!state.abortReason) return null;
  return {
    code: state.abortReason,
    message: state.abortDetail ?? state.abortReason,
  };
}
