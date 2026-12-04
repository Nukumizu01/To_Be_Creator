/**
 * 条件边（纯函数，可单测）。
 *
 * 前半段：intake → brief → outline → script；
 * 中段：script → split → synth → concat → align → shots → resolve → validate。
 */

import { END } from "@langchain/langgraph";
import type { AgentStateType } from "./state.js";

export type RouteTarget =
  | "intake"
  | "confirmBrief"
  | "writeOutline"
  | "confirmOutline"
  | "writeScript"
  | "split"
  | "synth"
  | "concat"
  | "align"
  | "shots"
  | "resolve"
  | "validate"
  | "render"
  | typeof END;

export function afterIntake(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return "confirmBrief";
}

export function afterConfirmBrief(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  if (state.briefApproved && state.brief) return "writeOutline";
  if (state.briefDraft) return "confirmBrief";
  return END;
}

export function afterOutline(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  if (!state.outline) return END;
  return "confirmOutline";
}

export function afterConfirmOutline(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  if (state.outlineApproved && state.outline) return "writeScript";
  if (state.outline) return "writeOutline";
  return END;
}

export function afterScript(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.script ? "split" : END;
}

export function afterSplit(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.specDraft ? "synth" : END;
}

export function afterSynth(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.specDraft ? "concat" : END;
}

export function afterConcat(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.specDraft?.chapter.segments ? "align" : END;
}

export function afterAlign(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  const words = state.specDraft?.chapter.measurement?.words;
  return words && words.length > 0 ? "shots" : END;
}

export function afterShots(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.specDraft?.chapter.shots ? "resolve" : END;
}

export function afterResolve(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.specDraft?.chapter.shots ? "validate" : END;
}

export function afterValidate(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.specId ? "render" : END;
}

export function afterRender(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return END;
}
