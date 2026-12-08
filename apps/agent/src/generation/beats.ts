/**
 * Beat 后处理与校验。
 *
 * 模型只给「大概在哪切、这一拍是什么」；本文件负责：
 * - 覆盖：首 0、末 n-1、相邻无缝；
 * - 切点：吸附到句子 / ≥600ms 停顿边界；
 * - 合并：<1.2s 与相邻合并且不跨 >600ms 停顿；
 * - 拆分：>8s 的长拍在合法边界拆成 2–3 个子拍。
 *
 * 拍号（bt01…）与父拍 id 由代码写，模型永远不写。
 */

import type { Word } from "@video/spec";
import { shotDurationMs } from "../lib/shots.js";
import { toolError } from "../director/errors.js";
import type { Beat, BeatEnergy, BeatsArtifact } from "./types.js";
import type { BeatType } from "@video/spec";
import type { BeatsDraft } from "./schemas.js";

export const BEAT_MIN_MS = 1_200;
export const BEAT_MAX_MS = 8_000;
export const PAUSE_BOUNDARY_MS = 600;
export const BEAT_MAX_COUNT = 120;

export interface PostprocessBeatsResult {
  beats: Beat[];
  warnings: string[];
  cutBoundaries: number[];
}

interface BeatWork {
  uid: number;
  fromWord: number;
  toWord: number;
  beatType: BeatType;
  keyPhrase: string;
  intent: string;
  energy: BeatEnergy;
  parentUid?: number;
}

function gapSamples(words: readonly Word[], cut: number): number {
  const previous = words[cut - 1];
  const next = words[cut];
  if (!previous || !next) return Number.POSITIVE_INFINITY;
  return next.startSample - previous.endSample;
}

/** 合法切点：0、n、句边界（segId 变化）或 ≥600ms 停顿。 */
export function legalCutBoundaries(words: readonly Word[], sampleRate: number): number[] {
  const cutPause = Math.round((PAUSE_BOUNDARY_MS * sampleRate) / 1000);
  const out = new Set<number>([0, words.length]);
  for (let cut = 1; cut < words.length; cut += 1) {
    const prev = words[cut - 1]!;
    const next = words[cut]!;
    if (prev.segId !== next.segId || gapSamples(words, cut) >= cutPause) {
      out.add(cut);
    }
  }
  return [...out].sort((left, right) => left - right);
}

/** 合并不跨 >600ms 停顿。 */
export function isMergeableCut(words: readonly Word[], cut: number, sampleRate: number): boolean {
  if (cut <= 0 || cut >= words.length) return false;
  const cutPause = Math.round((PAUSE_BOUNDARY_MS * sampleRate) / 1000);
  return gapSamples(words, cut) < cutPause;
}

function durationMs(
  words: readonly Word[],
  fromWord: number,
  toWord: number,
  sampleRate: number,
  totalSamples: number,
): number {
  return shotDurationMs(words, fromWord, toWord, sampleRate, totalSamples);
}

function nearest(sorted: readonly number[], target: number, lower: number, upper: number): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const value of sorted) {
    if (value < lower || value > upper) continue;
    const distance = Math.abs(value - target);
    if (distance < bestDistance) {
      best = value;
      bestDistance = distance;
    }
  }
  return best;
}

function overlapLength(fromWord: number, toWord: number, draft: BeatsDraft["beats"][number]): number {
  return Math.max(0, Math.min(toWord, draft.toWord) - Math.max(fromWord, draft.fromWord) + 1);
}

function draftForRange(
  fromWord: number,
  toWord: number,
  drafts: readonly BeatsDraft["beats"][number][],
): BeatsDraft["beats"][number] {
  let best = drafts[0]!;
  let bestOverlap = -1;
  for (const draft of drafts) {
    const overlap = overlapLength(fromWord, toWord, draft);
    if (overlap > bestOverlap) {
      best = draft;
      bestOverlap = overlap;
    }
  }
  return best;
}

function mergeShort(
  beats: BeatWork[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
  warnings: string[],
): BeatWork[] {
  const out = [...beats];
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (let index = 0; index < out.length; index += 1) {
      const beat = out[index]!;
      const duration = durationMs(words, beat.fromWord, beat.toWord, sampleRate, totalSamples);
      if (duration >= BEAT_MIN_MS) continue;

      const next = out[index + 1];
      if (next && isMergeableCut(words, next.fromWord, sampleRate)) {
        const mergedDuration = durationMs(
          words,
          beat.fromWord,
          next.toWord,
          sampleRate,
          totalSamples,
        );
        if (mergedDuration <= BEAT_MAX_MS) {
          out[index + 1] = { ...next, fromWord: beat.fromWord };
          out.splice(index, 1);
          warnings.push(
            `merged short beat [${beat.fromWord},${beat.toWord}] (${duration}ms) into next`,
          );
          changed = true;
          break;
        }
      }

      const previous = out[index - 1];
      if (previous && isMergeableCut(words, beat.fromWord, sampleRate)) {
        const mergedDuration = durationMs(
          words,
          previous.fromWord,
          beat.toWord,
          sampleRate,
          totalSamples,
        );
        if (mergedDuration <= BEAT_MAX_MS) {
          out[index - 1] = { ...previous, toWord: beat.toWord };
          out.splice(index, 1);
          warnings.push(
            `merged short tail beat [${beat.fromWord},${beat.toWord}] (${duration}ms) into previous`,
          );
          changed = true;
          break;
        }
      }

      throw toolError({
        code: "BEAT_TOO_SHORT",
        message: `beat [${beat.fromWord},${beat.toWord}] 只有 ${duration}ms，且无法与相邻拍合并`,
        path: "beats",
        expected: `>= ${BEAT_MIN_MS}ms，或不跨 >${PAUSE_BOUNDARY_MS}ms 停顿合并`,
        actual: `${duration}ms`,
        suggestion: "把这一拍并进相邻的同主张拍；不要为凑时长硬拆",
        nextActions: ["beats.write 重排节拍"],
      });
    }
  }
  return out;
}

function splitLong(
  beats: BeatWork[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
  legal: readonly number[],
  warnings: string[],
): BeatWork[] {
  const queue = [...beats];
  const out: BeatWork[] = [];
  let uid = Math.max(...queue.map((beat) => beat.uid), 0) + 1;

  while (queue.length > 0) {
    const beat = queue.shift()!;
    const duration = durationMs(words, beat.fromWord, beat.toWord, sampleRate, totalSamples);
    if (duration <= BEAT_MAX_MS || beat.toWord <= beat.fromWord) {
      out.push(beat);
      continue;
    }

    const targetSample = words[beat.fromWord]!.startSample + Math.round((duration * sampleRate) / 2000);
    let chosen: number | null = null;
    let chosenDistance = Number.POSITIVE_INFINITY;
    for (const cut of legal) {
      if (cut <= beat.fromWord || cut > beat.toWord) continue;
      const first = durationMs(words, beat.fromWord, cut - 1, sampleRate, totalSamples);
      const second = durationMs(words, cut, beat.toWord, sampleRate, totalSamples);
      if (first < BEAT_MIN_MS || second < BEAT_MIN_MS) continue;
      const distance = Math.abs(words[cut]!.startSample - targetSample);
      if (distance < chosenDistance) {
        chosen = cut;
        chosenDistance = distance;
      }
    }

    if (chosen === null) {
      throw toolError({
        code: "BEAT_TOO_LONG",
        message: `beat [${beat.fromWord},${beat.toWord}] 有 ${duration}ms，找不到合法的 1.2–8s 拆分点`,
        path: "beats",
        expected: `<= ${BEAT_MAX_MS}ms，或在句子/停顿上拆成两拍`,
        actual: `${duration}ms`,
        suggestion: "在停顿处拆镜；没有停顿的长句应先改稿件",
        nextActions: ["script.write 拆句", "beats.write 重排节拍"],
      });
    }

    const parentUid = beat.parentUid ?? beat.uid;
    // 第一段复用原 uid（成为父拍本体）；第二段标记 parentBeatId 指向它。
    const first: BeatWork = { ...beat, toWord: chosen - 1 };
    const second: BeatWork = { ...beat, uid: uid++, fromWord: chosen, parentUid };
    warnings.push(`split long beat [${beat.fromWord},${beat.toWord}] (${duration}ms) at word ${chosen}`);
    queue.unshift(first, second);
  }

  return out;
}

/** 把模型草稿变成合法 Beat 序列。 */
export function postprocessBeats(
  draft: BeatsDraft,
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
): PostprocessBeatsResult {
  if (words.length === 0) {
    throw toolError({
      code: "BEAT_COVERAGE",
      message: "词流为空，无法生成 beat",
      path: "words",
      expected: ">= 1 个词",
      actual: "0",
      suggestion: "先完成 align.run",
      nextActions: ["align.run"],
    });
  }
  const warnings: string[] = [];
  const legal = legalCutBoundaries(words, sampleRate);
  const drafts = [...draft.beats].sort((left, right) => left.fromWord - right.fromWord);

  const desired: number[] = [];
  for (let index = 0; index < drafts.length - 1; index += 1) {
    const raw = Math.min(words.length - 1, Math.max(1, drafts[index]!.toWord + 1));
    desired.push(desired.length === 0 ? raw : Math.max(raw, desired[desired.length - 1]! + 1));
  }

  const cuts: number[] = [];
  for (let index = 0; index < desired.length; index += 1) {
    const lower = (cuts[cuts.length - 1] ?? 0) + 1;
    const remaining = desired.length - index;
    const upper = words.length - remaining;
    if (lower > upper) continue;
    const snapped = nearest(legal, desired[index]!, lower, upper);
    if (snapped !== null) cuts.push(snapped);
  }

  const ranges: Array<{ fromWord: number; toWord: number }> = [];
  let cursor = 0;
  for (const cut of cuts) {
    if (cut > cursor) ranges.push({ fromWord: cursor, toWord: cut - 1 });
    cursor = cut;
  }
  ranges.push({ fromWord: cursor, toWord: words.length - 1 });
  const nonEmpty = ranges.filter((range) => range.toWord >= range.fromWord);

  let works: BeatWork[] = nonEmpty.map((range, index) => {
    const source = draftForRange(range.fromWord, range.toWord, drafts);
    return {
      uid: index + 1,
      fromWord: range.fromWord,
      toWord: range.toWord,
      beatType: source.beatType,
      keyPhrase: source.keyPhrase,
      intent: source.intent,
      energy: source.energy,
    };
  });

  if (works.length === 0) {
    const source = drafts[0]!;
    works = [
      {
        uid: 1,
        fromWord: 0,
        toWord: words.length - 1,
        beatType: source.beatType,
        keyPhrase: source.keyPhrase,
        intent: source.intent,
        energy: source.energy,
      },
    ];
  }

  works = mergeShort(works, words, sampleRate, totalSamples, warnings);
  works = splitLong(works, words, sampleRate, totalSamples, legal, warnings);

  if (works.length > BEAT_MAX_COUNT) {
    throw toolError({
      code: "BEAT_COVERAGE",
      message: `beat 数 ${works.length} 超过上限 ${BEAT_MAX_COUNT}`,
      path: "beats",
      expected: `<= ${BEAT_MAX_COUNT}`,
      actual: String(works.length),
      suggestion: "合并同一主张的相邻短拍",
      nextActions: ["beats.write 重排节拍"],
    });
  }

  const idByUid = new Map<number, string>();
  works.forEach((beat, index) => {
    idByUid.set(beat.uid, `bt${String(index + 1).padStart(2, "0")}`);
  });

  const beats: Beat[] = works.map((beat, index) => {
    const parentId = beat.parentUid === undefined ? undefined : idByUid.get(beat.parentUid);
    return {
      id: `bt${String(index + 1).padStart(2, "0")}`,
      beatType: beat.beatType,
      fromWord: beat.fromWord,
      toWord: beat.toWord,
      keyPhrase: beat.keyPhrase,
      intent: beat.intent,
      energy: beat.energy,
      ...(parentId ? { parentBeatId: parentId } : {}),
    };
  });

  assertBeatPlan(beats, words, sampleRate, totalSamples, legal);
  return { beats, warnings, cutBoundaries: legal };
}

/** 校验 Beat 序列：覆盖、切点、时长。 */
export function assertBeatPlan(
  beats: readonly Beat[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
  legal: readonly number[] = legalCutBoundaries(words, sampleRate),
): void {
  if (beats.length === 0) {
    throw toolError({
      code: "BEAT_COVERAGE",
      message: "beat 序列为空",
      path: "beats",
      expected: ">= 1 拍",
      actual: "0",
      suggestion: "重新生成 beats",
      nextActions: ["beats.write"],
    });
  }

  const legalSet = new Set(legal);
  beats.forEach((beat, index) => {
    if (beat.fromWord < 0 || beat.toWord >= words.length || beat.fromWord > beat.toWord) {
      throw toolError({
        code: "BEAT_COVERAGE",
        message: `beat ${beat.id} 的词区间 [${beat.fromWord},${beat.toWord}] 越界（共 ${words.length} 词）`,
        path: `beats[${index}]`,
        expected: `[0, ${words.length - 1}]`,
        actual: `[${beat.fromWord},${beat.toWord}]`,
        suggestion: "重排节拍，覆盖全部词",
        nextActions: ["beats.write"],
      });
    }
    if (index === 0 && beat.fromWord !== 0) {
      throw toolError({
        code: "BEAT_COVERAGE",
        message: "首拍必须从第 0 个词开始",
        path: "beats[0].fromWord",
        expected: "0",
        actual: String(beat.fromWord),
        suggestion: "补齐开头",
        nextActions: ["beats.write"],
      });
    }
    if (index > 0) {
      const previous = beats[index - 1]!;
      if (beat.fromWord !== previous.toWord + 1) {
        throw toolError({
          code: "BEAT_COVERAGE",
          message: `beat ${beat.id} 的 fromWord(${beat.fromWord}) 必须紧接上一拍 toWord(${previous.toWord}) + 1`,
          path: `beats[${index}].fromWord`,
          expected: String(previous.toWord + 1),
          actual: String(beat.fromWord),
          suggestion: "抹平 gap / 重叠",
          nextActions: ["beats.write"],
        });
      }
    }
    if (index > 0 && !legalSet.has(beat.fromWord)) {
      throw toolError({
        code: "BEAT_BOUNDARY",
        message: `beat ${beat.id} 的切点 ${beat.fromWord} 不在句子/停顿边界上`,
        path: `beats[${index}].fromWord`,
        expected: "segId 变化或 ≥600ms 停顿的词下标",
        actual: String(beat.fromWord),
        suggestion: "把切点移到句末或停顿处",
        nextActions: ["beats.patch", "beats.write"],
      });
    }
    const duration = durationMs(words, beat.fromWord, beat.toWord, sampleRate, totalSamples);
    if (duration < BEAT_MIN_MS || duration > BEAT_MAX_MS) {
      throw toolError({
        code: "BEAT_DURATION",
        message: `beat ${beat.id} 时长 ${duration}ms 不在 ${BEAT_MIN_MS}–${BEAT_MAX_MS}ms`,
        path: `beats[${index}]`,
        expected: `${BEAT_MIN_MS}–${BEAT_MAX_MS}ms`,
        actual: `${duration}ms`,
        suggestion: duration < BEAT_MIN_MS ? "与相邻拍合并" : "在合法停顿处拆拍",
        nextActions: duration < BEAT_MIN_MS ? ["beats.patch"] : ["beats.write"],
      });
    }
  });

  const last = beats[beats.length - 1]!;
  if (last.toWord !== words.length - 1) {
    throw toolError({
      code: "BEAT_COVERAGE",
      message: `末拍必须覆盖到最后一个词：toWord=${last.toWord}，共 ${words.length} 词`,
      path: `beats[${beats.length - 1}].toWord`,
      expected: String(words.length - 1),
      actual: String(last.toWord),
      suggestion: "补齐结尾",
      nextActions: ["beats.write"],
    });
  }
}

export function beatsArtifact(
  result: PostprocessBeatsResult,
  input: {
    wordsRevision: number;
    scriptRevision: number | null;
    sampleRate: number;
    totalWords: number;
    totalSamples: number;
  },
): BeatsArtifact {
  return {
    wordsRevision: input.wordsRevision,
    scriptRevision: input.scriptRevision,
    sampleRate: input.sampleRate,
    totalWords: input.totalWords,
    totalSamples: input.totalSamples,
    cutBoundaries: result.cutBoundaries,
    beats: result.beats,
    warnings: result.warnings,
  };
}
