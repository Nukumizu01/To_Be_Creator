import type { LangGraphRunnableConfig } from "@langchain/langgraph";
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
