/**
 * 五条恒等式 + 校验器（design §6.3 / T2 §7）。
 *
 * 全部恒等式一次收齐（不是 fail-fast），每条错误都带 jsonPath。
 * 恒等式是硬门槛：任何一条不绿，spec 就不能进渲染队列。
 *
 * 1 `Σ(段样本 + 停顿样本) == 整轨样本`
 * 2 `words` 单调不重叠、首字从 0、末字到结尾
 * 3 `Σ 帧 == round(总毫秒 × fps / 1000)`
 * 4 相邻镜头 `endFrame == next.startFrame`
 * 5 每个镜头起点落在某个字的起始采样点上（且就是它 fromWord 那个字）
 *
 * 额外校验：镜头 0.8–8s、cue 越界、词区间重叠、章节覆盖完整、预算上限。
 */

import type { Chapter, Shot } from "./chapter.js";
import type { IdentityNo, PathSegment, SpecIssue } from "./errors.js";
import { toJsonPath } from "./errors.js";
import {
  LIMITS,
  MAX_DURATION_MS,
  MAX_SEGMENT_CHARS,
  MIN_DURATION_MS,
  SHOT_MAX_MS,
  SHOT_MAX_MS_TALKING_CARD,
  SHOT_MIN_MS,
} from "./limits.js";
import type { Segment, Word } from "./primitives.js";
import type { VideoSpec } from "./spec.js";
import { roundDiv, sampleToFrame } from "./timing.js";

/* ------------------------------------------------------------------ *
 * 机器码
 * ------------------------------------------------------------------ */

export const ISSUE_CODES = {
  /* 恒等式 1：拼接账本 */
  I1_SAMPLE_SUM: "IDENTITY_1_SAMPLE_SUM",
  I1_SEGMENT_CHAIN: "IDENTITY_1_SEGMENT_CHAIN",
  I1_SEGMENT_ORIGIN: "IDENTITY_1_SEGMENT_ORIGIN",
  I1_SEGMENT_TAIL: "IDENTITY_1_SEGMENT_TAIL",
  I1_SEGMENT_LENGTH: "IDENTITY_1_SEGMENT_LENGTH",
  I1_LAST_PAUSE: "IDENTITY_1_LAST_PAUSE",
  /* 恒等式 2：词流 */
  I2_WORD_ORIGIN: "IDENTITY_2_WORD_ORIGIN",
  I2_WORD_TAIL: "IDENTITY_2_WORD_TAIL",
  I2_WORD_OVERLAP: "IDENTITY_2_WORD_OVERLAP",
  I2_WORD_DURATION: "IDENTITY_2_WORD_DURATION",
  I2_WORD_BOUNDS: "IDENTITY_2_WORD_BOUNDS",
  /* 恒等式 3：帧闭合 */
  I3_FRAME_SUM: "IDENTITY_3_FRAME_SUM",
  /* 恒等式 4：镜头无缝 */
  I4_SHOT_ORIGIN: "IDENTITY_4_SHOT_ORIGIN",
  I4_SHOT_GAP: "IDENTITY_4_SHOT_GAP",
  I4_SHOT_DURATION: "IDENTITY_4_SHOT_DURATION",
  /* 恒等式 5：切点落在字上 */
  I5_SHOT_NOT_ON_WORD: "IDENTITY_5_SHOT_NOT_ON_WORD",
  /* 校验器 */
  SHOT_WORD_RANGE: "SHOT_WORD_RANGE",
  SHOT_WORD_COVERAGE: "SHOT_WORD_COVERAGE",
  SHOT_TOO_SHORT: "SHOT_TOO_SHORT",
  SHOT_TOO_LONG: "SHOT_TOO_LONG",
  CUE_OUT_OF_RANGE: "CUE_OUT_OF_RANGE",
  CUE_ORDER: "CUE_ORDER",
  /* Scene 结构校验（时间恒等式之外） */
  SCENE_TEXT_ONLY: "SCENE_TEXT_ONLY",
  SCENE_ATWORD_OUT_OF_RANGE: "SCENE_ATWORD_OUT_OF_RANGE",
  SEGMENT_PAUSE_MISMATCH: "SEGMENT_PAUSE_MISMATCH",
  SEGMENT_WORD_MISSING: "SEGMENT_WORD_MISSING",
  SEGMENT_WORD_TEXT: "SEGMENT_WORD_TEXT",
  SEGMENT_WORD_WINDOW: "SEGMENT_WORD_WINDOW",
  SEGMENT_WORD_UNKNOWN: "SEGMENT_WORD_UNKNOWN",
  SEGMENT_WORD_ORDER: "SEGMENT_WORD_ORDER",
  SEGMENT_TEXT_TOO_LONG: "SEGMENT_TEXT_TOO_LONG",
  SCRIPT_TEXT_MISMATCH: "SCRIPT_TEXT_MISMATCH",
  CHAPTER_ID_DUPLICATE: "CHAPTER_ID_DUPLICATE",
  CHAPTER_ID_ORDER: "CHAPTER_ID_ORDER",
  DUPLICATE_ID: "DUPLICATE_ID",
  SAMPLE_RATE_MISMATCH: "SAMPLE_RATE_MISMATCH",
  DURATION_OUT_OF_RANGE: "DURATION_OUT_OF_RANGE",
  SIZE_ASPECT_UNSUPPORTED: "SIZE_ASPECT_UNSUPPORTED",
  LIMIT_EXCEEDED: "LIMIT_EXCEEDED",
} as const;

export type IssueCode = (typeof ISSUE_CODES)[keyof typeof ISSUE_CODES];

/** 供 README / JSON Schema / 前端展示的恒等式清单。 */
export const INVARIANTS: ReadonlyArray<{
  id: IdentityNo;
  statement: string;
  codes: readonly IssueCode[];
}> = [
  {
    id: 1,
    statement: "Σ(段样本 + 停顿样本) == 整轨样本；段间无缝、末段停顿为 0",
    codes: [
      ISSUE_CODES.I1_SAMPLE_SUM,
      ISSUE_CODES.I1_SEGMENT_CHAIN,
      ISSUE_CODES.I1_SEGMENT_ORIGIN,
      ISSUE_CODES.I1_SEGMENT_TAIL,
      ISSUE_CODES.I1_SEGMENT_LENGTH,
      ISSUE_CODES.I1_LAST_PAUSE,
    ],
  },
  {
    id: 2,
    statement: "words 单调不重叠、首字从 0、末字到整轨结尾",
    codes: [
      ISSUE_CODES.I2_WORD_ORIGIN,
      ISSUE_CODES.I2_WORD_TAIL,
      ISSUE_CODES.I2_WORD_OVERLAP,
      ISSUE_CODES.I2_WORD_DURATION,
      ISSUE_CODES.I2_WORD_BOUNDS,
    ],
  },
  {
    id: 3,
    statement: "Σ 镜头帧 == round(整轨样本 × fps / sampleRate)，按章闭合",
    codes: [ISSUE_CODES.I3_FRAME_SUM],
  },
  {
    id: 4,
    statement: "相邻镜头 endFrame == next.startFrame；首镜从 0 开始",
    codes: [ISSUE_CODES.I4_SHOT_ORIGIN, ISSUE_CODES.I4_SHOT_GAP, ISSUE_CODES.I4_SHOT_DURATION],
  },
  {
    id: 5,
    statement: "每个镜头 startFrame == round(words[fromWord].startSample × fps / sampleRate)",
    codes: [ISSUE_CODES.I5_SHOT_NOT_ON_WORD],
  },
];

/* ------------------------------------------------------------------ *
 * 文本工具
 * ------------------------------------------------------------------ */

/** 标点 / 空白不算「被读出来的字」，对齐与词流只覆盖这些字。 */
const NON_SPOKEN = new Set(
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
    "\"",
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

/** 去掉标点与空白后的「朗读文本」。 */
export function spokenText(text: string): string {
  return [...text].filter((ch) => !NON_SPOKEN.has(ch) && !/\s/u.test(ch)).join("");
}

/* ------------------------------------------------------------------ *
 * 收集
 * ------------------------------------------------------------------ */

type Add = (
  code: IssueCode,
  path: PathSegment[],
  message: string,
  extra?: { identity?: IdentityNo; expected?: number | string; actual?: number | string },
) => void;

export function collectInvariantIssues(spec: VideoSpec): SpecIssue[] {
  const issues: SpecIssue[] = [];
  const add: Add = (code, path, message, extra) => {
    issues.push({
      code,
      message,
      path,
      jsonPath: toJsonPath(path),
      identity: extra?.identity,
      expected: extra?.expected,
      actual: extra?.actual,
    });
  };

  checkSize(spec, add);

  const seenChapterIds = new Map<string, number>();
  let previousChapterNo = 0;
  let totalSegments = 0;
  let totalShots = 0;
  let totalSamples = 0;
  const sampleRates = new Set<number>();

  spec.chapters.forEach((chapter, ci) => {
    const base: PathSegment[] = ["chapters", ci];

    if (seenChapterIds.has(chapter.id)) {
      add(ISSUE_CODES.CHAPTER_ID_DUPLICATE, [...base, "id"], `chapter.id "${chapter.id}" 重复`, {
        expected: "唯一",
        actual: chapter.id,
      });
    }
    seenChapterIds.set(chapter.id, ci);

    const chapterNo = Number(chapter.id.slice(2));
    if (Number.isInteger(chapterNo) && chapterNo <= previousChapterNo) {
      add(ISSUE_CODES.CHAPTER_ID_ORDER, [...base, "id"], `chapter.id 必须按序递增（ch01 → ch02 → …）`, {
        expected: `> ch${String(previousChapterNo).padStart(2, "0")}`,
        actual: chapter.id,
      });
    }
    previousChapterNo = Number.isInteger(chapterNo) ? chapterNo : previousChapterNo;

    sampleRates.add(chapter.measurement.asset.sampleRate);
    totalSegments += chapter.script.segments.length;
    totalShots += chapter.shots.length;
    totalSamples += chapter.measurement.asset.durationSamples;

    checkChapter(chapter, base, spec.size.fps, add);
  });

  if (sampleRates.size > 1) {
    add(
      ISSUE_CODES.SAMPLE_RATE_MISMATCH,
      ["chapters"],
      `所有章节必须同一采样率（成片只有一条时间轴），实际出现 ${[...sampleRates].join(", ")}`,
      { expected: "单一采样率", actual: [...sampleRates].join(",") },
    );
  }

  if (sampleRates.size > 0) {
    const sampleRate = spec.chapters[0]!.measurement.asset.sampleRate;
    const durationMs = roundDiv(totalSamples * 1000, sampleRate);
    if (durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
      add(
        ISSUE_CODES.DURATION_OUT_OF_RANGE,
        ["chapters"],
        `成片时长 ${durationMs}ms 超出 ${MIN_DURATION_MS}–${MAX_DURATION_MS}ms（音频驱动，不许裁剪加速）`,
        { expected: `${MIN_DURATION_MS}–${MAX_DURATION_MS}`, actual: durationMs },
      );
    }
  }

  if (totalSegments > LIMITS.maxSegments) {
    add(ISSUE_CODES.LIMIT_EXCEEDED, ["chapters"], `段数 ${totalSegments} 超过预算 ${LIMITS.maxSegments}`, {
      expected: LIMITS.maxSegments,
      actual: totalSegments,
    });
  }
  if (totalShots > LIMITS.maxShots) {
    add(ISSUE_CODES.LIMIT_EXCEEDED, ["chapters"], `镜头数 ${totalShots} 超过预算 ${LIMITS.maxShots}`, {
      expected: LIMITS.maxShots,
      actual: totalShots,
    });
  }

  return issues;
}

/* ------------------------------------------------------------------ *
 * 尺寸
 * ------------------------------------------------------------------ */

function checkSize(spec: VideoSpec, add: Add): void {
  const { width, height } = spec.size;
  const portrait = width * 16 === height * 9;
  const landscape = width * 9 === height * 16;
  const square = width === height;
  if (!portrait && !landscape && !square) {
    add(
      ISSUE_CODES.SIZE_ASPECT_UNSUPPORTED,
      ["size"],
      `画幅 ${width}×${height} 不是 9:16 / 16:9 / 1:1（v1 画幅矩阵，design §14）`,
      { expected: "9:16 | 16:9 | 1:1", actual: `${width}×${height}` },
    );
  }
}

/* ------------------------------------------------------------------ *
 * 章
 * ------------------------------------------------------------------ */

function checkChapter(chapter: Chapter, base: PathSegment[], fps: number, add: Add): void {
  const segments = chapter.script.segments;
  const words = chapter.measurement.words;
  const shots = chapter.shots;
  const sampleRate = chapter.measurement.asset.sampleRate;
  const durationSamples = chapter.measurement.asset.durationSamples;

  checkScript(chapter, base, add);
  checkSegments(segments, base, sampleRate, durationSamples, add);
  checkWords(words, segments, base, durationSamples, add);
  checkShots(shots, words, base, durationSamples, sampleRate, fps, add);
}

function checkScript(chapter: Chapter, base: PathSegment[], add: Add): void {
  const { text, segments } = chapter.script;
  const joined = segments.map((segment) => segment.text).join("");
  if (joined !== text) {
    add(
      ISSUE_CODES.SCRIPT_TEXT_MISMATCH,
      [...base, "script", "text"],
      "script.text 必须等于 segments 文本按顺序拼接（切句无损，丢字/重字会直接错位）",
      { expected: joined, actual: text },
    );
  }
}

function checkSegments(
  segments: readonly Segment[],
  base: PathSegment[],
  sampleRate: number,
  durationSamples: number,
  add: Add,
): void {
  const seen = new Set<string>();
  let sampleSum = 0;

  segments.forEach((segment, si) => {
    const path: PathSegment[] = [...base, "script", "segments", si];

    if (seen.has(segment.id)) {
      add(ISSUE_CODES.DUPLICATE_ID, [...path, "id"], `segment.id "${segment.id}" 在本章重复`, {
        expected: "唯一",
        actual: segment.id,
      });
    }
    seen.add(segment.id);

    if (segment.endSample <= segment.startSample) {
      add(
        ISSUE_CODES.I1_SEGMENT_LENGTH,
        [...path, "endSample"],
        `段 ${segment.id} 长度必须为正：endSample(${segment.endSample}) 必须大于 startSample(${segment.startSample})`,
        { identity: 1, expected: `> ${segment.startSample}`, actual: segment.endSample },
      );
    }

    if (si === 0) {
      if (segment.startSample !== 0) {
        add(
          ISSUE_CODES.I1_SEGMENT_ORIGIN,
          [...path, "startSample"],
          "第一段必须从 0 采样点开始（拼接账本的起点）",
          { identity: 1, expected: 0, actual: segment.startSample },
        );
      }
    } else {
      const previous = segments[si - 1]!;
      const expectedStart = previous.endSample + previous.pauseSamples;
      if (segment.startSample !== expectedStart) {
        add(
          ISSUE_CODES.I1_SEGMENT_CHAIN,
          [...path, "startSample"],
          `段 ${segment.id} 起点 ${segment.startSample} ≠ 上一段终点 + 停顿 ${expectedStart}（丢样本 / 重样本）`,
          { identity: 1, expected: expectedStart, actual: segment.startSample },
        );
      }
    }

    const expectedPauseSamples = roundDiv(segment.pauseAfterMs * sampleRate, 1000);
    if (segment.pauseSamples !== expectedPauseSamples) {
      add(
        ISSUE_CODES.SEGMENT_PAUSE_MISMATCH,
        [...path, "pauseSamples"],
        `段 ${segment.id} 的 pauseSamples(${segment.pauseSamples}) ≠ pauseAfterMs→采样点(${expectedPauseSamples})`,
        { expected: expectedPauseSamples, actual: segment.pauseSamples },
      );
    }

    const spokenChars = spokenText(segment.text).length;
    if (spokenChars > MAX_SEGMENT_CHARS) {
      add(
        ISSUE_CODES.SEGMENT_TEXT_TOO_LONG,
        [...path, "text"],
        `段 ${segment.id} 有 ${spokenChars} 个朗读字数，超过 ${MAX_SEGMENT_CHARS} 字硬上限（切句器应提前断）`,
        { expected: `<= ${MAX_SEGMENT_CHARS}`, actual: spokenChars },
      );
    }

    sampleSum += segment.endSample - segment.startSample + segment.pauseSamples;
  });

  const lastIndex = segments.length - 1;
  const last = segments[lastIndex]!;
  const lastPath: PathSegment[] = [...base, "script", "segments", lastIndex];

  if (last.pauseSamples !== 0) {
    add(
      ISSUE_CODES.I1_LAST_PAUSE,
      [...lastPath, "pauseSamples"],
      `最后一段的停顿必须为 0（否则整轨会多出一段静音），实际 ${last.pauseSamples}`,
      { identity: 1, expected: 0, actual: last.pauseSamples },
    );
  }

  if (last.endSample !== durationSamples) {
    add(
      ISSUE_CODES.I1_SEGMENT_TAIL,
      [...lastPath, "endSample"],
      `最后一段终点 ${last.endSample} ≠ 整轨样本 ${durationSamples}（音频被截断或多出尾巴）`,
      { identity: 1, expected: durationSamples, actual: last.endSample },
    );
  }

  if (sampleSum !== durationSamples) {
    add(
      ISSUE_CODES.I1_SAMPLE_SUM,
      [...base, "measurement", "asset", "durationSamples"],
      `Σ(段样本 + 停顿样本) = ${sampleSum} ≠ 整轨样本 ${durationSamples}（拼接没丢没重才算闭合）`,
      { identity: 1, expected: durationSamples, actual: sampleSum },
    );
  }
}

function checkWords(
  words: readonly Word[],
  segments: readonly Segment[],
  base: PathSegment[],
  durationSamples: number,
  add: Add,
): void {
  const wordsPath: PathSegment[] = [...base, "measurement", "words"];

  words.forEach((word, wi) => {
    const path: PathSegment[] = [...wordsPath, wi];

    if (word.endSample <= word.startSample) {
      add(
        ISSUE_CODES.I2_WORD_DURATION,
        [...path, "endSample"],
        `字 "${word.t}" 时长必须为正：startSample(${word.startSample}) < endSample(${word.endSample})`,
        { identity: 2, expected: `> ${word.startSample}`, actual: word.endSample },
      );
    }

    if (word.endSample > durationSamples) {
      add(
        ISSUE_CODES.I2_WORD_BOUNDS,
        [...path, "endSample"],
        `字 "${word.t}" 超出整轨范围：endSample(${word.endSample}) > ${durationSamples}`,
        { identity: 2, expected: `<= ${durationSamples}`, actual: word.endSample },
      );
    }

    if (wi === 0) {
      if (word.startSample !== 0) {
        add(
          ISSUE_CODES.I2_WORD_ORIGIN,
          [...path, "startSample"],
          `首字必须从 0 采样点开始，实际 ${word.startSample}`,
          { identity: 2, expected: 0, actual: word.startSample },
        );
      }
    } else {
      const previous = words[wi - 1]!;
      if (word.startSample < previous.endSample) {
        add(
          ISSUE_CODES.I2_WORD_OVERLAP,
          [...path, "startSample"],
          `字 "${word.t}" 与上一个字重叠：start ${word.startSample} < 上一个 end ${previous.endSample}（词流必须单调不重叠）`,
          { identity: 2, expected: `>= ${previous.endSample}`, actual: word.startSample },
        );
      }
    }
  });

  const lastIndex = words.length - 1;
  const last = words[lastIndex]!;
  if (last.endSample !== durationSamples) {
    add(
      ISSUE_CODES.I2_WORD_TAIL,
      [...wordsPath, lastIndex, "endSample"],
      `末字必须到整轨结尾：endSample(${last.endSample}) ≠ 整轨样本(${durationSamples})`,
      { identity: 2, expected: durationSamples, actual: last.endSample },
    );
  }

  /* 章节覆盖完整：每个段都有词，且词的文本 = 段的朗读文本 */
  const segmentIndex = new Map<string, number>();
  segments.forEach((segment, si) => {
    if (!segmentIndex.has(segment.id)) segmentIndex.set(segment.id, si);
  });

  const wordsBySegment = new Map<string, Word[]>();
  words.forEach((word) => {
    const bucket = wordsBySegment.get(word.segId);
    if (bucket === undefined) wordsBySegment.set(word.segId, [word]);
    else bucket.push(word);
  });

  for (const segmentId of wordsBySegment.keys()) {
    if (!segmentIndex.has(segmentId)) {
      const firstIndex = words.findIndex((word) => word.segId === segmentId);
      add(
        ISSUE_CODES.SEGMENT_WORD_UNKNOWN,
        [...wordsPath, firstIndex, "segId"],
        `词流引用了不存在的段 "${segmentId}"（words[].segId 必须指向本章 segments）`,
        { expected: "已存在的 segment.id", actual: segmentId },
      );
    }
  }

  let previousSegmentIndex = -1;
  words.forEach((word, wi) => {
    const index = segmentIndex.get(word.segId);
    if (index === undefined) return;
    if (index < previousSegmentIndex) {
      add(
        ISSUE_CODES.SEGMENT_WORD_ORDER,
        [...wordsPath, wi, "segId"],
        `词流的段顺序必须与 segments 一致（"${word.segId}" 出现在更早的段之后）`,
        { expected: `>= segment[${previousSegmentIndex}]`, actual: segmentIndex.get(word.segId) },
      );
    }
    previousSegmentIndex = Math.max(previousSegmentIndex, index);
  });

  segments.forEach((segment, si) => {
    const path: PathSegment[] = [...base, "script", "segments", si];
    const segmentWords = wordsBySegment.get(segment.id) ?? [];

    if (segmentWords.length === 0) {
      add(ISSUE_CODES.SEGMENT_WORD_MISSING, [...path, "id"], `段 ${segment.id} 没有任何词（对齐缺失）`, {
        expected: ">= 1 个词",
        actual: 0,
      });
      return;
    }

    const expectedText = spokenText(segment.text);
    const actualText = segmentWords.map((word) => word.t).join("");
    if (actualText !== expectedText) {
      add(
        ISSUE_CODES.SEGMENT_WORD_TEXT,
        [...path, "text"],
        `段 ${segment.id} 的词流文本与朗读文本不一致（切句丢字/重字，字幕会跳字）`,
        { expected: expectedText, actual: actualText },
      );
    }

    segmentWords.forEach((word) => {
      if (word.startSample < segment.startSample || word.endSample > segment.endSample) {
        const wi = words.indexOf(word);
        add(
          ISSUE_CODES.SEGMENT_WORD_WINDOW,
          [...wordsPath, wi, "startSample"],
          `字 "${word.t}" 不在所属段 ${segment.id} 的窗口 [${segment.startSample}, ${segment.endSample}) 内`,
          {
            expected: `[${segment.startSample}, ${segment.endSample}]`,
            actual: `[${word.startSample}, ${word.endSample}]`,
          },
        );
      }
    });
  });
}

function checkScene(shot: Shot, base: PathSegment[], add: Add): void {
  const scene = shot.scene;
  if (scene === undefined) return;

  const scenePath: PathSegment[] = [...base, "scene"];

  /* 纯文字 0 容忍：结构层只要求至少 1 个非文字层；面积 ≥6% 由 Agent / Render / Verify 执行。 */
  if (!scene.layers.some((layer) => layer.kind !== "text")) {
    add(
      ISSUE_CODES.SCENE_TEXT_ONLY,
      [...scenePath, "layers"],
      `镜头 ${shot.id} 的 scene 只有 text 图层（纯文字 0 容忍，至少需要 1 个 shape / icon / chart / image）`,
      { expected: ">= 1 个非文字层", actual: scene.layers.length },
    );
  }

  /* scene 内只允许 atWord；越界（不在本镜词区间）直接失败。 */
  const rangeOk = shot.fromWord >= 0 && shot.fromWord <= shot.toWord;
  if (!rangeOk) return;

  scene.layers.forEach((layer, li) => {
    const motion = layer.motion;
    const checkAtWord = (atWord: number | undefined, tail: readonly PathSegment[]): void => {
      if (atWord === undefined) return;
      if (atWord < shot.fromWord || atWord > shot.toWord) {
        add(
          ISSUE_CODES.SCENE_ATWORD_OUT_OF_RANGE,
          [...scenePath, "layers", li, ...tail],
          `scene 图层 ${layer.id} 的 atWord(${atWord}) 越界：必须落在本镜 [${shot.fromWord}, ${shot.toWord}] 内`,
          { expected: `[${shot.fromWord}, ${shot.toWord}]`, actual: atWord },
        );
      }
    };

    checkAtWord(motion.atWord, ["motion", "atWord"]);
    checkAtWord(motion.emphasis?.atWord, ["motion", "emphasis", "atWord"]);
  });
}

function checkShots(
  shots: readonly Shot[],
  words: readonly Word[],
  base: PathSegment[],
  durationSamples: number,
  sampleRate: number,
  fps: number,
  add: Add,
): void {
  const totalFrames = sampleToFrame(durationSamples, sampleRate, fps);
  const seenShotIds = new Set<string>();
  let frameSum = 0;

  shots.forEach((shot, si) => {
    const path: PathSegment[] = [...base, "shots", si];

    if (seenShotIds.has(shot.id)) {
      add(ISSUE_CODES.DUPLICATE_ID, [...path, "id"], `shot.id "${shot.id}" 在本章重复`, {
        expected: "唯一",
        actual: shot.id,
      });
    }
    seenShotIds.add(shot.id);

    checkScene(shot, path, add);

    if (shot.durationInFrames < 1) {
      add(ISSUE_CODES.I4_SHOT_DURATION, [...path, "durationInFrames"], "镜头时长必须 ≥1 帧", {
        identity: 4,
        expected: ">= 1",
        actual: shot.durationInFrames,
      });
    }
    frameSum += shot.durationInFrames;

    if (si === 0) {
      if (shot.startFrame !== 0) {
        add(
          ISSUE_CODES.I4_SHOT_ORIGIN,
          [...path, "startFrame"],
          `首镜必须从第 0 帧开始，实际 ${shot.startFrame}`,
          { identity: 4, expected: 0, actual: shot.startFrame },
        );
      }
    } else {
      const previous = shots[si - 1]!;
      const expectedStart = previous.startFrame + previous.durationInFrames;
      if (shot.startFrame !== expectedStart) {
        add(
          ISSUE_CODES.I4_SHOT_GAP,
          [...path, "startFrame"],
          `镜头 ${shot.id} 起点 ${shot.startFrame} ≠ 上一镜终点 ${expectedStart}（帧级空档或重叠）`,
          { identity: 4, expected: expectedStart, actual: shot.startFrame },
        );
      }
    }

    /* 词区间合法才能检查恒等式 5 */
    const rangeOk = shot.fromWord >= 0 && shot.toWord < words.length && shot.fromWord <= shot.toWord;
    if (!rangeOk) {
      add(
        ISSUE_CODES.SHOT_WORD_RANGE,
        [...path, "fromWord"],
        `镜头 ${shot.id} 的词区间 [${shot.fromWord}, ${shot.toWord}] 越界（本章共 ${words.length} 个字）`,
        { expected: `[0, ${words.length - 1}]`, actual: `[${shot.fromWord}, ${shot.toWord}]` },
      );
    } else {
      const expectedStart = sampleToFrame(words[shot.fromWord]!.startSample, sampleRate, fps);
      if (shot.startFrame !== expectedStart) {
        add(
          ISSUE_CODES.I5_SHOT_NOT_ON_WORD,
          [...path, "startFrame"],
          `镜头 ${shot.id} 起点 ${shot.startFrame} 没有落在 fromWord(${shot.fromWord}) 那个字的起始帧 ${expectedStart} 上`,
          { identity: 5, expected: expectedStart, actual: shot.startFrame },
        );
      }
    }

    /* 章节覆盖完整：镜头词区间首尾相接、覆盖全部字 */
    if (si === 0) {
      if (shot.fromWord !== 0) {
        add(
          ISSUE_CODES.SHOT_WORD_COVERAGE,
          [...path, "fromWord"],
          `首镜必须从第 0 个字开始，实际 ${shot.fromWord}`,
          { expected: 0, actual: shot.fromWord },
        );
      }
    } else {
      const previous = shots[si - 1]!;
      if (shot.fromWord !== previous.toWord + 1) {
        add(
          ISSUE_CODES.SHOT_WORD_COVERAGE,
          [...path, "fromWord"],
          `镜头 ${shot.id} 的 fromWord(${shot.fromWord}) 必须紧接上一镜 toWord(${previous.toWord}) + 1（不许漏字）`,
          { expected: previous.toWord + 1, actual: shot.fromWord },
        );
      }
    }

    /* 镜头 0.8–8s；口播卡点放宽到 12s（整数比较，不引入浮点秒） */
    const maxMs = shot.recipe === "talking-card" ? SHOT_MAX_MS_TALKING_CARD : SHOT_MAX_MS;
    const durationMsNumerator = shot.durationInFrames * 1000;
    if (durationMsNumerator < SHOT_MIN_MS * fps) {
      add(
        ISSUE_CODES.SHOT_TOO_SHORT,
        [...path, "durationInFrames"],
        `镜头 ${shot.id} 只有 ${shot.durationInFrames} 帧，短于 ${SHOT_MIN_MS}ms 下限`,
        { expected: `>= ${SHOT_MIN_MS}ms`, actual: `${shot.durationInFrames} frames` },
      );
    }
    if (durationMsNumerator > maxMs * fps) {
      add(
        ISSUE_CODES.SHOT_TOO_LONG,
        [...path, "durationInFrames"],
        `镜头 ${shot.id} 有 ${shot.durationInFrames} 帧，超过 ${maxMs}ms 上限`,
        { expected: `<= ${maxMs}ms`, actual: `${shot.durationInFrames} frames` },
      );
    }

    /* cue 越界与顺序 */
    shot.cues?.forEach((cue, qi) => {
      if (cue.atWord < shot.fromWord || cue.atWord > shot.toWord) {
        add(
          ISSUE_CODES.CUE_OUT_OF_RANGE,
          [...path, "cues", qi, "atWord"],
          `cue.atWord(${cue.atWord}) 越界：必须落在本镜 [${shot.fromWord}, ${shot.toWord}] 内`,
          { expected: `[${shot.fromWord}, ${shot.toWord}]`, actual: cue.atWord },
        );
      }
      if (qi > 0) {
        const previousCue = shot.cues![qi - 1]!;
        if (cue.atWord < previousCue.atWord) {
          add(
            ISSUE_CODES.CUE_ORDER,
            [...path, "cues", qi, "atWord"],
            `cue 必须按 atWord 非递减排列（${previousCue.atWord} → ${cue.atWord}）`,
            { expected: `>= ${previousCue.atWord}`, actual: cue.atWord },
          );
        }
      }
    });
  });

  if (frameSum !== totalFrames) {
    add(
      ISSUE_CODES.I3_FRAME_SUM,
      [...base, "shots"],
      `Σ镜头帧 = ${frameSum} ≠ round(整轨样本 ${durationSamples} × ${fps} / ${sampleRate}) = ${totalFrames}（帧级不闭合）`,
      { identity: 3, expected: totalFrames, actual: frameSum },
    );
  }

  const lastIndex = shots.length - 1;
  const lastShot = shots[lastIndex]!;
  if (lastShot.toWord !== words.length - 1) {
    add(
      ISSUE_CODES.SHOT_WORD_COVERAGE,
      [...base, "shots", lastIndex, "toWord"],
      `末镜必须覆盖到最后一个字：toWord(${lastShot.toWord}) ≠ ${words.length - 1}`,
      { expected: words.length - 1, actual: lastShot.toWord },
    );
  }
}
