/**
 * 稿件装配：模型只给每节旁白；这里做规范化、按大纲排序、字数统计。
 */

import {
  ScriptSchema,
  type Outline,
  type Script,
  type ScriptDraft,
} from "../schemas.js";
import { countHan, normalizeWhitespace } from "./text.js";

export type ScriptAssembly =
  | { ok: true; script: Script }
  | { ok: false; error: string };

/**
 * 只做空白规范化；阿拉伯数字/emoji 不静默替换。
 * 它们由 checkScript 判失败，script 节点带着定性反馈重写。
 */
export function normalizeNarration(text: string): string {
  return normalizeWhitespace(text);
}

export function assembleScript(
  draft: ScriptDraft,
  outline: Outline,
  targetDurationSec: number,
): ScriptAssembly {
  const expectedIds = outline.sections.map((section) => section.id);
  const seen = new Set<string>();
  const byId = new Map<string, string>();

  for (const section of draft.sections) {
    if (!expectedIds.includes(section.sectionId)) {
      return { ok: false, error: `稿件包含大纲里不存在的章节：${section.sectionId}` };
    }
    if (seen.has(section.sectionId)) {
      return { ok: false, error: `稿件重复包含章节：${section.sectionId}` };
    }
    seen.add(section.sectionId);
    const normalized = normalizeNarration(section.narration);
    if (normalized.length === 0) {
      return { ok: false, error: `章节 ${section.sectionId} 的旁白为空` };
    }
    if (countHan(normalized) === 0) {
      return { ok: false, error: `章节 ${section.sectionId} 的旁白没有汉字` };
    }
    byId.set(section.sectionId, normalized);
  }

  for (const id of expectedIds) {
    if (!seen.has(id)) {
      return { ok: false, error: `稿件缺少章节：${id}` };
    }
  }

  const sections = outline.sections.map((section) => {
    const text = byId.get(section.id)!;
    return {
      sectionId: section.id,
      title: section.title,
      text,
      hanChars: countHan(text),
    };
  });

  const text = sections.map((section) => section.text).join("");
  const totalHanChars = countHan(text);

  const script = ScriptSchema.parse({
    title: outline.title,
    text,
    targetDurationSec,
    totalHanChars,
    charsPerSecond: totalHanChars / targetDurationSec,
    sections,
  });

  return { ok: true, script };
}
