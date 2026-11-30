/**
 * 中文口播稿的确定性文本工具。
 *
 * 这些函数不调模型、不读配置；script 节点用它做规范化与规则检查。
 */

const HAN_RE = /\p{Script=Han}/gu;
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D\u20E3]/gu;
const ARABIC_DIGIT_RE = /[0-9\uFF10-\uFF19\u0660-\u0669\u06F0-\u06F9]/u;
const ARABIC_DIGIT_RE_G = /[0-9\uFF10-\uFF19\u0660-\u0669\u06F0-\u06F9]/gu;

/** 采样口径：只数汉字。数字在规范化后已经变成汉字，标点/拉丁字母不计。 */
export function countHan(text: string): number {
  return text.match(HAN_RE)?.length ?? 0;
}

export function hasEmoji(text: string): boolean {
  EMOJI_RE.lastIndex = 0;
  return EMOJI_RE.test(text);
}

export function hasArabicDigits(text: string): boolean {
  return ARABIC_DIGIT_RE.test(text);
}

export function stripEmoji(text: string): string {
  return text.replace(EMOJI_RE, "");
}

const DIGIT_TO_HAN: Record<number, string> = {
  0: "零",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "七",
  8: "八",
  9: "九",
};

function digitValue(ch: string): number | null {
  const code = ch.codePointAt(0);
  if (code === undefined) return null;
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0xff10 && code <= 0xff19) return code - 0xff10;
  if (code >= 0x0660 && code <= 0x0669) return code - 0x0660;
  if (code >= 0x06f0 && code <= 0x06f9) return code - 0x06f0;
  return null;
}

/**
 * 阿拉伯数字 → 中文读法。按位读（2026 → 二零二六），与 design §7 的规范化口径一致。
 * 小数点读作“点”。这不是规则检查，而是稿件规范化；检查仍在 script-rules 里做。
 */
export function normalizeArabicDigits(text: string): string {
  const withDot = text.replace(/(?<=\d)[.．](?=\d)/gu, "点");
  return withDot.replace(ARABIC_DIGIT_RE_G, (ch) => {
    const value = digitValue(ch);
    return value === null ? ch : DIGIT_TO_HAN[value]!;
  });
}

/** 统一空白：去掉行首行尾空白，压缩连续空白成一个半角空格。 */
export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * 按停顿标点切“可朗读小句”，保留标点。
 *
 * 这比“按句号切”更严格：与 TTS splitter 的失败半径一致。逗号/顿号也会切，
 * 因为它们在拼接时也会插静音，单段超长会让 cut0 产生多个 fragment。
 */
export function splitSpeechClauses(text: string): string[] {
  const chunks = text.match(/[^。！？；，、：\n]+[。！？；，、：]?/gu) ?? [];
  return chunks.map((chunk) => chunk.trim()).filter((chunk) => chunk.length > 0);
}

/** 末句标点：只接受 。！？ 三种终止标点（design §11 “末句有标点”）。 */
export function endsWithTerminalPunctuation(text: string): boolean {
  return /[。！？]$/u.test(text.trim());
}

export function lastChar(text: string): string {
  return Array.from(text.trim()).at(-1) ?? "";
}
