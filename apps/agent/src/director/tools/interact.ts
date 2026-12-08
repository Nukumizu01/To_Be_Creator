/**
 * Phase 1 interact 工具：plan.update / ask_user / finish。
 */

import { z } from "zod";
import { toolError } from "../errors.js";
import type { DirectorRunResult, PlanState, Todo, ToolDefinition } from "../types.js";
import { asRecord, defineTool, ok } from "./helpers.js";

const TodoStatus = z.enum(["pending", "in_progress", "done", "blocked", "dropped"]);

const TodoSchema = z.strictObject({
  id: z.string().regex(/^t\d{2}$/u, "todo.id 必须是 t01 形式"),
  title: z.string().min(1).max(40),
  status: TodoStatus,
  dependsOn: z.array(z.string().regex(/^t\d{2}$/u)).max(7).optional(),
  gate: z.string().min(1).optional(),
  artifact: z.string().min(1).optional(),
  acceptance: z.string().min(1),
  attempts: z.number().int().min(0).max(2).default(0),
  maxAttempts: z.number().int().min(1).max(2).default(2),
});

function validatePlanTodos(todos: Todo[]): void {
  if (todos.length < 3 || todos.length > 8) {
    throw toolError({
      code: "INPUT_SCHEMA_INVALID",
      message: `plan 必须是 3–8 步，实际 ${todos.length}`,
      path: "input.todos",
      expected: "3..8",
      actual: String(todos.length),
      suggestion: "合并或拆分 todo",
      nextActions: ["plan.update"],
    });
  }
  const ids = new Set<string>();
  for (const todo of todos) {
    if (ids.has(todo.id)) {
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `todo id 重复：${todo.id}`,
        path: "input.todos",
        expected: "唯一 id",
        actual: todo.id,
        suggestion: "重排 id",
        nextActions: ["plan.update"],
      });
    }
    ids.add(todo.id);
  }
  const inProgress = todos.filter((todo) => todo.status === "in_progress");
  if (inProgress.length > 1) {
    throw toolError({
      code: "INPUT_SCHEMA_INVALID",
      message: `同时只能有 1 个 in_progress，实际 ${inProgress.length}`,
      path: "input.todos",
      expected: "<= 1 in_progress",
      actual: String(inProgress.length),
      suggestion: "把其余 todo 改回 pending",
      nextActions: ["plan.update"],
    });
  }
  for (const todo of todos) {
    for (const dependency of todo.dependsOn ?? []) {
      if (!ids.has(dependency)) {
        throw toolError({
          code: "INPUT_SCHEMA_INVALID",
          message: `todo ${todo.id} 依赖不存在的 ${dependency}`,
          path: "input.todos",
          expected: "dependsOn 指向已存在的 todo",
          actual: dependency,
          suggestion: "修正依赖",
          nextActions: ["plan.update"],
        });
      }
    }
  }
  // 拓扑检查：DFS 找环。
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): void => {
    const current = state.get(id) ?? 0;
    if (current === 1) {
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `plan 有环：${id}`,
        path: "input.todos",
        expected: "无环 DAG",
        actual: `cycle at ${id}`,
        suggestion: "删除回边",
        nextActions: ["plan.update"],
      });
    }
    if (current === 2) return;
    state.set(id, 1);
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency);
    state.set(id, 2);
  };
  for (const todo of todos) visit(todo.id);
}

export function createInteractTools(): ToolDefinition[] {
  return [
    defineTool({
      name: "plan.update",
      category: "interact",
      description: "写入 3–8 步计划（新 revision）；同时只能一个 in_progress，不得成环。",
      inputSchema: z.strictObject({
        expectedRevision: z.number().int().min(1).nullable(),
        todos: z.array(TodoSchema).min(3).max(8),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        {
          id: "observe:before-plan",
          description: "plan.update 前必须有一次 Observe",
          check: (_input, ctx) => {
            if (!ctx.run.lastObservation) {
              throw toolError({
                code: "PRECONDITION_FAILED",
                message: "plan.update 前必须先 Observe",
                path: "run.lastObservation",
                expected: "已有 project.get_state 观察",
                actual: "null",
                suggestion: "先调用 project.get_state",
                nextActions: ["project.get_state"],
              });
            }
          },
        },
      ],
      sideEffects: { writes: ["plan"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 5_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) => `plan|${JSON.stringify(input.todos)}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        const todos = input.todos as Todo[];
        validatePlanTodos(todos);
        const revision = (input.expectedRevision ?? 0) + 1;
        const plan: PlanState = {
          revision,
          todos,
          updatedAt: new Date(ctx.now()).toISOString(),
          toolCallId: ctx.toolCallId,
        };
        const ref = await ctx.store.write("plan", plan, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        ctx.run.plan = { ...plan, revision: ref.revision };
        return ok(`Plan r${ref.revision}：${todos.length} 步`, {
          artifacts: [ref],
          data: { plan: ctx.run.plan },
          nextActions: [{ tool: todos.find((todo) => todo.status === "in_progress")?.artifact ?? "project.get_state", reason: "继续当前 todo" }],
        });
      },
    }),

    defineTool({
      name: "ask_user",
      category: "interact",
      description: "结构化提问：问题 + 2 个具体选项 + 默认；每阶段 ≤3 问。",
      inputSchema: z.strictObject({
        question: z.string().min(1).max(80),
        options: z.array(z.string().min(1)).length(2),
        default: z.number().int().min(0).max(1),
        impact: z.string().min(1),
        stage: z.enum(["brief", "outline", "storyboard", "final"]),
        allowFreeform: z.boolean().default(true),
        answer: z.string().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 0 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        if (input.options[0] === input.options[1]) {
          throw toolError({
            code: "INPUT_SCHEMA_INVALID",
            message: "ask_user 的两个选项必须不同",
            path: "input.options",
            expected: "两个具体选项",
            actual: "重复",
            suggestion: "给出互斥的两个选择",
            nextActions: ["ask_user"],
          });
        }
        const count = ctx.run.askCounts[input.stage] ?? 0;
        if (count >= 3) {
          throw toolError({
            code: "PERMISSION_DENIED",
            message: `阶段 ${input.stage} 已问满 3 次`,
            path: "run.askCounts",
            expected: "<= 3 问/阶段",
            actual: String(count),
            suggestion: "使用默认值继续，或 finish 带失败报告",
            nextActions: ["plan.update", "finish"],
          });
        }
        ctx.run.askCounts[input.stage] = count + 1;
        const answeredBy = input.answer ? "user" : "default";
        const selected = input.answer ?? input.options[input.default]!;
        return ok(`ask_user(${input.stage})：${selected}`, {
          data: {
            question: input.question,
            options: input.options,
            default: input.options[input.default],
            impact: input.impact,
            stage: input.stage,
            allowFreeform: input.allowFreeform,
            selected,
            answeredBy,
            remainingInStage: 2 - count,
          },
          warnings: answeredBy === "default" ? ["用户未回答，使用默认选项"] : [],
          nextActions: [{ tool: "plan.update", reason: "按用户选择更新计划" }],
        });
      },
    }),

    defineTool({
      name: "finish",
      category: "interact",
      description: "终止 run；需要用户确认或 verify.video 自动验收通过。",
      inputSchema: z.strictObject({
        verdict: z.enum(["completed", "completed_with_warnings", "failed"]),
        summary: z.string().min(1).max(2_000),
        warnings: z.array(z.string().max(500)).max(20).optional(),
        confirmedByUser: z.boolean().default(false),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        {
          id: "gate:final",
          description: "finish 需要用户确认或自动验收通过",
          check: async (input, ctx) => {
            const verdict = (input as { verdict?: string }).verdict;
            if (verdict === "failed") return;
            if (ctx.run.confirmedActions.has("finish.final")) return;
            const video = await ctx.store.latest("verifyVideo");
            if (video) {
              const record = asRecord(video.content);
              if (record["pass"] === true) return;
            }
            throw toolError({
              code: "FINAL_GATE_REQUIRED",
              message: "finish 需要用户确认或 verify.video 自动验收通过",
              path: "artifacts.verifyVideo",
              expected: "verify.video pass=true 或 confirmedByUser=true",
              actual: video ? "verify.video 未通过" : "没有 verify.video",
              suggestion: "先完成成片评审，或调用 ask_user 获取终验确认",
              nextActions: ["verify.video", "ask_user"],
            });
          },
        },
      ],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 5_000 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        if (input.confirmedByUser) ctx.run.confirmedActions.add("finish.final");
        const stopReason: DirectorRunResult["stopReason"] =
          input.verdict === "failed"
            ? "unrecoverable"
            : input.verdict === "completed_with_warnings"
              ? "completed_with_warnings"
              : "completed";
        ctx.run.stopReason = stopReason;
        ctx.run.finalSummary = input.summary;
        if (input.warnings) ctx.run.warnings.push(...input.warnings);
        return ok(`Finish：${stopReason}`, {
          data: { finish: true, verdict: input.verdict, stopReason },
          warnings: input.warnings,
          nextActions: [],
        });
      },
    }),
  ];
}

export { validatePlanTodos };
