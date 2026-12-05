/**
 * Phase 1 工具共用 helper：artifact 读取、旧节点 budget 同步、前置条件。
 */

import type { VideoSpec } from "@video/spec";
import { toolError } from "../errors.js";
import type {
  ArtifactRef,
  ToolContext,
  ToolDefinition,
  ToolPrecondition,
  ToolSuccess,
} from "../types.js";
import { applyLegacyUpdate, createLegacyState, legacyAbort } from "../legacy-state.js";
import type { AgentStateType, AgentStateUpdate } from "../../state.js";
import type { BudgetState } from "../../budgets.js";

export const VIDEO_PRODUCTION_SKILL = "video-production";

export async function latestOrFail(
  ctx: ToolContext,
  kind: string,
): Promise<{ ref: ArtifactRef; content: unknown }> {
  const found = await ctx.store.latest(kind);
  if (!found) {
    throw toolError({
      code: "PRECONDITION_FAILED",
      message: `缺少前置 artifact：${kind}`,
      path: `artifacts.${kind}`,
      expected: `${kind} 已存在`,
      actual: "未找到",
      suggestion: `先运行产出 ${kind} 的工具`,
      nextActions: [`产出 ${kind}`, "project.get_state"],
    });
  }
  return found;
}

export async function latestOptional(
  ctx: ToolContext,
  kind: string,
): Promise<{ ref: ArtifactRef; content: unknown } | null> {
  return ctx.store.latest(kind);
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw toolError({
      code: "TOOL_INTERNAL_ERROR",
      message: "artifact 内容不是 JSON 对象",
      path: "artifact.content",
      expected: "object",
      actual: typeof value,
      suggestion: "检查写入方",
      nextActions: ["artifact.get"],
    });
  }
  return value as Record<string, unknown>;
}

export async function writeArtifact(
  ctx: ToolContext,
  kind: string,
  content: unknown,
  expectedRevision: number | null | "any" = "any",
): Promise<ArtifactRef> {
  return ctx.store.write(kind, content, {
    toolCallId: ctx.toolCallId,
    expectedRevision,
  });
}

export function artifactPrecondition(kind: string, description: string): ToolPrecondition {
  return {
    id: `artifact:${kind}`,
    description,
    check: async (_input, ctx) => {
      const found = await ctx.store.latest(kind);
      if (!found) {
        throw toolError({
          code: "PRECONDITION_FAILED",
          message: `缺少前置 artifact：${kind}`,
          path: `artifacts.${kind}`,
          expected: `${kind} 已存在`,
          actual: "未找到",
          suggestion: `先运行产出 ${kind} 的工具`,
          nextActions: [`产出 ${kind}`, "project.get_state"],
        });
      }
    },
  };
}

export function videoProductionSkillPrecondition(): ToolPrecondition {
  return {
    id: "skill:video-production",
    description: "开始视频任务前已加载 video-production Skill",
    check: (_input, ctx) => {
      if (!ctx.run.activeSkills.has(VIDEO_PRODUCTION_SKILL)) {
        throw toolError({
          code: "PRECONDITION_FAILED",
          message: "开始视频任务前必须先加载 video-production Skill",
          path: "run.activeSkills",
          expected: `activeSkills 包含 ${VIDEO_PRODUCTION_SKILL}`,
          actual: [...ctx.run.activeSkills.keys()].join(",") || "空",
          suggestion: `调用 skill.load(${VIDEO_PRODUCTION_SKILL})`,
          nextActions: [`skill.load ${VIDEO_PRODUCTION_SKILL}`],
        });
      }
    },
  };
}

export function legacyBudgetFrom(ctx: ToolContext): BudgetState {
  return {
    renders: ctx.run.budget.legacy.renders,
    fixes: ctx.run.budget.legacy.fixes,
    turns: ctx.run.budget.legacy.turns,
    ttsCalls: ctx.run.budget.legacy.ttsCalls,
    llmCalls: ctx.run.budget.llmCalls,
  };
}

export function syncLegacyBudget(ctx: ToolContext, budget: BudgetState | null): void {
  if (!budget) return;
  ctx.run.budget.legacy = {
    renders: budget.renders,
    fixes: budget.fixes,
    turns: budget.turns,
    ttsCalls: budget.ttsCalls,
    llmCalls: budget.llmCalls,
  };
  ctx.run.budget.llmCalls = budget.llmCalls;
}

/**
 * 运行一个旧节点：构造 state → 调节点 → 合并 update。
 * 节点 abort 时抛统一 ToolError；budget 从节点返回值同步。
 */
export async function runLegacyNode(
  ctx: ToolContext,
  node: (state: AgentStateType, config?: unknown) => Promise<AgentStateUpdate>,
  partial: Partial<AgentStateType>,
): Promise<{ state: AgentStateType; update: AgentStateUpdate }> {
  const state = createLegacyState({
    ...partial,
    budget: legacyBudgetFrom(ctx),
  });
  const update = await node(state, {
    configurable: { thread_id: `${ctx.run.runId}` },
  });
  syncLegacyBudget(ctx, update.budget ?? null);
  const next = applyLegacyUpdate(state, update);
  const abort = legacyAbort(next);
  if (abort) {
    throw toolError({
      code: abort.code,
      message: abort.message,
      path: "legacyNode",
      expected: "节点正常完成",
      actual: `${abort.code}: ${abort.message}`,
      retryable: abort.code.startsWith("MAX_"),
      suggestion: "按错误码修正前置或重规划",
      nextActions: ["project.get_state", "按 failure playbook 重试"],
    });
  }
  return { state: next, update };
}

export function framesOfSpec(spec: VideoSpec): number {
  return spec.chapters.reduce(
    (sum, chapter) =>
      sum +
      chapter.shots.reduce((chapterSum, shot) => chapterSum + Math.max(0, shot.durationInFrames), 0),
    0,
  );
}

export function shotsOfSpec(spec: VideoSpec): number {
  return spec.chapters.reduce((sum, chapter) => sum + chapter.shots.length, 0);
}

export function ok(
  summary: string,
  extras: Partial<ToolSuccess> = {},
): ToolSuccess {
  return { summary, ...extras };
}

/** 保留泛型推断的 identity helper。 */
export function defineTool<S extends import("zod").z.ZodTypeAny>(
  def: Omit<ToolDefinition<import("zod").z.infer<S>>, "inputSchema"> & {
    inputSchema: S;
  },
): ToolDefinition {
  return def as unknown as ToolDefinition;
}
