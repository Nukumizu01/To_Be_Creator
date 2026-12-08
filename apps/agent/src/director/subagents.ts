import type { ArtifactKind } from "./types.js";

/**
 * Phase 4：子 Agent 契约。
 *
 * 子 Agent 不做成独立 runtime（delegate 关闭，Director 自己调工具），
 * 而是用 Skill + artifact 所有权表达：
 * - 每个子 Agent 一份 Skill（怎么想、怎么做、何时停）；
 * - `owns` 声明独占写入的 artifact（一个字段只有一个写入者）；
 * - `tools` 声明允许调用的工具，越界即契约错误；
 * - `issues` 声明允许产出的 Issue 阶段。
 */

export const SUB_AGENT_IDS = ["writer", "storyboard", "critic", "fixer"] as const;
export type SubAgentId = (typeof SUB_AGENT_IDS)[number];

export interface SubAgentSpec {
  id: SubAgentId;
  title: string;
  /** 对应 skills/<skill>.md。 */
  skill: string;
  owns: ArtifactKind[];
  tools: string[];
  issues: Array<"still" | "video">;
}

export const SUB_AGENTS: Record<SubAgentId, SubAgentSpec> = {
  writer: {
    id: "writer",
    title: "Writer（大纲 / 稿件 / Beat）",
    skill: "writer",
    owns: ["outline", "script", "beats"],
    tools: ["brief.write", "outline.write", "script.write", "beats.write", "beats.patch"],
    issues: [],
  },
  storyboard: {
    id: "storyboard",
    title: "Storyboard（ShotPlan / ScenePlan / 分镜）",
    skill: "storyboard",
    owns: ["shotPlan", "scenePlan", "storyboard"],
    tools: [
      "shots.plan",
      "shotPlan.write",
      "shotPlan.patch",
      "scenePlan.write",
      "scenePlan.patch",
      "render.storyboard",
    ],
    issues: [],
  },
  critic: {
    id: "critic",
    title: "Critic（静帧 / 成片评审）",
    skill: "critic",
    owns: ["verifyStills", "verifyVideo"],
    tools: ["verify.stills", "verify.video"],
    issues: ["still", "video"],
  },
  fixer: {
    id: "fixer",
    title: "Fixer（按 Issue 修复）",
    skill: "fixer",
    owns: ["specProposal"],
    tools: ["beats.patch", "shotPlan.patch", "scenePlan.patch"],
    issues: [],
  },
};

export type SubAgentContractCode = "SUBAGENT_CONTRACT_INVALID";

export class SubAgentContractError extends Error {
  override readonly name = "SubAgentContractError";
  readonly code: SubAgentContractCode = "SUBAGENT_CONTRACT_INVALID";
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`子 Agent 契约不成立：${errors.join("；")}`);
    this.errors = errors;
  }
}

export interface SubAgentValidationOptions {
  /** 当前 registry 可用的工具名；省略不校验工具。 */
  tools?: Iterable<string>;
  /** 当前 skills 目录可用的 skill 名；省略不校验 skill。 */
  skills?: Iterable<string>;
}

const SKILL_NAME = /^[a-z0-9-]+$/u;

export function validateSubAgents(
  agents: readonly SubAgentSpec[] = Object.values(SUB_AGENTS),
  options: SubAgentValidationOptions = {},
): string[] {
  const errors: string[] = [];
  const toolSet = options.tools ? new Set(options.tools) : null;
  const skillSet = options.skills ? new Set(options.skills) : null;
  const owners = new Map<string, string>();
  const ids = new Set<string>();

  for (const agent of agents) {
    if (ids.has(agent.id)) {
      errors.push(`子 Agent id 重复：${agent.id}`);
    }
    ids.add(agent.id);

    if (!SKILL_NAME.test(agent.skill)) {
      errors.push(`${agent.id}: skill 名非法（${agent.skill}）`);
    } else if (skillSet && !skillSet.has(agent.skill)) {
      errors.push(`${agent.id}: 缺少 Skill ${agent.skill}`);
    }

    if (agent.tools.length === 0) {
      errors.push(`${agent.id}: tools 不能为空`);
    }
    for (const tool of new Set(agent.tools)) {
      if (toolSet && !toolSet.has(tool)) {
        errors.push(`${agent.id}: 未知工具 ${tool}`);
      }
    }
    if (agent.owns.length === 0 && agent.issues.length === 0) {
      errors.push(`${agent.id}: 至少声明一个 artifact 或 Issue 阶段`);
    }

    for (const artifact of new Set(agent.owns)) {
      const previous = owners.get(artifact);
      if (previous && previous !== agent.id) {
        errors.push(`artifact ${artifact} 同时被 ${previous} 与 ${agent.id} 声明写入`);
      } else {
        owners.set(artifact, agent.id);
      }
    }
  }

  return errors;
}

export function assertSubAgentContracts(
  agents: readonly SubAgentSpec[] = Object.values(SUB_AGENTS),
  options: SubAgentValidationOptions = {},
): void {
  const errors = validateSubAgents(agents, options);
  if (errors.length > 0) throw new SubAgentContractError(errors);
}

export function subAgentForArtifact(artifact: ArtifactKind): SubAgentId | null {
  for (const agent of Object.values(SUB_AGENTS)) {
    if (agent.owns.includes(artifact)) return agent.id;
  }
  return null;
}

/** 总控 Skill：加载后可按旧流程调用所有子 Agent 工具。 */
export const SUB_AGENT_UMBRELLA_SKILL = "video-production";

export function subAgentOwnersForTool(tool: string): SubAgentId[] {
  return Object.values(SUB_AGENTS)
    .filter((agent) => agent.tools.includes(tool))
    .map((agent) => agent.id);
}

export interface ToolOwnershipCheck {
  ok: boolean;
  /** 声明该工具的子 Agent；空数组表示非子 Agent 工具。 */
  owners: SubAgentId[];
  activeSkills: string[];
}

/**
 * 工具归属闸门：子 Agent 工具必须由对应 Skill 或总控 Skill 加载后才能调用。
 * 未声明归属的工具（读工具、通用 compute）不受影响。
 */
export function checkToolOwnership(
  tool: string,
  activeSkills: Iterable<string>,
  options: { umbrellaSkills?: readonly string[] } = {},
): ToolOwnershipCheck {
  const active = [...activeSkills];
  const owners = subAgentOwnersForTool(tool);
  if (owners.length === 0) return { ok: true, owners, activeSkills: active };
  const umbrella = options.umbrellaSkills ?? [SUB_AGENT_UMBRELLA_SKILL];
  const allowed =
    owners.some((id) => active.includes(SUB_AGENTS[id].skill)) ||
    umbrella.some((skill) => active.includes(skill));
  return { ok: allowed, owners, activeSkills: active };
}

/** critic 产出的 Issue 统一标 stage 并归给 fixer。 */
export function attributeIssuesToFixer<T extends object>(
  issues: readonly T[],
  stage: "still" | "video",
): Array<T & { stage: "still" | "video"; owner: "fixer" }> {
  return issues.map((issue) => ({ ...issue, stage, owner: "fixer" as const }));
}
