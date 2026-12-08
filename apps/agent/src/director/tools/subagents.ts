import { z } from "zod";
import { SUB_AGENTS, SUB_AGENT_IDS, validateSubAgents, type SubAgentSpec } from "../subagents.js";
import type { ToolDefinition } from "../types.js";
import { defineTool, ok } from "./helpers.js";

/**
 * Phase 4：把子 Agent 契约暴露给 Director。
 * 只读；不写 artifact，不触发任何生成。
 */
export function createSubAgentTools(): ToolDefinition[] {
  return [
    defineTool({
      name: "subagent.list",
      category: "read",
      description: "列出 writer / storyboard / critic / fixer 的职责、独占 artifact、允许工具与 Skill 可用性。",
      inputSchema: z.strictObject({
        id: z.enum(SUB_AGENT_IDS).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 0 },
      idempotency: { strategy: "content-hash", key: (input) => `subagent.list|${JSON.stringify(input)}` },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        const selected: SubAgentSpec[] = input.id
          ? [SUB_AGENTS[input.id]]
          : SUB_AGENT_IDS.map((id) => SUB_AGENTS[id]);
        const agents = [];
        for (const spec of selected) {
          agents.push({
            id: spec.id,
            title: spec.title,
            skill: spec.skill,
            owns: spec.owns,
            tools: spec.tools,
            issues: spec.issues,
            skillAvailable: await ctx.skills.has(spec.skill),
          });
        }
        const errors = validateSubAgents(selected);
        return ok(`子 Agent ${agents.length} 个`, {
          data: { agents, errors },
        });
      },
    }),
  ];
}
