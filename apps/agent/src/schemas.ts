/**
 * 前半段（对话 → 稿子）的结构化契约。
 *
 * 全部用 Zod 在边界校验；LLM 只决定内容，id / 时长分配 / 字数统计由代码派生。
 */

import {
  ChartSchema,
  CodeSchema,
  CueSchema,
  RecipeSchema,
  ShotImageSchema,
} from "@video/spec";
import { z } from "zod";
import { AGENT_LIMITS } from "./budgets.js";

/* ------------------------------------------------------------------ *
 * Brief
 * ------------------------------------------------------------------ */

export const BriefFieldSchema = z.enum(["topic", "duration", "tone", "audience"]);
export type BriefField = z.infer<typeof BriefFieldSchema>;

export const QuestionSchema = z
  .strictObject({
    field: BriefFieldSchema,
    question: z.string().min(1),
    /** 两个具体建议；隐含第三个选项“你定”。 */
    options: z.array(z.string().min(1)).length(2),
  })
  .superRefine((q, ctx) => {
    if (q.options[0] === q.options[1]) {
      ctx.addIssue({ code: "custom", message: "options 的两个建议必须不同", path: ["options"] });
    }
  });
export type Question = z.infer<typeof QuestionSchema>;

export const BriefSchema = z.strictObject({
  topic: z.string().min(1),
  durationSec: z
    .number()
    .int()
    .min(AGENT_LIMITS.minDurationSec)
    .max(AGENT_LIMITS.maxDurationSec),
  tone: z.string().min(1),
  audience: z.string().min(1),
});
export type Brief = z.infer<typeof BriefSchema>;

export const BriefPatchSchema = z.strictObject({
  topic: z.string().min(1).optional(),
  durationSec: z
    .number()
    .int()
    .min(AGENT_LIMITS.minDurationSec)
    .max(AGENT_LIMITS.maxDurationSec)
    .optional(),
  tone: z.string().min(1).optional(),
  audience: z.string().min(1).optional(),
});
export type BriefPatch = z.infer<typeof BriefPatchSchema>;

/** 需求确认前的完整文稿预览；只是给人看的文本，不直接进 Spec。 */
export const ScriptPreviewSchema = z.strictObject({
  title: z.string().min(1).max(80),
  text: z.string().min(20).max(6_000),
});
export type ScriptPreview = z.infer<typeof ScriptPreviewSchema>;

/**
 * intake 的结构化输出。
 *
 * `missing` 必须与空字段严格一致；`questions` 只能问 missing 里的字段。
 * 这两条一致性检查放在 schema 里，模型写错会触发重试，而不是被静默修正。
 */
export const IntakeOutputSchema = z
  .strictObject({
    topic: z.string(),
    durationSec: z
      .number()
      .int()
      .min(AGENT_LIMITS.minDurationSec)
      .max(AGENT_LIMITS.maxDurationSec)
      .nullable(),
    tone: z.string().min(1).nullable(),
    audience: z.string().min(1).nullable(),
    missing: z.array(BriefFieldSchema).max(4),
    questions: z.array(QuestionSchema).max(AGENT_LIMITS.maxIntakeQuestions),
    /** 模型对用户这句话的自然语言回应；不承诺开始生成。 */
    reply: z.string().min(1).max(300).optional(),
  })
  .superRefine((value, ctx) => {
    const derived: BriefField[] = [];
    if (value.topic.trim().length === 0) derived.push("topic");
    if (value.durationSec === null) derived.push("duration");
    if (value.tone === null) derived.push("tone");
    if (value.audience === null) derived.push("audience");

    const missing = new Set(value.missing);
    if (missing.size !== value.missing.length) {
      ctx.addIssue({ code: "custom", message: "missing 不许重复", path: ["missing"] });
    }
    for (const field of derived) {
      if (!missing.has(field)) {
        ctx.addIssue({
          code: "custom",
          message: `字段 ${field} 为空，必须出现在 missing 里`,
          path: ["missing"],
        });
      }
    }
    for (const field of value.missing) {
      if (!derived.includes(field)) {
        ctx.addIssue({
          code: "custom",
          message: `字段 ${field} 已有值，不应出现在 missing 里`,
          path: ["missing"],
        });
      }
    }

    const asked = new Set<BriefField>();
    for (const q of value.questions) {
      if (!missing.has(q.field)) {
        ctx.addIssue({
          code: "custom",
          message: `问题字段 ${q.field} 不在 missing 里`,
          path: ["questions"],
        });
      }
      if (asked.has(q.field)) {
        ctx.addIssue({ code: "custom", message: `重复追问字段 ${q.field}`, path: ["questions"] });
      }
      asked.add(q.field);
    }
  });
export type IntakeOutput = z.infer<typeof IntakeOutputSchema>;

/* ------------------------------------------------------------------ *
 * Outline
 * ------------------------------------------------------------------ */

export const OutlineSectionDraftSchema = z.strictObject({
  title: z.string().min(1),
  points: z.array(z.string().min(1)).min(1).max(5),
  /** 模型给的相对时长；装配器会按比例缩放到 brief.durationSec。 */
  durationSec: z.number().int().min(1).max(AGENT_LIMITS.maxDurationSec),
});
export type OutlineSectionDraft = z.infer<typeof OutlineSectionDraftSchema>;

export const OutlineDraftSchema = z.strictObject({
  title: z.string().min(1),
  sections: z
    .array(OutlineSectionDraftSchema)
    .min(AGENT_LIMITS.minOutlineSections)
    .max(AGENT_LIMITS.maxOutlineSections),
});
export type OutlineDraft = z.infer<typeof OutlineDraftSchema>;

export const OutlineSectionSchema = z.strictObject({
  /** 代码派生，模型不许写。 */
  id: z.string().regex(/^sec\d{2}$/, "section.id 必须是 sec01 形式"),
  title: z.string().min(1),
  points: z.array(z.string().min(1)).min(1).max(5),
  /** 代码缩放后的整数秒；Σ == brief.durationSec。 */
  durationSec: z.number().int().min(1).max(AGENT_LIMITS.maxDurationSec),
});
export type OutlineSection = z.infer<typeof OutlineSectionSchema>;

export const OutlineSchema = z.strictObject({
  title: z.string().min(1),
  sections: z
    .array(OutlineSectionSchema)
    .min(AGENT_LIMITS.minOutlineSections)
    .max(AGENT_LIMITS.maxOutlineSections),
});
export type Outline = z.infer<typeof OutlineSchema>;

export const OutlinePatchSchema = z.strictObject({
  /** 给 outline 节点的自然语言修改指令。 */
  instruction: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  sections: z
    .array(
      z.strictObject({
        id: z.string().regex(/^sec\d{2}$/),
        title: z.string().min(1).optional(),
        points: z.array(z.string().min(1)).min(1).max(5).optional(),
      }),
    )
    .max(AGENT_LIMITS.maxOutlineSections)
    .optional(),
});
export type OutlinePatch = z.infer<typeof OutlinePatchSchema>;

/* ------------------------------------------------------------------ *
 * Script
 * ------------------------------------------------------------------ */

export const ScriptSectionDraftSchema = z.strictObject({
  sectionId: z.string().regex(/^sec\d{2}$/),
  // 单节旁白的防御性上限；正常 600s 稿件也远低于此。
  narration: z.string().min(1).max(6000),
});
export type ScriptSectionDraft = z.infer<typeof ScriptSectionDraftSchema>;

export const ScriptDraftSchema = z.strictObject({
  sections: z
    .array(ScriptSectionDraftSchema)
    .min(AGENT_LIMITS.minOutlineSections)
    .max(AGENT_LIMITS.maxOutlineSections),
});
export type ScriptDraft = z.infer<typeof ScriptDraftSchema>;

export const ScriptSectionSchema = z.strictObject({
  sectionId: z.string().regex(/^sec\d{2}$/),
  title: z.string().min(1),
  text: z.string().min(1),
  hanChars: z.number().int().min(0),
});
export type ScriptSection = z.infer<typeof ScriptSectionSchema>;

export const ScriptSchema = z.strictObject({
  title: z.string().min(1),
  text: z.string().min(1),
  targetDurationSec: z.number().int().min(AGENT_LIMITS.minDurationSec).max(AGENT_LIMITS.maxDurationSec),
  totalHanChars: z.number().int().min(0),
  charsPerSecond: z.number().min(0),
  sections: z.array(ScriptSectionSchema).min(1).max(AGENT_LIMITS.maxOutlineSections),
});
export type Script = z.infer<typeof ScriptSchema>;

/* ------------------------------------------------------------------ *
 * 分镜（LLM 只写锚点/recipe/视觉/cues，绝不写帧或毫秒）
 * ------------------------------------------------------------------ */

export const ShotDraftSchema = z.strictObject({
  /** 章内绝对词下标，含。 */
  fromWord: z.number().int().min(0),
  /** 章内绝对词下标，含尾。 */
  toWord: z.number().int().min(0),
  recipe: RecipeSchema,
  title: z.string().min(1).optional(),
  kicker: z.string().min(1).optional(),
  bullets: z.array(z.string().min(1)).max(6).optional(),
  /** atWord 是章内绝对词下标，必须落在本镜 [fromWord, toWord]。 */
  cues: z.array(CueSchema).max(24).optional(),
  image: ShotImageSchema.optional(),
  chart: ChartSchema.optional(),
  code: CodeSchema.optional(),
});
export type ShotDraft = z.infer<typeof ShotDraftSchema>;

export const ShotDraftListSchema = z.strictObject({
  shots: z.array(ShotDraftSchema).min(1).max(120),
});
export type ShotDraftList = z.infer<typeof ShotDraftListSchema>;
