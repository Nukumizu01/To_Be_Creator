/**
 * interrupt / resume 契约（design §8.5）。
 *
 * 前端只按 `kind` 渲染三张卡片，不许按节点名写页面。
 * resume 必须带 idempotencyKey（render 回调除外，它由 worker 签名保护）。
 */

import { z } from "zod";
import {
  BriefPatchSchema,
  BriefSchema,
  OutlinePatchSchema,
  OutlineSchema,
  QuestionSchema,
} from "./schemas.js";

/* ------------------------------------------------------------------ *
 * 图停住时发出去
 * ------------------------------------------------------------------ */

/**
 * 讨论中断：首轮需求先对话澄清，不直接弹确认卡。
 *
 * 讨论不限轮次；`ready=true` 表示 Agent 认为需求已清楚，可以询问用户
 * 是否开始下一步。用户确认后才会进入 confirm_brief。
 */
export const DiscussInterruptSchema = z.strictObject({
  kind: z.literal("discuss"),
  message: z.string().min(1).max(2_000),
  questions: z.array(QuestionSchema).max(3),
  ready: z.boolean(),
  round: z.number().int().min(1),
});
export type DiscussInterrupt = z.infer<typeof DiscussInterruptSchema>;

export const ConfirmBriefInterruptSchema = z.strictObject({
  kind: z.literal("confirm_brief"),
  brief: BriefSchema,
  questions: z.array(QuestionSchema),
  /** 需求确认前展示的完整文稿；没有生成成功时省略。 */
  scriptPreview: z.string().min(1).max(8_000).optional(),
});
export type ConfirmBriefInterrupt = z.infer<typeof ConfirmBriefInterruptSchema>;

export const ConfirmOutlineInterruptSchema = z.strictObject({
  kind: z.literal("confirm_outline"),
  outline: OutlineSchema,
  /** 可编辑的章节 id；前端不需要知道节点结构。 */
  editableSections: z.array(z.string().regex(/^sec\d{2}$/)),
});
export type ConfirmOutlineInterrupt = z.infer<typeof ConfirmOutlineInterruptSchema>;

export const AwaitRenderInterruptSchema = z.strictObject({
  kind: z.literal("await_render"),
  jobId: z.string().min(1),
  progress: z.number().min(0).max(1),
});
export type AwaitRenderInterrupt = z.infer<typeof AwaitRenderInterruptSchema>;

export const AgentInterruptSchema = z.discriminatedUnion("kind", [
  DiscussInterruptSchema,
  ConfirmBriefInterruptSchema,
  ConfirmOutlineInterruptSchema,
  AwaitRenderInterruptSchema,
]);
export type AgentInterrupt = z.infer<typeof AgentInterruptSchema>;

/* ------------------------------------------------------------------ *
 * resume
 * ------------------------------------------------------------------ */

export const BriefResumeSchema = z.strictObject({
  kind: z.literal("brief"),
  approved: z.boolean(),
  edits: BriefPatchSchema.optional(),
  /** 聊天框里不适合转成字段的补充意见，带到后续分镜/成片阶段。 */
  notes: z.array(z.string().min(1).max(500)).max(20).optional(),
  idempotencyKey: z.string().min(1),
});
export type BriefResume = z.infer<typeof BriefResumeSchema>;

/** 讨论回复：text 是用户原话；start=true 表示同意开始下一步。 */
export const DiscussResumeSchema = z.strictObject({
  kind: z.literal("discuss"),
  text: z.string().min(1).max(2_000),
  start: z.boolean().default(false),
  idempotencyKey: z.string().min(1),
});
export type DiscussResume = z.infer<typeof DiscussResumeSchema>;

export const OutlineResumeSchema = z.strictObject({
  kind: z.literal("outline"),
  approved: z.boolean(),
  edits: OutlinePatchSchema.optional(),
  /** 同 brief.notes：留给后续旁白/分镜的补充要求。 */
  notes: z.array(z.string().min(1).max(500)).max(20).optional(),
  idempotencyKey: z.string().min(1),
});
export type OutlineResume = z.infer<typeof OutlineResumeSchema>;

/** 时间戳一律整数采样点（铁律 1）；这里是测得的投影，不是模型写的。 */
export const TimelineEntrySchema = z
  .strictObject({
    shotId: z.string().regex(/^sh\d{2,3}$/),
    startSample: z.number().int().min(0),
    endSample: z.number().int().min(0),
  })
  .superRefine((value, ctx) => {
    if (value.endSample < value.startSample) {
      ctx.addIssue({
        code: "custom",
        message: "timeline.endSample 不能小于 startSample",
        path: ["endSample"],
      });
    }
  });
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

export const RenderResumeSchema = z
  .strictObject({
    kind: z.literal("render"),
    status: z.enum(["done", "failed"]),
    mp4: z.string().min(1).optional(),
    timeline: z.array(TimelineEntrySchema).optional(),
    error: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.status === "done" && (!value.mp4 || !value.timeline || value.timeline.length === 0)) {
      ctx.addIssue({
        code: "custom",
        message: "status=done 时必须带 mp4 与非空 timeline",
        path: ["status"],
      });
    }
    if (value.status === "failed" && !value.error) {
      ctx.addIssue({ code: "custom", message: "status=failed 时必须带 error", path: ["status"] });
    }
  });
export type RenderResume = z.infer<typeof RenderResumeSchema>;

export const ResumeSchema = z.discriminatedUnion("kind", [
  DiscussResumeSchema,
  BriefResumeSchema,
  OutlineResumeSchema,
  RenderResumeSchema,
]);
export type Resume = z.infer<typeof ResumeSchema>;

/* ------------------------------------------------------------------ *
 * 校验 helper
 * ------------------------------------------------------------------ */

export class ContractValidationError extends Error {
  readonly issues: z.core.$ZodIssue[];

  constructor(message: string, issues: z.core.$ZodIssue[]) {
    super(message);
    this.name = "ContractValidationError";
    this.issues = issues;
  }
}

export function parseBriefResume(value: unknown): BriefResume {
  return parseResumeOfKind(BriefResumeSchema, "brief", value);
}

export function parseDiscussResume(value: unknown): DiscussResume {
  return parseResumeOfKind(DiscussResumeSchema, "discuss", value);
}

export function parseOutlineResume(value: unknown): OutlineResume {
  return parseResumeOfKind(OutlineResumeSchema, "outline", value);
}

export function parseRenderResume(value: unknown): RenderResume {
  return parseResumeOfKind(RenderResumeSchema, "render", value);
}

function parseResumeOfKind<T>(
  schema: z.ZodType<T>,
  kind: "discuss" | "brief" | "outline" | "render",
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ContractValidationError(
      `resume 不合法（期望 kind=${kind}）：${result.error.issues.map((i) => i.message).join("；")}`,
      result.error.issues,
    );
  }
  return result.data;
}

export function parseAgentInterrupt(value: unknown): AgentInterrupt {
  const result = AgentInterruptSchema.safeParse(value);
  if (!result.success) {
    throw new ContractValidationError(
      `interrupt 载荷不合法：${result.error.issues.map((i) => i.message).join("；")}`,
      result.error.issues,
    );
  }
  return result.data;
}
