import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import { InsufficientCreditsError } from "../ledger/ledger.js";
import type { AgentStateUpdate } from "../state.js";

export function getThreadId(config?: LangGraphRunnableConfig): string {
  const value = config?.configurable?.["thread_id"];
  if (typeof value === "string" && value.length > 0) return value;
  return "thread_local";
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function abort(reason: string, detail: string): AgentStateUpdate {
  return { abortReason: reason, abortDetail: detail };
}

/**
 * 余额不足不是普通失败：必须让异常穿出节点，LangGraph 才不会把当前节点
 * 写成“已完成”的 checkpoint；API 停在节点边界，充值后可继续。
 */
export function rethrowIfInsufficient(error: unknown): void {
  if (error instanceof InsufficientCreditsError) throw error;
}
