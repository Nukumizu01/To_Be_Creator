/**
 * 字幕高亮分组（纯函数，不改词流）。
 *
 * 词流仍然是字级真相源：这里只决定「显示时哪几个字一起亮」。
 * 分组规则：
 * - 标点（，。！？；：、…—空格）作为硬边界；
 * - 没有标点时最多 maxChars 个字一组；
 * - 末尾只剩 1 个字时，从上一组借 1 个字，避免孤字。
 */

import type { CaptionHighlightMode } from "../types";

export const DEFAULT_PHRASE_MAX_CHARS = 4;

const BREAK = /[，。！？；：、,.!?;:…—\s]/;

export interface PhraseGroup {
  /** 章内 / 镜内词下标，含。 */
  first: number;
  last: number;
}

export function buildPhraseGroups(
  words: readonly { t: string }[],
  maxChars = DEFAULT_PHRASE_MAX_CHARS,
): PhraseGroup[] {
  if (words.length === 0) return [];
  const limit = Math.max(2, Math.floor(maxChars));
  const groups: PhraseGroup[] = [];
  let start = 0;

  for (let index = 0; index < words.length; index += 1) {
    const char = words[index]!.t;

    // 标点：能贴到上一组就贴；否则把它作为当前组的结尾一起收掉。
    if (BREAK.test(char)) {
      const previous = groups[groups.length - 1];
      if (previous && previous.last === index - 1) {
        previous.last = index;
      } else {
        groups.push({ first: start, last: index });
      }
      start = index + 1;
      continue;
    }

    const size = index - start + 1;
    if (size >= limit || index === words.length - 1) {
      groups.push({ first: start, last: index });
      start = index + 1;
    }
  }

  if (start < words.length) {
    groups.push({ first: start, last: words.length - 1 });
  }

  const last = groups[groups.length - 1];
  const previous = groups[groups.length - 2];
  if (
    last &&
    previous &&
    last.first === last.last &&
    previous.last > previous.first &&
    !BREAK.test(words[last.first]!.t) &&
    !BREAK.test(words[previous.last]!.t)
  ) {
    previous.last -= 1;
    last.first = previous.last + 1;
  }

  return groups;
}

export function phraseGroupAt(
  groups: readonly PhraseGroup[],
  wordIndex: number,
): PhraseGroup | undefined {
  if (wordIndex < 0) return undefined;
  return groups.find((group) => wordIndex >= group.first && wordIndex <= group.last);
}

export function inGroup(group: PhraseGroup | undefined, wordIndex: number): boolean {
  return Boolean(group && wordIndex >= group.first && wordIndex <= group.last);
}

/** 单元测试与 Storyboard 用：返回某模式下应高亮的词下标。 */
export function highlightedIndices(
  mode: CaptionHighlightMode,
  wordCount: number,
  active: number,
  groups: readonly PhraseGroup[] = [],
): number[] {
  if (mode === "none" || active < 0) return [];
  if (mode === "char") return [active];
  if (mode === "phrase") {
    const group = phraseGroupAt(groups, active);
    if (!group) return [];
    const out: number[] = [];
    for (let index = group.first; index <= group.last; index += 1) out.push(index);
    return out;
  }
  return Array.from({ length: wordCount }, (_, index) => index);
}
