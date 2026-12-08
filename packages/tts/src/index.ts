/**
 * `@video/tts` 唯一出口。
 *
 * 只做 TTS 的确定性部分：切句、停顿、拼接记账、裁剪、缓存键。
 * 不发 HTTP、不调 GPT-SoVITS、不做对齐、不写 spec。
 */

export type { PauseKind, Segment, Word } from "@video/spec";

export {
  PAUSE_TABLE,
  PAUSE_TABLE_VERSION,
  PAUSE_PUNCTUATIONS,
  isPauseKind,
  pauseMsFor,
  pauseSamplesFor,
  pauseTableFingerprint,
  type PauseTable,
} from "./pause-table.js";

export {
  MAX_SPOKEN_CHARS,
  MIN_SOFT_CHUNK_SPOKEN_CHARS,
  isSoftSplit,
  splitText,
  assertLosslessSplit,
  type SplitSegment,
} from "./splitter.js";

export {
  concatSegments,
  formatSegmentId,
  sumSegmentSamples,
  type ConcatInput,
  type ConcatOptions,
  type ConcatResult,
} from "./concat.js";

export {
  DEFAULT_TRIM_POLICY,
  TRIM_POLICY_VERSION,
  measureResidualSilence,
  resolveTrimPolicy,
  trimSilence,
  type ResidualSilence,
  type ResolvedTrimPolicy,
  type TrimPolicy,
  type TrimResult,
} from "./trim.js";

export {
  ASSET_KEY_VERSION,
  CHAPTER_KEY_VERSION,
  SEGMENT_KEY_VERSION,
  assetKey,
  chapterKey,
  segmentKey,
  type AssetKeyFormat,
  type ChapterKeyOptions,
  type SegmentKeyInput,
} from "./cache.js";

export * from "./runtime/index.js";
