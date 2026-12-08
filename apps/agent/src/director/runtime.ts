/**
 * DirectorRuntime：把 Store / Skill / ToolRegistry / Loop 组装成可运行入口。
 *
 * 旧 LangGraph 仍是 fallback：这里不替换 `createAgent`，只新增运行时。
 */

import type { AgentDeps } from "../deps.js";
import type { CreateAgentOptions } from "../runtime.js";
import { createAgentDeps } from "../runtime.js";
import path from "node:path";
import { MemoryStore } from "../memory/store.js";
import { ArtifactStore } from "./artifact-store.js";
import { DirectorLoop, type DirectorRunInput } from "./loop.js";
import type { DirectorPlanner, DirectorPorts, DirectorRunResult, DirectorLimits } from "./types.js";
import { DEFAULT_DIRECTOR_LIMITS } from "./types.js";
import { SkillRegistry } from "./skills.js";
import { buildProjectSnapshot } from "./state.js";
import { createPhase1Registry } from "./tools/index.js";
import type { GenerationMode } from "../generation/mode.js";

export interface CreateDirectorRuntimeOptions {
  deps: AgentDeps;
  storeRoot: string;
  planner: DirectorPlanner;
  ports?: DirectorPorts;
  limits?: Partial<DirectorLimits>;
  memory?: MemoryStore;
  skillsDir?: string;
  projectId?: string;
  runId?: string;
  now?: () => number;
  throwOnError?: boolean;
  /** legacy（默认）或 beats；省略时读 AGENT_GENERATION。 */
  generation?: GenerationMode;
}

export class DirectorRuntime {
  readonly store: ArtifactStore;
  readonly skills: SkillRegistry;
  readonly registry: ReturnType<typeof createPhase1Registry>;
  readonly loop: DirectorLoop;
  readonly memory: MemoryStore;

  constructor(options: CreateDirectorRuntimeOptions) {
    const now = options.now ?? (() => Date.now());
    const limits: DirectorLimits = { ...DEFAULT_DIRECTOR_LIMITS, ...(options.limits ?? {}) };
    this.memory =
      options.memory ??
      new MemoryStore({
        dir: path.join(options.storeRoot, "memory"),
        now,
      });
    this.store = new ArtifactStore({
      root: options.storeRoot,
      projectId: options.projectId ?? "project_default",
      now,
    });
    this.skills = new SkillRegistry(options.skillsDir ? { dir: options.skillsDir } : {});

    // registry 的 project.get_state 需要 loop 当前状态；用闭包延迟绑定。
    let loop: DirectorLoop | null = null;
    this.registry = createPhase1Registry({
      ...(options.generation ? { generation: options.generation } : {}),
      snapshot: async () => {
        if (!loop || !loop.state) {
          throw new Error("DirectorLoop 尚未启动，无法读取 project state");
        }
        return buildProjectSnapshot({
          store: this.store,
          registry: this.registry,
          skills: this.skills,
          run: loop.state,
          limits,
          now,
        });
      },
    });

    this.loop = new DirectorLoop({
      store: this.store,
      registry: this.registry,
      skills: this.skills,
      deps: options.deps,
      planner: options.planner,
      ...(options.ports ? { ports: options.ports } : {}),
      limits,
      memory: this.memory,
      ...(options.runId ? { runId: options.runId } : {}),
      projectId: options.projectId ?? "project_default",
      now,
      ...(options.throwOnError !== undefined ? { throwOnError: options.throwOnError } : {}),
    });
    loop = this.loop;
  }

  run(input: DirectorRunInput = {}): Promise<DirectorRunResult> {
    return this.loop.run(input);
  }
}

export function createDirectorRuntime(options: CreateDirectorRuntimeOptions): DirectorRuntime {
  return new DirectorRuntime(options);
}

/** 便捷入口：从 CreateAgentOptions 构建 deps，再装配 Director。 */
export interface CreateDirectorAgentOptions extends CreateAgentOptions {
  storeRoot: string;
  planner: DirectorPlanner;
  ports?: DirectorPorts;
  limits?: Partial<DirectorLimits>;
  memory?: MemoryStore;
  skillsDir?: string;
  projectId?: string;
  runId?: string;
  throwOnError?: boolean;
  generation?: GenerationMode;
}

export function createDirectorAgent(options: CreateDirectorAgentOptions): DirectorRuntime {
  return createDirectorRuntime({
    deps: createAgentDeps(options),
    storeRoot: options.storeRoot,
    planner: options.planner,
    ...(options.ports ? { ports: options.ports } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
    ...(options.skillsDir ? { skillsDir: options.skillsDir } : {}),
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.runId ? { runId: options.runId } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.throwOnError !== undefined ? { throwOnError: options.throwOnError } : {}),
    ...(options.generation ? { generation: options.generation } : {}),
  });
}
