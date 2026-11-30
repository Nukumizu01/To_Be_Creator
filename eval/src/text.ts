/**
 * 文本规则（评测侧独立实现）。
 *
 * 为什么不复用 `@video/agent` 的 `lib/scriptRules`：
 * 评测必须能在被测代码坏掉时仍然给出结论；如果直接 import 被测实现，
 * 规则本身回归就测不出来了。这里只复用 `@video/spec` 的常量（32 字上限）。
 */

import { MAX_SEGMENT_CHARS } from "@video/spec";

/** design §6.1 停顿表（毫秒）。 */
export const PAUSE_MS = {
  "。": 600,
  "！": 600,
  "？": 450,
  "；": 350,
  "：": 200,
  "，": 180,
  "、": 150,
  none: 0,
} as const;

export type PauseMark = keyof typeof PAUSE_MS;

const PAUSE_SET = new Set<string>(["。", "！", "？", "；", "：", "，", "、"]);

const NON_SPOKEN = new Set<string>(
  [
    "，",
    "。",
    "！",
    "？",
    "；",
    "：",
    "、",
    "…",
    "—",
    "–",
    "－",
    "-",
    "·",
    "．",
    "「",
    "」",
    "『",
    "』",
    "“",
    "”",
    "‘",
    "’",
    "（",
    "）",
    "《",
    "》",
    "【",
    "】",
    "〈",
    "〉",
    "(",
    ")",
    "[",
    "]",
    '"',
    "'",
    ",",
    ".",
    "?",
    "!",
    ";",
    ":",
    "~",
    "`",
    "/",
    "\\",
  ].flatMap((token) => [...token]),
);

export function isHan(ch: string): boolean {
  return /^\p{Script=Han}$/u.test(ch);
}

export function hanCount(text: string): number {
  let count = 0;
  for (const ch of text) if (isHan(ch)) count += 1;
  return count;
}

/** 与 spec 的 `spokenText` 同口径：去掉标点与空白。 */
export function spokenChars(text: string): string[] {
  return [...text].filter((ch) => !NON_SPOKEN.has(ch) && !/\s/u.test(ch));
}

export function hasArabicDigits(text: string): boolean {
  return /[0-9０-９٠-٩۰-۹]/u.test(text);
}

const EMOJI = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/u;
export function hasEmoji(text: string): boolean {
  return EMOJI.test(text);
}

export function lastChar(text: string): string {
  const chars = [...text];
  return chars[chars.length - 1] ?? "";
}

export interface SplitSegment {
  text: string;
  pauseKind: PauseMark;
}

/**
 * 切句：标点断句 + 32 汉字硬断。
 *
 * 与生产切句器的差别：这里不追求语义最优，只保证 produce 出来能过 spec 恒等式，
 * 让评分发生在「结构/质量门槛」上，而不是切句算法的细节上。
 */
export function splitSegments(text: string): SplitSegment[] {
  const out: SplitSegment[] = [];
  let buffer = "";
  let spoken = 0;

  const flush = (pauseKind: PauseMark) => {
    if (buffer.length === 0) return;
    out.push({ text: buffer, pauseKind });
    buffer = "";
    spoken = 0;
  };

  const chars = [...text];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    buffer += ch;
    if (!NON_SPOKEN.has(ch) && !/\s/u.test(ch)) spoken += 1;

    if (PAUSE_SET.has(ch)) {
      flush(ch as PauseMark);
      continue;
    }
    // 硬断：下一个字不是标点，且已经到 32 字上限
    const next = chars[i + 1];
    if (spoken >= MAX_SEGMENT_CHARS && next !== undefined && !PAUSE_SET.has(next)) {
      flush("none");
    }
  }
  flush("none");

  if (out.length === 0) out.push({ text: text.length > 0 ? text : "空。", pauseKind: "。" });
  return out;
}
