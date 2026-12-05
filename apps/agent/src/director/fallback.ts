/**
 * 迁移期开关：新 Director loop 失败可回退旧 LangGraph。
 *
 * 旧图不删除；调用方显式选择 runtime，或由环境变量 AGENT_RUNTIME 决定。
 */

export type RuntimeMode = "director" | "legacy";

export interface FallbackOptions<T> {
  runDirector: () => Promise<T>;
  runLegacy: () => Promise<T>;
  onFallback?: (error: unknown) => void;
}

export interface FallbackResult<T> {
  mode: RuntimeMode;
  result: T;
  error?: unknown;
}

export async function runDirectorWithFallback<T>(
  options: FallbackOptions<T>,
): Promise<FallbackResult<T>> {
  try {
    return { mode: "director", result: await options.runDirector() };
  } catch (error) {
    options.onFallback?.(error);
    return { mode: "legacy", result: await options.runLegacy(), error };
  }
}

export function resolveRuntimeMode(env: NodeJS.ProcessEnv = process.env): RuntimeMode {
  const raw = env["AGENT_RUNTIME"]?.trim().toLowerCase();
  return raw === "director" ? "director" : "legacy";
}
