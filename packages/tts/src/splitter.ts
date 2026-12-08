/**
 * 切句：按句子断，不再按每个逗号断。
 *
 * 契约（AGENTS 铁律 1 / design §6.1）：
 * - **无损**：`segments.map(s => s.text).join("") === 原文`，一个 code unit 都不丢；
 * - 句末 `。！？` 才成段，标点（含连续标点/右引号/右括号）保留在段尾；
 * - 句内 `，、：；` 不切段，留给模型做句内停顿和重音；
 * - 只有朗读字超过 32 才切：
 *   1. 优先在句内标点处**软切**，软切段 `pauseAfterMs = 0`（模型已经停过，外部不再加静音）；
 *   2. 没有可用标点才在第 32 个字后硬切（`pauseKind = "none"`，`pauseAfterMs = 0`）；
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

/** 软切时左侧至少要有几个朗读字；太短（如「甲，」）宁可硬切。 */
export const MIN_SOFT_CHUNK_SPOKEN_CHARS = 2;

/** 段尾标点 + 该段停顿毫秒；与 spec.Segment 的同名字段对齐。 */
export type SplitSegment = Pick<Segment, "text" | "pauseKind" | "pauseAfterMs">;

const PUNCTUATION_SET: ReadonlySet<string> = new Set<string>(PAUSE_PUNCTUATIONS);
const SENTENCE_ENDINGS: ReadonlySet<string> = new Set<string>(["。", "！", "？"]);
const INTERNAL_PUNCTUATIONS: ReadonlySet<string> = new Set<string>(["；", "：", "，", "、"]);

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

function isSentenceEnd(ch: string): boolean {
  return SENTENCE_ENDINGS.has(ch);
}

function isInternalPunctuation(ch: string): boolean {
  return INTERNAL_PUNCTUATIONS.has(ch);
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

/** 最后一个句内标点之后的 code unit 下标；没有则 -1。 */
function lastInternalBoundaryIndex(text: string): number {
  let offset = 0;
  let last = -1;
  for (const ch of text) {
    offset += ch.length;
    if (isInternalPunctuation(ch)) last = offset;
  }
  return last;
}

/** 软切段：句内标点结尾且外部停顿为 0；拼接时不要裁掉模型自带的句内停顿。 */
export function isSoftSplit(
  segment: Pick<Segment, "pauseKind" | "pauseAfterMs">,
): boolean {
  return (
    segment.pauseAfterMs === 0 &&
    (segment.pauseKind === "，" ||
      segment.pauseKind === "、" ||
      segment.pauseKind === "：" ||
      segment.pauseKind === "；")
  );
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
  let lastSoftBoundary = -1;

  const push = (kind: PauseKind, pauseMs: number): void => {
    if (buffer.length === 0) return;
    segments.push({ text: buffer, pauseKind: kind, pauseAfterMs: pauseMs });
    buffer = "";
    spokenChars = 0;
    started = false;
    lastSoftBoundary = -1;
  };

  const flushCurrent = (): void => {
    const kind = lastPauseKindIn(buffer);
    push(kind, pauseMsFor(kind));
  };

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;

    // 句末标点：连同连续标点/右引号一起成段。
    if (isSentenceEnd(ch) && started) {
      buffer += ch;
      i += 1;
      const end = consumeTrailing(chars, i);
      for (; i < end; i += 1) buffer += chars[i]!;
      flushCurrent();
      continue;
    }

    // 句内标点：留在当前段，只记一个软切点。
    if (isInternalPunctuation(ch) && started) {
      buffer += ch;
      i += 1;
      // 紧跟的右引号/右括号归到软切点左侧。
      while (i < chars.length && isCloser(chars[i]!)) {
        buffer += chars[i]!;
        i += 1;
      }
      lastSoftBoundary = buffer.length;
      continue;
    }

    // 句首标点：挂到后一个朗读段。
    if ((isPunctuation(ch) || isCloser(ch)) && !started) {
      buffer += ch;
      i += 1;
      continue;
    }

    // 与 spec.invariants 的 spokenText(text).length 完全同一口径
    // （emoji 这类代理对算 2 个 code unit），避免切出 spec 认为超 32 字的段。
    const spokenDelta = spokenText(ch).length;

    // 加入这个字会越界时，先在本段结束（不能把代理对劈开）。
    if (spokenDelta > 0 && started && spokenChars + spokenDelta > MAX_SPOKEN_CHARS) {
      const leftText = lastSoftBoundary > 0 ? buffer.slice(0, lastSoftBoundary) : "";
      const leftSpoken = leftText.length > 0 ? spokenText(leftText).length : 0;

      if (lastSoftBoundary > 0 && leftSpoken >= MIN_SOFT_CHUNK_SPOKEN_CHARS) {
        const rightText = buffer.slice(lastSoftBoundary);
        // 软切：左侧以句内标点结尾，外部不再补静音（模型已经在标点处停过）。
        segments.push({
          text: leftText,
          pauseKind: lastPauseKindIn(leftText),
          pauseAfterMs: 0,
        });
        buffer = rightText;
        spokenChars = spokenText(rightText).length;
        started = spokenChars > 0;
        lastSoftBoundary = lastInternalBoundaryIndex(rightText);
        continue;
      }

      // 没有可用软切点：在本段末尾硬切，外部停顿 0。
      push("none", 0);
      continue;
    }

    buffer += ch;
    i += 1;

    if (spokenDelta > 0) {
      spokenChars += spokenDelta;
      started = true;
    }
  }

  flushCurrent();

  // 段首空白挂到前一段末尾，避免 TTS 请求以换行/空格开头。
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const match = /^\s+/.exec(segment.text);
    if (match === null || match[0].length === segment.text.length) continue;
    const previous = segments[index - 1]!;
    previous.text += match[0];
    segment.text = segment.text.slice(match[0].length);
  }

  // 纯空白/纯标点的尾段（没有可朗读的字）挂到前一段，避免生成空音频。
  const last = segments[segments.length - 1];
  if (last !== undefined && segments.length > 1 && spokenText(last.text).length === 0) {
    const previous = segments[segments.length - 2]!;
    previous.text += last.text;
    segments.pop();
  }

  const final = segments[segments.length - 1];
  if (final !== undefined) final.pauseAfterMs = 0;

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
