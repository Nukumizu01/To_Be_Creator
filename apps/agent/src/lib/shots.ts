/**
 * 分镜确定性后处理。
 *
 * 模型只给 fromWord/toWord/recipe/视觉/cues；这里负责：
 * - 首镜 0、末镜 words.length-1、相邻 fromWord = prev.toWord + 1；
 * - <0.8s 合并；>8s（口播 12s）在字边界拆；
 * - cue.atWord 是章内绝对下标：按最终镜头区间重新归位，越界丢弃并记录；
 * - 镜头 id 与帧号槽位由代码写，模型绝不写时间。
 */

import {
  SHOT_MAX_MS,
  SHOT_MAX_MS_TALKING_CARD,
  SHOT_MIN_MS,
  roundDiv,
  type Cue,
  type Recipe,
  type Shot,
  type Word,
} from "@video/spec";
import type { ShotDraft } from "../schemas.js";

export interface FinalizeShotsResult {
  shots: Shot[];
  droppedCues: string[];
  warnings: string[];
}

interface IntervalShot extends Omit<ShotDraft, "fromWord" | "toWord"> {
  fromWord: number;
  toWord: number;
}

function maxDurationMs(recipe: Recipe): number {
  return recipe === "talking-card" ? SHOT_MAX_MS_TALKING_CARD : SHOT_MAX_MS;
}

function shotEndSample(words: readonly Word[], toWord: number, totalSamples: number): number {
  const next = words[toWord + 1];
  return next ? next.startSample : totalSamples;
}

export function shotDurationMs(
  words: readonly Word[],
  fromWord: number,
  toWord: number,
  sampleRate: number,
  totalSamples: number,
): number {
  const first = words[fromWord];
  if (!first || toWord < fromWord) return 0;
  const start = first.startSample;
  const end = shotEndSample(words, toWord, totalSamples);
  return roundDiv((end - start) * 1000, sampleRate);
}

/** 把模型区间拉成无缝覆盖：忽略模型留下的 gap/重叠，首尾强制覆盖。 */
function normalizeCoverage(drafts: readonly ShotDraft[], wordCount: number): IntervalShot[] {
  if (wordCount <= 0) throw new RangeError("shots 需要至少一个词");

  const out: IntervalShot[] = [];
  let cursor = 0;

  for (let index = 0; index < drafts.length && cursor < wordCount; index += 1) {
    const draft = drafts[index]!;
    const fromWord = cursor;
    const isLastDraft = index === drafts.length - 1;
    let toWord = isLastDraft
      ? wordCount - 1
      : Math.min(Math.max(draft.toWord, fromWord), wordCount - 1);
    toWord = Math.max(fromWord, toWord);

    const { fromWord: _from, toWord: _to, cues: _cues, ...visual } = draft;
    out.push({ ...visual, fromWord, toWord });
    cursor = toWord + 1;
  }

  if (out.length === 0) {
    const { fromWord: _from, toWord: _to, cues: _cues, recipe, ...visual } = drafts[0]!;
    out.push({ ...visual, recipe, fromWord: 0, toWord: wordCount - 1 });
  }

  out[out.length - 1]!.toWord = wordCount - 1;
  return out;
}

function mergeShort(
  shots: IntervalShot[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
  warnings: string[],
): IntervalShot[] {
  const out = [...shots];
  let changed = true;

  while (changed && out.length > 1) {
    changed = false;
    for (let index = 0; index < out.length; index += 1) {
      const shot = out[index]!;
      const duration = shotDurationMs(words, shot.fromWord, shot.toWord, sampleRate, totalSamples);
      if (duration >= SHOT_MIN_MS) continue;

      if (index < out.length - 1) {
        const next = out[index + 1]!;
        out[index + 1] = { ...next, fromWord: shot.fromWord };
        out.splice(index, 1);
        warnings.push(`merged short shot [${shot.fromWord},${shot.toWord}] into next (${duration}ms)`);
      } else {
        const previous = out[index - 1]!;
        out[index - 1] = { ...previous, toWord: shot.toWord };
        out.splice(index, 1);
        warnings.push(`merged short tail shot [${shot.fromWord},${shot.toWord}] into previous (${duration}ms)`);
      }
      changed = true;
      break;
    }
  }

  return out;
}

function chooseSplit(
  shot: IntervalShot,
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
): number | null {
  const max = maxDurationMs(shot.recipe);
  for (let k = shot.toWord - 1; k >= shot.fromWord + 1; k -= 1) {
    const first = shotDurationMs(words, shot.fromWord, k, sampleRate, totalSamples);
    const second = shotDurationMs(words, k + 1, shot.toWord, sampleRate, totalSamples);
    if (first <= max && second >= SHOT_MIN_MS) return k;
  }
  return null;
}

function splitLong(
  shots: IntervalShot[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
  warnings: string[],
): IntervalShot[] {
  const out: IntervalShot[] = [];

  for (const shot of shots) {
    const queue: IntervalShot[] = [shot];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const duration = shotDurationMs(
        words,
        current.fromWord,
        current.toWord,
        sampleRate,
        totalSamples,
      );
      const max = maxDurationMs(current.recipe);

      if (duration <= max || current.toWord <= current.fromWord) {
        out.push(current);
        continue;
      }

      const k = chooseSplit(current, words, sampleRate, totalSamples);
      if (k === null) {
        warnings.push(
          `cannot split shot [${current.fromWord},${current.toWord}] within ${max}ms (${duration}ms)`,
        );
        out.push(current);
        continue;
      }

      const first: IntervalShot = { ...current, toWord: k };
      const second: IntervalShot = { ...current, fromWord: k + 1 };
      warnings.push(`split long shot [${current.fromWord},${current.toWord}] at word ${k}`);
      // 保证输出仍按 fromWord 顺序：先处理 first，再处理 second。
      queue.unshift(first, second);
    }
  }

  return out;
}

function assignCues(
  shots: readonly IntervalShot[],
  drafts: readonly ShotDraft[],
  dropped: string[],
): Map<number, Cue[]> {
  const byShot = new Map<number, Cue[]>();
  const seen = new Set<string>();

  const cues = drafts
    .flatMap((draft) => draft.cues ?? [])
    .slice()
    .sort((a, b) => a.atWord - b.atWord);

  for (const cue of cues) {
    const key = `${cue.atWord}:${cue.action}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const shotIndex = shots.findIndex(
      (shot) => cue.atWord >= shot.fromWord && cue.atWord <= shot.toWord,
    );
    if (shotIndex < 0) {
      dropped.push(`cue atWord=${cue.atWord} action=${cue.action} dropped: outside final shots`);
      continue;
    }

    const list = byShot.get(shotIndex) ?? [];
    if (list.length >= 24) {
      dropped.push(`cue atWord=${cue.atWord} action=${cue.action} dropped: >24 cues in shot`);
      continue;
    }
    list.push(cue);
    byShot.set(shotIndex, list);
  }

  return byShot;
}

/**
 * 入口。输入是模型草稿 + 对齐后的词流，输出可直接进 resolveChapterShots 的 Shot[]
 * （帧号先放占位 0/1，resolve 节点会重算）。
 */
export function finalizeShots(
  drafts: readonly ShotDraft[],
  words: readonly Word[],
  sampleRate: number,
  totalSamples: number,
): FinalizeShotsResult {
  const warnings: string[] = [];
  const droppedCues: string[] = [];

  let shots = normalizeCoverage(drafts, words.length);
  shots = mergeShort(shots, words, sampleRate, totalSamples, warnings);
  shots = splitLong(shots, words, sampleRate, totalSamples, warnings);

  // 合并/拆分后可能再次出现短镜；再跑一次 merge（通常只影响尾部）。
  shots = mergeShort(shots, words, sampleRate, totalSamples, warnings);

  const cuesByShot = assignCues(shots, drafts, droppedCues);

  const resolved: Shot[] = shots.map((shot, index) => {
    const { cues: _ignored, ...visual } = shot;
    const cues = cuesByShot.get(index);
    return {
      ...visual,
      id: `sh${String(index + 1).padStart(2, "0")}`,
      ...(cues && cues.length > 0 ? { cues } : {}),
      startFrame: 0,
      durationInFrames: 1,
    };
  });

  return { shots: resolved, droppedCues, warnings };
}
