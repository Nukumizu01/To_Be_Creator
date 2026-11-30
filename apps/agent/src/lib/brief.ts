/**
 * Brief 的确定性装配：默认值、patch 合并、追问过滤。
 *
 * LLM 只提供缺省值；这里决定“用户没回答时用什么”，并保证进 outline 的 Brief 一定完整。
 */

import {
  BriefSchema,
  BriefPatchSchema,
  type Brief,
  type BriefField,
  type BriefPatch,
  type IntakeOutput,
  type Question,
} from "../schemas.js";

export const BRIEF_DEFAULTS: Brief = {
  topic: "一个值得讲清楚的日常话题",
  durationSec: 60,
  tone: "清晰、可信、口语化",
  audience: "对知识科普感兴趣的普通观众",
};

/** intake 输出 → 可展示的完整 Brief（缺失字段用默认值填，同时保留 unresolved 供追问）。 */
export function buildBriefDraft(intake: IntakeOutput): Brief {
  const topic = intake.topic.trim();
  return BriefSchema.parse({
    topic: topic.length > 0 ? topic : BRIEF_DEFAULTS.topic,
    durationSec: intake.durationSec ?? BRIEF_DEFAULTS.durationSec,
    tone: intake.tone?.trim() || BRIEF_DEFAULTS.tone,
    audience: intake.audience?.trim() || BRIEF_DEFAULTS.audience,
  });
}

export function applyBriefPatch(current: Brief, patch: BriefPatch | undefined): Brief {
  if (!patch) return current;
  const parsed = BriefPatchSchema.parse(patch);
  return BriefSchema.parse({
    topic: parsed.topic?.trim() ?? current.topic,
    durationSec: parsed.durationSec ?? current.durationSec,
    tone: parsed.tone?.trim() ?? current.tone,
    audience: parsed.audience?.trim() ?? current.audience,
  });
}

/** 用户是否真的给了这个字段的值（空字符串不算）。 */
export function fieldProvided(patch: BriefPatch | undefined, field: BriefField): boolean {
  if (!patch) return false;
  switch (field) {
    case "topic":
      return typeof patch.topic === "string" && patch.topic.trim().length > 0;
    case "duration":
      return typeof patch.durationSec === "number";
    case "tone":
      return typeof patch.tone === "string" && patch.tone.trim().length > 0;
    case "audience":
      return typeof patch.audience === "string" && patch.audience.trim().length > 0;
  }
}

export function unresolvedAfterPatch(
  unresolved: BriefField[],
  patch: BriefPatch | undefined,
): BriefField[] {
  return unresolved.filter((field) => !fieldProvided(patch, field));
}

export function filterQuestions(questions: Question[], unresolved: BriefField[]): Question[] {
  const allowed = new Set(unresolved);
  return questions.filter((question) => allowed.has(question.field));
}

/** 最终 Brief 必须完整；默认值已经在 buildBriefDraft 里填过。 */
export function finalizeBrief(brief: Brief): Brief {
  return BriefSchema.parse(brief);
}
