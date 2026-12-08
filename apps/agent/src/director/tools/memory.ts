import { z } from "zod";
import { MEMORY_KINDS, MemoryError } from "../../memory/store.js";
import { toolError } from "../errors.js";
import type { ToolDefinition } from "../types.js";
import { defineTool, ok, videoProductionSkillPrecondition } from "./helpers.js";

/**
 * Phase 3-1：项目记忆读写工具。
 * - memory.read：读单条（项目优先，回落 global）或按 kind/tags/query 列表；
 * - memory.write：写项目记忆，带 revision 冲突守卫。
 */
export function createMemoryTools(): ToolDefinition[] {
  return [
    defineTool({
      name: "memory.read",
      category: "read",
      description: "读项目 + global 记忆：按 key 取最新，或按 kind/tags/query 列表。",
      inputSchema: z.strictObject({
        key: z.string().min(1).max(80).optional(),
        kind: z.enum(MEMORY_KINDS).optional(),
        tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        query: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(50).default(12),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 0 },
      idempotency: { strategy: "content-hash", key: (input) => `memory.read|${JSON.stringify(input)}` },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        if (!ctx.memory) {
          throw toolError({
            code: "TOOL_DISABLED",
            message: "Director 未配置 MemoryStore",
            path: "ctx.memory",
            expected: "MemoryStore",
            actual: "undefined",
            suggestion: "在 DirectorRuntime 中传入 memory",
            nextActions: [],
          });
        }
        if (input.key) {
          const entry =
            ctx.memory.get(input.key, { projectId: ctx.run.projectId }) ?? ctx.memory.get(input.key);
          return ok(entry ? `Memory ${entry.key} r${entry.revision}` : `Memory ${input.key} 不存在`, {
            data: { entry: entry ?? null },
          });
        }
        const entries = ctx.memory.listForProject(ctx.run.projectId, {
          ...(input.kind ? { kind: input.kind } : {}),
          ...(input.tags ? { tags: input.tags } : {}),
          ...(input.query ? { query: input.query } : {}),
          limit: input.limit,
        });
        return ok(`Memory ${entries.length} 条`, { data: { entries } });
      },
    }),

    defineTool({
      name: "memory.write",
      category: "interact",
      description: "写项目记忆（偏好/决策/教训/事实/风格）；expectRevision 冲突显式失败。",
      inputSchema: z.strictObject({
        key: z.string().min(1).max(80),
        kind: z.enum(MEMORY_KINDS),
        value: z.unknown(),
        tags: z.array(z.string().min(1).max(40)).max(12).optional(),
        expectRevision: z.number().int().min(1).nullable().optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [videoProductionSkillPrecondition()],
      sideEffects: { writes: ["memory"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 5_000 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        if (!ctx.memory) {
          throw toolError({
            code: "TOOL_DISABLED",
            message: "Director 未配置 MemoryStore",
            path: "ctx.memory",
            expected: "MemoryStore",
            actual: "undefined",
            suggestion: "在 DirectorRuntime 中传入 memory",
            nextActions: [],
          });
        }
        try {
          const entry = ctx.memory.put({
            key: input.key,
            kind: input.kind,
            value: input.value,
            ...(input.tags ? { tags: input.tags } : {}),
            ...(input.expectRevision !== undefined ? { expectRevision: input.expectRevision } : {}),
            projectId: ctx.run.projectId,
            threadId: ctx.run.runId,
            source: "agent",
          });
          return ok(`Memory ${entry.key} r${entry.revision}`, {
            data: { entry },
          });
        } catch (error) {
          if (error instanceof MemoryError) {
            throw toolError({
              code: error.code,
              message: error.message,
              path: `memory.${input.key}`,
              expected: "revision 匹配",
              actual: String(input.expectRevision ?? "latest"),
              suggestion: "先 memory.read 取最新 revision，再重写",
              nextActions: ["memory.read", "memory.write"],
            });
          }
          throw error;
        }
      },
    }),
  ];
}
