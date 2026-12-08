import path from "node:path";
import type { AgentDeps } from "../deps.js";
import type { Ledger } from "../ledger/ledger.js";
import { LlmDirectorPlanner } from "./planner.js";
import { createDirectorRuntime } from "./runtime.js";
import type { DirectorRunInput } from "./loop.js";
import type {
  DirectorLimits,
  DirectorPlanner,
  DirectorPorts,
  DirectorRunResult,
} from "./types.js";

/**
 * Director 上线入口（Phase 1-1）：
 * 把 DirectorRuntime 装成服务端可调用的一次 run。
 *
 * 默认 planner = LlmDirectorPlanner（每轮一次 LLM 决策）；
 * 测试 / 回放可注入 ScriptedPlanner + ports。
 * 旧 LangGraph 图不删除：Director 的 compute/generation 工具内部仍调用旧节点。
 */
export interface DirectorServerConfig {
  planner?: DirectorPlanner;
  ports?: DirectorPorts;
  storeRoot?: string;
  limits?: Partial<DirectorLimits>;
  now?: () => number;
}

export interface RunDirectorServerOptions extends DirectorServerConfig {
  deps: AgentDeps;
  ledger: Ledger;
  threadId: string;
  input?: DirectorRunInput;
}

export async function runDirectorServer(
  options: RunDirectorServerOptions,
): Promise<DirectorRunResult> {
  const planner =
    options.planner ??
    new LlmDirectorPlanner({
      model: options.deps.model,
      ledger: options.ledger,
      threadId: options.threadId,
    });
  const runtime = createDirectorRuntime({
    deps: options.deps,
    storeRoot:
      options.storeRoot ?? path.join(process.cwd(), "out", "director", options.threadId),
    planner,
    ...(options.ports ? { ports: options.ports } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.now ? { now: options.now } : {}),
    projectId: options.threadId,
    runId: `run_${options.threadId}`,
    throwOnError: false,
  });
  return runtime.run(options.input ?? {});
}
