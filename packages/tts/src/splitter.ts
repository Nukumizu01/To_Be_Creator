/**
 * 切句：标点断句 + 32 个朗读字硬上限。
 *
 * 契约（AGENTS 铁律 1 / design §6.1 / T1 §一）：
 * - **无损**：`segments.map(s => s.text).join("") === 原文`，一个 code unit 都不丢；
 * - 标点保留在它所属的段尾，段尾 `pauseKind` 就是它；
 * - 连续标点/右引号/右括号归同一段（不会切出「只有标点」的碎片）；
 * - 朗读字（去掉标点/空白）超过 32 就在第 32 个字后强制断，
 *   紧跟的标点仍归前段，避免下一段以标点开头；
 * - 最后一段 `pauseAfterMs = 0`，但 `pauseKind` 保留，便于回溯原句。
 *
 * 输出类型只取 spec 的 `Segment` 字段（text / pauseKind / pauseAfterMs），
 * 不新增字段；id 与采样点由 concat 记账时写入。
 */

import {
  MAX_SEGMENT_CHARS,
  spokenText,
  type PauseKind,
  type Segment,
} from "@video/spec";

import { PAUSE_PUNCTUATIONS, pauseMsFor } from "./pause-table.js";

/** 朗读字硬上限（来自 spec 的唯一常量，不复制数字）。 */
export const MAX_SPOKEN_CHARS = MAX_SEGMENT_CHARS;

/** 段尾标点 + 该段停顿毫秒；与 spec.Segment 的同名字段对齐。 */
export type SplitSegment = Pick<Segment, "text" | "pauseKind" | "pauseAfterMs">;

const PUNCTUATION_SET: ReadonlySet<string> = new Set<string>(PAUSE_PUNCTUATIONS);

/** 标点之后的右引号/右括号：属于同一个断点，不能甩到下一段开头。 */
const CLOSERS: ReadonlySet<string> = new Set<string>([
  "」",
  "』",
  "”",
  "’",
  "）",
  "】",
  "》",
  "〉",
  "〕",
  "］",
  "｝",
  "}",
  "]",
  ")",
  "›",
  "»",
  '"',
  "'",
]);

function isPunctuation(ch: string): boolean {
  return PUNCTUATION_SET.has(ch);
}

function isCloser(ch: string): boolean {
  return CLOSERS.has(ch);
}

/** 断点串里最后一个真标点决定停顿；只有右引号时退回 none。 */
function lastPauseKindIn(run: string): PauseKind {
  const chars = [...run];
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i]!;
    if (isPunctuation(ch)) return ch as PauseKind;
  }
  return "none";
}

/** 从 `start` 起吃掉连续的标点/右引号，返回新下标。 */
function consumeTrailing(chars: readonly string[], start: number): number {
  let i = start;
  while (i < chars.length) {
    const ch = chars[i]!;
    if (!isPunctuation(ch) && !isCloser(ch)) break;
    i += 1;
  }
  return i;
}

/**
 * 切句。空串返回 `[]`；其余输入保证 `join("") === text`。
 *
 * 不做数字/英文规范化（那是 split 之前的一步），也不调用任何模型。
 */
export function splitText(text: string): SplitSegment[] {
  const chars = [...text];
  if (chars.length === 0) return [];

  const segments: SplitSegment[] = [];
  let buffer = "";
  let spokenChars = 0;
  let started = false;

  const flush = (kind: PauseKind): void => {
    if (buffer.length === 0) return;
    segments.push({ text: buffer, pauseKind: kind, pauseAfterMs: pauseMsFor(kind) });
    buffer = "";
    spokenChars = 0;
    started = false;
  };

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;

    // 句首的标点没有可挂靠的前段，先攒着，等第一个朗读字一起成段。
    if (isPunctuation(ch) && started) {
      buffer += ch;
      i += 1;
      const end = consumeTrailing(chars, i);
      for (; i < end; i += 1) buffer += chars[i]!;
      flush(lastPauseKindIn(buffer));
      continue;
    }

    // 与 spec.invariants 的 spokenText(text).length 完全同一口径
    // （emoji 这类代理对算 2 个 code unit），避免切出 spec 认为超 32 字的段。
    const spokenDelta = spokenText(ch).length;

    // 加入这个字会越界时，先在本段结束（不能把代理对劈开）。
    if (spokenDelta > 0 && started && spokenChars + spokenDelta > MAX_SPOKEN_CHARS) {
      flush("none");
      continue;
    }

    buffer += ch;
    i += 1;

    if (spokenDelta > 0) {
      spokenChars += spokenDelta;
      started = true;
    }

    if (spokenChars === MAX_SPOKEN_CHARS && i < chars.length) {
      // 第 32 个字后面若正好跟着标点，让它留在本段（并采用它的停顿）。
      const end = consumeTrailing(chars, i);
      if (end > i) {
        for (; i < end; i += 1) buffer += chars[i]!;
        flush(lastPauseKindIn(buffer));
      } else {
        flush("none");
      }
    }
  }

  flush(lastPauseKindIn(buffer));

  const last = segments[segments.length - 1];
  if (last !== undefined) last.pauseAfterMs = 0;

  return segments;
}

/** 开发期闸门：任何切句结果都必须能逐字拼回原文。 */
export function assertLosslessSplit(text: string, segments: readonly SplitSegment[]): void {
  const joined = segments.map((segment) => segment.text).join("");
  if (joined !== text) {
    throw new Error(
      `切句不无损：原文 ${text.length} code units，拼接 ${joined.length} code units`,
    );
  }
  for (const [index, segment] of segments.entries()) {
    if (segment.text.length === 0) {
      throw new Error(`切句产生了空段（第 ${index} 段）`);
    }
  }
}
