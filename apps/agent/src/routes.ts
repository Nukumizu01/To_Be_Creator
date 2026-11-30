/**
 * 条件边（纯函数，可单测）。
 *
 * 铁律：节点里不写门槛判断；预算、拒绝回环、abort 都在这里决定。
 */

import { END } from "@langchain/langgraph";
import type { AgentStateType } from "./state.js";

export type RouteTarget =
  | "intake"
  | "confirmBrief"
  | "writeOutline"
  | "confirmOutline"
  | "writeScript"
  | typeof END;

export function afterIntake(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return "confirmBrief";
}

/**
 * brief 拒绝 → 回 confirmBrief（带 patch 的草稿会再次展示）；
 * 批准 → outline。没有 brief 说明 intake 失败过，直接结束。
 */
export function afterConfirmBrief(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  if (state.briefApproved && state.brief) return "writeOutline";
  if (state.briefDraft) return "confirmBrief";
  return END;
}

/** 第一次生成或重生成后，都必须再确认一次。 */
export function afterOutline(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  if (!state.outline) return END;
  return "confirmOutline";
}

/**
 * outline 拒绝 → **必须回 outline 重生成**，不能回到 confirmOutline 空转。
 * confirmOutline 节点会保证拒绝时至少写入一条重生成指令。
 */
export function afterConfirmOutline(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  if (state.outlineApproved && state.outline) return "writeScript";
  if (state.outline) return "writeOutline";
  return END;
}

/** 前半段到 script 结束；后续 tts / render / verify 由下一段图接。 */
export function afterScript(state: AgentStateType): RouteTarget {
  if (state.abortReason) return END;
  return END;
}
