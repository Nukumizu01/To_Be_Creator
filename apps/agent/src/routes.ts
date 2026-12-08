/**
 * 条件边（纯函数，可单测）。
 *
 * 前半段：intake → brief → outline → script；
 * 中段：script → split → synth → concat → align → shots → resolve → validate。
 */

import { END } from "@langchain/langgraph";
import { wantsStart } from "./lib/intent.js";
import type { AgentStateType } from "./state.js";

export type RouteTarget =
  | "intake"
  | "discuss"
  | "previewScript"
  | "confirmBrief"
  | "scenes"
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
  if (!state.briefDraft) return END;
  // 用户明确说「开始生成」才跳过讨论；否则先进入讨论。
  if (wantsToStart(state)) return "previewScript";
  return "discuss";
}

/** 讨论回复后：同意开始 → 先出完整文稿 → 再确认需求。 */
export function afterDiscuss(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return state.startRequested ? "previewScript" : "intake";
}

/** 文稿预览后进入需求确认卡。 */
export function afterScriptPreview(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return "confirmBrief";
}

export function wantsToStart(state: AgentStateType): boolean {
  // 只看最新一句：首条消息里的「直接开始生成」不应在后续讨论中新话题时继续生效。
  const latest =
    [...(state.discussion ?? [])].reverse().find((turn) => turn.role === "me")?.text ??
    state.userInput;
  return wantsStart(latest);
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
  return state.specDraft?.chapter.shots ? "scenes" : END;
}

export function afterScenes(state: AgentStateType): RouteTarget {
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
