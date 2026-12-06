/**
 * Phase 1 read 工具：project.get_state / artifact.get / artifact.list /
 * spec.get / report.get / skill.list / skill.load / skill.read。
 */

import { z } from "zod";
import { summarizeSpec, type VideoSpec } from "@video/spec";
import { toolError } from "../errors.js";
import type { ProjectSnapshot, ToolDefinition } from "../types.js";
import { defineTool, ok } from "./helpers.js";

const EmptyInput = z.strictObject({});

const ArtifactSliceInput = z
  .strictObject({
    path: z.array(z.union([z.string(), z.number().int().min(0)])).max(12).optional(),
    /** 兼容 LLM 常用写法；等价于 offset。 */
    from: z.number().int().min(0).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    head: z.number().int().min(1).max(200).optional(),
    shotId: z.string().min(1).optional(),
  })
  .refine(
    (value) =>
      value.from === undefined ||
      value.offset === undefined ||
      value.from === value.offset,
    {
      message:
        'slice.from 是 slice.offset 的别名；不要同时给不同的值。合法示例：{"kind":"beats","slice":{"offset":0,"limit":20}}',
      path: ["from"],
    },
  );

export interface ReadToolOptions {
  snapshot: () => Promise<ProjectSnapshot>;
}

export function createReadTools(options: ReadToolOptions): ToolDefinition[] {
  return [
    defineTool({
      name: "project.get_state",
      category: "read",
      description: "读取项目紧凑状态：阶段、artifact、Gate、Issue、预算、计划、最近结果、能力索引。",
      inputSchema: EmptyInput,
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 20 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 2_000, hardMs: 2_000 },
      execute: async () => {
        const snapshot = await options.snapshot();
        return ok(
          `阶段 ${snapshot.stage}；${snapshot.artifacts.length} 类 artifact；${snapshot.openGates.length} 个未过 Gate`,
          {
            data: snapshot,
            nextActions: snapshot.issues.length
              ? [{ tool: "report.get", reason: "先读 Issue 详情" }]
              : [{ tool: "plan.update", reason: "根据状态更新计划" }],
          },
        );
      },
    }),

    defineTool({
      name: "artifact.get",
      category: "read",
      description:
        '读取 artifact 摘要或切片；默认只返回 summary。合法示例：{"kind":"beats","slice":{"offset":0,"limit":20}}；slice.from 是 offset 的别名。',
      inputSchema: z.strictObject({
        kind: z.string().min(1),
        revision: z.number().int().min(1).optional(),
        slice: ArtifactSliceInput.optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 50 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        const found = await ctx.store.get(input.kind, input.revision);
        if (!found) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: `artifact ${input.kind}${input.revision ? ` r${input.revision}` : ""} 不存在`,
            path: `artifacts.${input.kind}`,
            expected: "artifact 已存在",
            actual: "未找到",
            suggestion: "artifact.list 查看可用 artifact",
            nextActions: ["artifact.list"],
          });
        }
        if (!input.slice) {
          return ok(found.ref.summary, {
            data: {
              kind: found.ref.kind,
              revision: found.ref.revision,
              hash: found.ref.hash,
              summary: found.ref.summary,
              path: found.ref.path,
            },
          });
        }
        const { from, ...slice } = input.slice;
        const sliced = await ctx.store.slice(input.kind, found.ref.revision, {
          ...slice,
          ...(slice.offset === undefined && from !== undefined ? { offset: from } : {}),
        });
        return ok(found.ref.summary, {
          data: sliced,
          warnings: sliced.truncated ? ["切片超过 8k 字符，已截断"] : undefined,
        });
      },
    }),

    defineTool({
      name: "artifact.list",
      category: "read",
      description: "列出项目全部 artifact 的最新 revision 与摘要。",
      inputSchema: EmptyInput,
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 20 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 2_000, hardMs: 2_000 },
      execute: async (_input, ctx) => {
        const artifacts = await ctx.store.list();
        return ok(`${artifacts.length} 类 artifact`, { data: { artifacts } });
      },
    }),

    defineTool({
      name: "spec.get",
      category: "read",
      description: "读取 timed Spec 摘要，可按 chapterId / shotId 取切片。",
      inputSchema: z.strictObject({
        revision: z.number().int().min(1).optional(),
        chapterId: z.string().min(1).optional(),
        shotId: z.string().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 50 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        const found = await ctx.store.get("spec", input.revision);
        if (!found) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: "timed Spec 不存在",
            path: "artifacts.spec",
            expected: "spec.validate 已通过",
            actual: "未找到",
            suggestion: "先运行 spec.validate",
            nextActions: ["spec.validate"],
          });
        }
        const spec = found.content as VideoSpec;
        let summary: unknown = found.ref.summary;
        try {
          summary = summarizeSpec(spec);
        } catch {
          summary = found.ref.summary;
        }
        let detail: unknown = undefined;
        if (input.shotId) {
          detail = await ctx.store.slice("spec", found.ref.revision, { shotId: input.shotId });
        } else if (input.chapterId) {
          const chapter = spec.chapters.find((item) => item.id === input.chapterId);
          detail = chapter
            ? {
                id: chapter.id,
                title: chapter.title,
                shots: chapter.shots.length,
                words: chapter.measurement.words.length,
                durationSamples: chapter.measurement.asset.durationSamples,
              }
            : undefined;
        }
        return ok(found.ref.summary, {
          data: {
            specId: spec.id,
            revision: found.ref.revision,
            hash: found.ref.hash,
            summary,
            ...(detail !== undefined ? { slice: detail } : {}),
          },
        });
      },
    }),

    defineTool({
      name: "report.get",
      category: "read",
      description: "读取 render / verify report 的指标与 Issue 摘要。",
      inputSchema: z.strictObject({
        kind: z.enum(["render", "stills", "video", "verify"]),
        revision: z.number().int().min(1).optional(),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 50 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        const kind =
          input.kind === "render"
            ? "render"
            : input.kind === "stills" || input.kind === "verify"
              ? "verifyStills"
              : "verifyVideo";
        const found = await ctx.store.get(kind, input.revision);
        if (!found) {
          throw toolError({
            code: "PRECONDITION_FAILED",
            message: `report ${kind} 不存在`,
            path: `artifacts.${kind}`,
            expected: "对应工具已产出 report",
            actual: "未找到",
            suggestion: "先运行对应 render / verify 工具",
            nextActions: [kind === "render" ? "render.video" : "verify.stills"],
          });
        }
        const record = found.content as Record<string, unknown>;
        const issues = Array.isArray(record["errors"])
          ? record["errors"]
          : Array.isArray(record["issues"])
            ? record["issues"]
            : [];
        return ok(found.ref.summary, {
          data: {
            kind,
            revision: found.ref.revision,
            pass: record["pass"] ?? undefined,
            metrics: record["metrics"] ?? undefined,
            issues,
            evidence: record["evidence"] ?? undefined,
          },
        });
      },
    }),

    defineTool({
      name: "skill.list",
      category: "read",
      description: "列出可用 Skill 索引（name / description / triggers）。",
      inputSchema: EmptyInput,
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 20 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 2_000, hardMs: 2_000 },
      execute: async (_input, ctx) => {
        const skills = await ctx.skills.list();
        return ok(`${skills.length} 个 Skill`, {
          data: {
            skills: skills.map((skill) => ({
              name: skill.name,
              version: skill.version,
              description: skill.description,
              triggers: skill.triggers,
            })),
          },
        });
      },
    }),

    defineTool({
      name: "skill.load",
      category: "read",
      description: "加载整份 Skill Markdown（≤3k tokens）；同一时间最多 2 份。",
      inputSchema: z.strictObject({ name: z.string().min(1) }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 50 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 5_000, hardMs: 5_000 },
      execute: async (input, ctx) => {
        const skill = await ctx.skills.load(input.name);
        const warnings: string[] = [...skill.warnings];
        if (ctx.run.activeSkills.size >= 2 && !ctx.run.activeSkills.has(input.name)) {
          const [oldest] = ctx.run.activeSkills.keys();
          if (oldest) {
            ctx.run.activeSkills.delete(oldest);
            warnings.push(`activeSkills 已达上限 2，驱逐 ${oldest}`);
          }
        }
        ctx.run.activeSkills.set(input.name, skill.meta.version);
        ctx.run.skillVersions[input.name] = skill.meta.version;
        ctx.run.skillLoads += 1;
        return ok(`已加载 Skill ${input.name}@${skill.meta.version}`, {
          data: {
            name: skill.meta.name,
            version: skill.meta.version,
            tokensEstimate: skill.tokensEstimate,
            content: skill.content,
            activeSkills: [...ctx.run.activeSkills.keys()],
          },
          metrics: { llmTokens: 0 },
          warnings,
          nextActions: [{ tool: "plan.update", reason: "按 Skill 阶段更新计划" }],
        });
      },
    }),

    defineTool({
      name: "skill.read",
      category: "read",
      description: "读取 Skill 的指定 section；细节优先用它，不重复整份 skill.load。",
      inputSchema: z.strictObject({
        name: z.string().min(1),
        section: z.string().min(1),
      }),
      outputSchema: z.unknown(),
      preconditions: [],
      sideEffects: { writes: [] },
      cost: { llmCalls: 0, llmTokens: 0, gpuSeconds: 0, ttsSeconds: 0, frames: 0, wallMs: 30 },
      idempotency: { strategy: "none" },
      permissions: { roles: ["director"] },
      timeout: { softMs: 2_000, hardMs: 2_000 },
      execute: async (input, ctx) => {
        const section = await ctx.skills.read(input.name, input.section);
        return ok(`Skill ${input.name} → ${section.section}`, {
          data: {
            name: input.name,
            version: section.meta.version,
            section: section.section,
            tokensEstimate: section.tokensEstimate,
            content: section.content,
          },
        });
      },
    }),
  ];
}
