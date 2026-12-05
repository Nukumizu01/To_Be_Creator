/**
 * M1 预留：`task.run` 子 Agent 接口。
 *
 * Phase 1 不注册成可调用工具（M1 不做子 Agent）；只冻结输入/输出形状，
 * Phase 3 再把 writer / storyboard / critic / fixer 接进来。
 */

import { z } from "zod";

export const TaskRunRoleSchema = z.enum(["writer", "storyboard", "critic", "fixer"]);
export type TaskRunRole = z.infer<typeof TaskRunRoleSchema>;

export const TaskRunInputSchema = z.strictObject({
  role: TaskRunRoleSchema,
  goal: z.string().min(1),
  artifactSlices: z
    .array(
      z.strictObject({
        kind: z.string().min(1),
        revision: z.number().int().min(1),
        slice: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(8),
  maxLlmCalls: z.number().int().min(1).max(40).default(8),
});
export type TaskRunInput = z.infer<typeof TaskRunInputSchema>;

export interface TaskRunResult {
  role: TaskRunRole;
  ok: boolean;
  summary: string;
  artifacts: Array<{ kind: string; revision: number; hash: string }>;
  issues: Array<{ code: string; severity: "info" | "warn" | "error"; message: string }>;
}

/** 预留接口：Phase 1 不实现。 */
export interface TaskRunPort {
  run(input: TaskRunInput): Promise<TaskRunResult>;
}

export const TASK_RUN_TOOL_NAME = "task.run";
