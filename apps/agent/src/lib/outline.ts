/**
 * 大纲装配：模型只给内容，id 与时长由代码派生。
 *
 * 时长缩放用最大余数法，保证 Σ 秒数精确等于 brief.durationSec（design §3.2）。
 */

import {
  OutlineSchema,
  type Outline,
  type OutlineDraft,
  type OutlinePatch,
  type OutlineSection,
} from "../schemas.js";

/**
 * 把相对权重分配成整数秒，总和精确等于 targetSec。
 * 每节至少 1 秒；余数按小数部分从大到小分配。
 */
export function allocateDurations(weights: number[], targetSec: number): number[] {
  const n = weights.length;
  if (n === 0) throw new Error("allocateDurations 需要至少一个 section");
  if (!Number.isInteger(targetSec)) throw new Error(`targetSec 必须是整数，收到 ${targetSec}`);
  if (targetSec < n) throw new Error(`目标时长 ${targetSec}s 不足以给 ${n} 节各 1 秒`);

  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 1));
  const totalWeight = safeWeights.reduce((sum, w) => sum + w, 0);
  const remaining = targetSec - n; // 先给每节 1 秒

  const raw = safeWeights.map((w) => (w / totalWeight) * remaining);
  const floors = raw.map((value) => Math.floor(value));
  let leftover = remaining - floors.reduce((sum, value) => sum + value, 0);

  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (const item of order) {
    if (leftover <= 0) break;
    floors[item.index] = (floors[item.index] ?? 0) + 1;
    leftover -= 1;
  }

  return floors.map((value) => value + 1);
}

export function assembleOutline(
  draft: OutlineDraft,
  targetDurationSec: number,
  edits?: OutlinePatch,
): Outline {
  const sections: OutlineSection[] = draft.sections.map((section, index) => ({
    id: `sec${String(index + 1).padStart(2, "0")}`,
    title: section.title.trim(),
    points: section.points.map((point) => point.trim()),
    durationSec: section.durationSec,
  }));

  const durations = allocateDurations(
    sections.map((section) => section.durationSec),
    targetDurationSec,
  );

  const scaled: Outline = {
    title: draft.title.trim(),
    sections: sections.map((section, index) => ({
      ...section,
      durationSec: durations[index]!,
    })),
  };

  return applyOutlinePatch(scaled, edits);
}

export function applyOutlinePatch(outline: Outline, edits: OutlinePatch | undefined): Outline {
  if (!edits) return OutlineSchema.parse(outline);

  const patchedSections = outline.sections.map((section) => {
    const edit = edits.sections?.find((candidate) => candidate.id === section.id);
    if (!edit) return section;
    return {
      ...section,
      title: edit.title?.trim() ?? section.title,
      points: edit.points ? edit.points.map((point) => point.trim()) : section.points,
    };
  });

  // 重生成后章节 id 可能变化：只应用仍然存在的章节，其余交给 instruction。
  return OutlineSchema.parse({
    title: edits.title?.trim() ?? outline.title,
    sections: patchedSections,
  });
}

export function hasMeaningfulOutlinePatch(edits: OutlinePatch | undefined): boolean {
  if (!edits) return false;
  if (edits.instruction && edits.instruction.trim().length > 0) return true;
  if (edits.title && edits.title.trim().length > 0) return true;
  if (edits.sections && edits.sections.length > 0) return true;
  return false;
}

/** 用户只点“拒绝”没写意见时，也必须给 outline 一个重生成指令，不能空转。 */
export function ensureOutlineRegenerationPatch(
  edits: OutlinePatch | undefined,
): OutlinePatch {
  if (hasMeaningfulOutlinePatch(edits)) return edits!;
  return {
    instruction:
      "用户拒绝了上一版大纲。请换一种开场与章节结构重新生成，保留主题、目标时长和核心信息，不要复述上一版。",
  };
}

export function outlineToPrompt(outline: Outline): string {
  return JSON.stringify(
    {
      title: outline.title,
      sections: outline.sections.map((section) => ({
        id: section.id,
        title: section.title,
        points: section.points,
        durationSec: section.durationSec,
      })),
    },
    null,
    2,
  );
}
