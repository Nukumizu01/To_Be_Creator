/**
 * 字幕分页 / 分行（纯布局，不读语义）。
 *
 * 输入是词流 { t, f, n }，输出是「第几页、第几行、第几个词」。
 * 分页只由 maxCharsPerLine / maxLines / 字宽决定，与内容含义无关。
 */

import { charUnits } from "./fit";
import type { Word } from "../types";

export interface CaptionSegment {
  text: string;
  wordIndex: number;
  units: number;
}

export interface CaptionLine {
  segments: CaptionSegment[];
  units: number;
}

export interface CaptionPage {
  lines: CaptionLine[];
  /** 本页第一个字的下标。 */
  firstWord: number;
  /** 本页最后一个字的下标（含）。 */
  lastWord: number;
}

export interface CaptionLayout {
  pages: CaptionPage[];
  /** 每个字属于第几页（以字开始的那一页为准）。 */
  pageOfWord: number[];
  maxCharsPerLine: number;
  maxLines: number;
  totalWords: number;
}

/** 把超长词按字拆段，保证布局永远能断行；拆出来的段共享同一个 wordIndex。 */
function splitToken(word: string, wordIndex: number, maxUnits: number): CaptionSegment[] {
  const out: CaptionSegment[] = [];
  let buffer = "";
  let units = 0;
  for (const ch of word) {
    const u = charUnits(ch);
    if (buffer.length > 0 && units + u > maxUnits) {
      out.push({ text: buffer, wordIndex, units });
      buffer = "";
      units = 0;
    }
    buffer += ch;
    units += u;
  }
  if (buffer.length > 0) out.push({ text: buffer, wordIndex, units });
  return out;
}

export function layoutCaption(
  words: Word[],
  options: { maxCharsPerLine: number; maxLines: number },
): CaptionLayout {
  const maxCharsPerLine = Math.max(1, options.maxCharsPerLine);
  const maxLines = Math.max(1, options.maxLines);

  const pages: CaptionPage[] = [];
  const pageOfWord: number[] = [];

  let pageId = -1;
  let lines: CaptionLine[] = [];
  let line: CaptionSegment[] = [];
  let lineUnits = 0;
  let firstWord = 0;
  let lastWord = -1;

  const startPage = (wordIndex: number) => {
    pageId += 1;
    lines = [];
    line = [];
    lineUnits = 0;
    firstWord = wordIndex;
    lastWord = wordIndex;
    // 跨页的词以「续页」为准，保证高亮落在正在显示的那一页。
    pageOfWord[wordIndex] = pageId;
  };

  const flushLine = () => {
    if (line.length === 0) return;
    lines.push({ segments: line, units: lineUnits });
    line = [];
    lineUnits = 0;
  };

  const flushPage = () => {
    flushLine();
    if (lines.length === 0) return;
    pages.push({ lines, firstWord, lastWord });
    lines = [];
  };

  words.forEach((word, wordIndex) => {
    if (pageId < 0) startPage(wordIndex);
    if (pageOfWord[wordIndex] === undefined) pageOfWord[wordIndex] = pageId;

    for (const segment of splitToken(word.t, wordIndex, maxCharsPerLine)) {
      if (lineUnits + segment.units > maxCharsPerLine && line.length > 0) {
        flushLine();
        if (lines.length >= maxLines) {
          flushPage();
          startPage(wordIndex);
        }
      }
      line.push(segment);
      lineUnits += segment.units;
      lastWord = wordIndex;
    }
  });

  flushPage();

  return { pages, pageOfWord, maxCharsPerLine, maxLines, totalWords: words.length };
}

/** 当前帧对应的词：优先返回正在读的字，停顿期间保留上一个字的高亮。 */
export function activeWordIndex(words: Word[], frame: number): number {
  let active = -1;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (frame >= word.f && frame < word.f + word.n) return i;
    if (frame >= word.f) active = i;
  }
  return active;
}

export function pageForFrame(words: Word[], layout: CaptionLayout, frame: number): number {
  if (layout.pages.length === 0) return -1;
  const active = activeWordIndex(words, frame);
  if (active < 0) return 0;
  return layout.pageOfWord[active] ?? 0;
}
