/**
 * Phase 1 write 工具：brief.write / outline.write / script.write。
 *
 * brief 是纯写；outline / script 复用旧 LangGraph 节点（LLM 只写内容，
 * id / 时长分配 / 字数统计仍由 lib 派生）。
 */

import { z } from "zod";
import { BriefSchema } from "../../schemas.js";
import { createOutlineNode } from "../../nodes/outline.js";
import { createScriptNode } from "../../nodes/script.js";
import { toolError } from "../errors.js";
import type { ToolDefinition } from "../types.js";
import {
  asRecord,
  defineTool,
  latestOrFail,
  ok,
  runLegacyNode,
  videoProductionSkillPrecondition,
} from "./helpers.js";

const ExpectedRevision = z.number().int().min(1).nullable();

export function createWriteTools(): ToolDefinition[] {
  return [
    defineTool({
      name: "brief.write",
      category: "write",
      description: "写入 brief 新 revision；必须带 expectedRevision（首写为 null）。",
      inputSchema: z.strictObject({
        topic: z.string().min(1),
        durationSec: z.number().int().min(15).max(600),
        tone: z.string().min(1),
        audience: z.string().min(1),
        expectedRevision: ExpectedRevision,
      }),
      outputSchema: z.unknown(),
      preconditions: [videoProductionSkillPrecondition()],
      sideEffects: { writes: ["brief"] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 10_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input) =>
          `${input.topic}|${input.durationSec}|${input.tone}|${input.audience}|${String(input.expectedRevision)}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 10_000, hardMs: 10_000 },
      execute: async (input, ctx) => {
        const brief = BriefSchema.parse({
          topic: input.topic,
          durationSec: input.durationSec,
          tone: input.tone,
          audience: input.audience,
        });
        const ref = await ctx.store.write("brief", brief, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        return ok(`Brief r${ref.revision}：${brief.topic} ${brief.durationSec}s`, {
          artifacts: [ref],
          data: { brief, revision: ref.revision },
          nextActions: [{ tool: "outline.write", reason: "根据 brief 生成大纲" }],
        });
      },
    }),

    defineTool({
      name: "outline.write",
      category: "write",
      description: "基于最新 brief 生成 outline 新 revision（旧 outline 节点逻辑）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
        instruction: z.string().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        {
          id: "artifact:brief",
          description: "outline 需要最新 brief",
          check: async (_input, ctx) => {
            const found = await ctx.store.latest("brief");
            if (!found) {
              throw toolError({
                code: "PRECONDITION_FAILED",
                message: "outline.write 需要先有 brief",
                path: "artifacts.brief",
                expected: "brief 已存在",
                actual: "未找到",
                suggestion: "先调用 brief.write",
                nextActions: ["brief.write"],
              });
            }
          },
        },
      ],
      sideEffects: { writes: ["outline"] },
      cost: { llmCalls: 3, llmTokens: 6_000, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 20_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input, ctx) =>
          `outline|${String(input.expectedRevision)}|${input.instruction ?? ""}|${ctx.run.loopIndex}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 20_000, hardMs: 60_000 },
      execute: async (input, ctx) => {
        const briefFound = await latestOrFail(ctx, "brief");
        const brief = BriefSchema.parse(briefFound.content);
        const previous = await ctx.store.latest("outline");
        const previousOutline = (previous?.content ?? null) as never;
        const revisions = await ctx.store.revisions("outline");
        const started = ctx.now();
        const beforeLlm = ctx.run.budget.llmCalls;

        const node = createOutlineNode(ctx.deps);
        const { state } = await runLegacyNode(ctx, node as never, {
          brief,
          outline: previousOutline,
          outlineEdits: input.instruction ? { instruction: input.instruction } : null,
          outlineRevision: revisions.length,
        });

        if (!state.outline) {
          throw toolError({
            code: "TOOL_INTERNAL_ERROR",
            message: "outline 节点没有产出 outline",
            path: "artifacts.outline",
            expected: "outline 对象",
            actual: "null",
            suggestion: "检查 outline 节点",
            nextActions: ["task.run(writer)", "切换旧图 fallback"],
          });
        }

        const ref = await ctx.store.write("outline", state.outline, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        const llmCalls = Math.max(1, ctx.run.budget.llmCalls - beforeLlm);
        return ok(`Outline r${ref.revision}：${state.outline.sections.length} 节`, {
          artifacts: [ref],
          data: { outline: state.outline, revision: ref.revision },
          metrics: { llmCalls, wallMs: ctx.now() - started },
          nextActions: [{ tool: "script.write", reason: "按大纲写稿" }],
        });
      },
    }),

    defineTool({
      name: "script.write",
      category: "write",
      description: "基于最新 brief + outline 生成 script 新 revision（旧 script 节点逻辑）。",
      inputSchema: z.strictObject({
        expectedRevision: ExpectedRevision,
      }),
      outputSchema: z.unknown(),
      preconditions: [
        videoProductionSkillPrecondition(),
        {
          id: "artifact:brief+outline",
          description: "script 需要最新 brief 与 outline",
          check: async (_input, ctx) => {
            const [brief, outline] = await Promise.all([
              ctx.store.latest("brief"),
              ctx.store.latest("outline"),
            ]);
            if (!brief || !outline) {
              throw toolError({
                code: "PRECONDITION_FAILED",
                message: "script.write 需要 brief 与 outline",
                path: "artifacts",
                expected: "brief + outline 已存在",
                actual: `${brief ? "brief" : "缺 brief"} / ${outline ? "outline" : "缺 outline"}`,
                suggestion: "先补齐前置 artifact",
                nextActions: ["brief.write", "outline.write"],
              });
            }
          },
        },
      ],
      sideEffects: { writes: ["script"] },
      cost: { llmCalls: 3, llmTokens: 10_000, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 30_000 },
      idempotency: {
        strategy: "content-hash",
        key: (input, ctx) => `script|${String(input.expectedRevision)}|${ctx.run.loopIndex}`,
      },
      permissions: { roles: ["director"] },
      timeout: { softMs: 30_000, hardMs: 90_000 },
      execute: async (input, ctx) => {
        const [briefFound, outlineFound] = await Promise.all([
          latestOrFail(ctx, "brief"),
          latestOrFail(ctx, "outline"),
        ]);
        const brief = BriefSchema.parse(briefFound.content);
        const outline = asRecord(outlineFound.content) as never;
        const started = ctx.now();
        const beforeLlm = ctx.run.budget.llmCalls;

        const node = createScriptNode(ctx.deps);
        const { state } = await runLegacyNode(ctx, node as never, { brief, outline });

        if (!state.script) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: "稿件未通过五条规则",
            path: "artifacts.script",
            expected: "script 通过字数/数字/标点/句长/emoji 规则",
            actual: (state.scriptIssues ?? []).join("; ") || "script=null",
            suggestion: "按失败反馈重写稿件",
            nextActions: ["script.write", "skill.read video-production 失败 Playbook"],
          });
        }

        const ref = await ctx.store.write("script", state.script, {
          toolCallId: ctx.toolCallId,
          expectedRevision: input.expectedRevision,
        });
        const llmCalls = Math.max(1, ctx.run.budget.llmCalls - beforeLlm);
        return ok(`Script r${ref.revision}：${state.script.totalHanChars} 字`, {
          artifacts: [ref],
          data: { script: state.script, revision: ref.revision },
          metrics: { llmCalls, wallMs: ctx.now() - started },
          nextActions: [{ tool: "tts.synthesize", reason: "稿件已过规则，开始配音" }],
        });
      },
    }),
  ];
}
