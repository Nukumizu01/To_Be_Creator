/**
 * 一条 chapter 的 TTS 管线：split → synth → trim → concat。
 *
 * 输出 exactly 四件东西（外加排障字段）：
 * `{ wavPath, segments, durationSamples, pcm }` —— `segments` 已是 spec.Segment[]，
 * 采样点由 `concatSegments()` 记账，调用方直接写进 chapter.script.segments。
 *
 * 缓存：
 * - `segmentKey(text, voiceVersion, params, trimPolicy)` → `segments/<rate>/<hash>.wav`
 * - `chapterKey(segmentKeys)` → `chapters/<rate>/<hash>.wav` + `<hash>.json`（账本）
 *
 * “只跑 dirty”是硬要求：先查章缓存，命中直接返回、**0 次 HTTP**；
 * 章未命中再逐段查，只有缺失/损坏的段才进 GPU。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { LIMITS, roundDiv, type AssetId, type Segment } from "@video/spec";

import { assertLosslessSplit, isSoftSplit, splitText } from "../splitter.js";
import { chapterKey, segmentKey } from "../cache.js";
import { concatSegments, sumSegmentSamples } from "../concat.js";
import {
  measureResidualSilence,
  resolveTrimPolicy,
  trimSilence,
  type ResolvedTrimPolicy,
  type TrimPolicy,
} from "../trim.js";
import { GsvError, TtsRuntimeError } from "./errors.js";
import { isEmotion, type Emotion } from "./emotion.js";
import type { GsvClient, GsvSynthResult, SynthVoice } from "./gsv.js";
import { cacheParamsOf, resolveBaseParams, type GsvBaseParams } from "./params.js";
import { withGpuLock } from "./lock.js";
import { parseWav, writeWav } from "./wav.js";

/**
 * chapter 账本版本。
 * v2：软切接缝改为「最小总静音」计算，旧账本/音频必须失效重建。
 */
export const CHAPTER_MANIFEST_VERSION = "tts-chapter-manifest.v2";

/**
 * chapter 级的 trim 策略：GPT-SoVITS 每段开头常带 ~1s 低能量静音，
 * 默认 300ms 封顶不够，会把“停顿太长”留给听众。
 * 低层 `DEFAULT_TRIM_POLICY` 保持保守；这里只给 TTS 管线用更紧的口径。
 */
export const DEFAULT_CHAPTER_TRIM_POLICY: TrimPolicy = Object.freeze({
  relativeThresholdPermille: 40,
  padMs: 30,
  maxHeadTrimMs: 1_000,
  maxTailTrimMs: 300,
  maxInternalPauseMs: 250,
  minInternalPauseMs: 250,
});

/** 截断兜底：base seed 失败后最多再试 +1 / +2 两个 seed。 */
export const TRUNCATION_SEED_ATTEMPTS = 3;

/** 软切接缝的最小总静音：模型没停够时补到这个值，够了就不补。 */
export const SOFT_SPLIT_MIN_PAUSE_MS = 200;

export interface ChapterSynthesisInput {
  /** 章 id（ch01…），只用于日志与文件名提示，不进缓存键。 */
  readonly chapterId: string;
  readonly text: string;
  readonly voice: SynthVoice;
  /** 缺省取 client.expectedSampleRate，保证与合成结果一致。 */
  readonly sampleRate?: number;
  /** 覆盖 base params 里的 seed；`params.seed` 优先级更低。 */
  readonly seed?: number;
  readonly trimPolicy?: TrimPolicy | ResolvedTrimPolicy;
  readonly params?: Partial<GsvBaseParams>;
  /**
   * 情绪 → 该参考音的 SynthVoice（`refVoicesOf()` 的产物）。
   * 不传时所有段都用 `voice`，保持旧行为。
   */
  readonly voiceRefs?: Partial<Record<Emotion, SynthVoice>>;
  /** 按段选参考音；返回 undefined 时用 `defaultEmotion`。 */
  readonly emotionFor?: (text: string, index: number) => Emotion | undefined;
  /** `emotionFor` 返回 undefined 时的兜底；缺省 `neutral`。 */
  readonly defaultEmotion?: Emotion;
}

export type PipelineProgress =
  | { readonly type: "chapter-cache-hit"; readonly chapterKey: AssetId }
  | { readonly type: "segment-cache-hit"; readonly index: number; readonly segmentKey: AssetId }
  | { readonly type: "segment-start"; readonly index: number; readonly segmentKey: AssetId }
  | {
      readonly type: "segment-done";
      readonly index: number;
      readonly segmentKey: AssetId;
      readonly level: number;
      readonly httpCalls: number;
      /** 实际生成用的 seed；截断兜底时可能 ≠ base seed。 */
      readonly seed: number;
      /** 本段句内长静音被压缩的段数。 */
      readonly compressedPauses: number;
      /** 本段句内压缩删掉的样本数。 */
      readonly removedPauseSamples: number;
    };

export interface ChapterSynthesisOptions {
  readonly client: GsvClient;
  readonly cacheDir: string;
  /** 默认 `<cacheDir>/gpu.lock`；与渲染共用同一路径即可实现“TTS 与渲染不并发”。 */
  readonly lockPath?: string;
  readonly lockTimeoutMs?: number;
  /** 测试可关；生产默认开。 */
  readonly useGpuLock?: boolean;
  readonly now?: () => number;
  readonly onProgress?: (event: PipelineProgress) => void;
}

export interface ChapterSynthesisResult {
  readonly wavPath: string;
  readonly segments: Segment[];
  readonly durationSamples: number;
  readonly pcm: Int16Array;
  readonly sampleRate: number;
  readonly chapterKey: AssetId;
  readonly segmentKeys: readonly AssetId[];
  /** 本次真正进 GPU 的段 id（s001…）。 */
  readonly dirtySegmentIds: readonly string[];
  readonly synthCalls: number;
  readonly segmentCacheHits: number;
  /** 本次实际收到的 fragment 总数；每个响应都已断言为 1 fragment。 */
  readonly fragmentCount: number;
  readonly httpCalls: number;
  /** 仅本次真正发出的合成请求墙钟总和（含重试），不是纯 GPU 内核时间。 */
  readonly synthElapsedMs: number;
  readonly elapsedMs: number;
  readonly levelCounts: Readonly<Record<string, number>>;
  /** 与 `segments` 一一对应的参考音情绪。 */
  readonly refIds: readonly Emotion[];
}

interface ChapterManifest {
  readonly v: string;
  readonly chapterKey: AssetId;
  readonly chapterId: string;
  readonly sampleRate: number;
  readonly durationSamples: number;
  readonly segments: Segment[];
  readonly segmentKeys: AssetId[];
  /** 与 segments 一一对应；旧 manifest 可能没有这个字段。 */
  readonly refIds?: readonly Emotion[];
  /** 软切接缝最小总静音；改这个值必须让旧账本失效。 */
  readonly softSplitMinPauseMs?: number;
  readonly createdAt: string;
  readonly lastRun: {
    readonly synthCalls: number;
    readonly segmentCacheHits: number;
  };
}

function hashFilePart(key: AssetId): string {
  return key.slice("sha256:".length);
}

function segmentWavPath(cacheDir: string, key: AssetId, sampleRate: number): string {
  return path.join(cacheDir, "segments", String(sampleRate), `${hashFilePart(key)}.wav`);
}

function chapterWavPath(cacheDir: string, key: AssetId, sampleRate: number): string {
  return path.join(cacheDir, "chapters", String(sampleRate), `${hashFilePart(key)}.wav`);
}

function chapterManifestPath(cacheDir: string, key: AssetId, sampleRate: number): string {
  return path.join(cacheDir, "chapters", String(sampleRate), `${hashFilePart(key)}.json`);
}

function readSegmentCache(
  cacheDir: string,
  key: AssetId,
  sampleRate: number,
): Int16Array | null {
  const filePath = segmentWavPath(cacheDir, key, sampleRate);
  if (!existsSync(filePath)) return null;
  try {
    const wav = parseWav(readFileSync(filePath));
    if (wav.sampleRate !== sampleRate || wav.pcm.length === 0) return null;
    return wav.pcm;
  } catch {
    // 半截文件/旧格式：当成 miss 重新合成，不在这里删别人的文件。
    return null;
  }
}

function readChapterCache(
  cacheDir: string,
  key: AssetId,
  expected: {
    readonly chapterId: string;
    readonly texts: readonly string[];
    readonly segmentKeys: readonly AssetId[];
    readonly sampleRate: number;
    readonly refIds: readonly Emotion[];
    readonly softSplitMinPauseMs: number;
  },
): { readonly pcm: Int16Array; readonly manifest: ChapterManifest } | null {
  const wavPath = chapterWavPath(cacheDir, key, expected.sampleRate);
  const manifestPath = chapterManifestPath(cacheDir, key, expected.sampleRate);
  if (!existsSync(wavPath) || !existsSync(manifestPath)) return null;

  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ChapterManifest;
    const wav = parseWav(readFileSync(wavPath));

    if (manifest.v !== CHAPTER_MANIFEST_VERSION) return null;
    if (manifest.chapterKey !== key) return null;
    if (manifest.chapterId !== expected.chapterId) return null;
    if (manifest.sampleRate !== expected.sampleRate || wav.sampleRate !== expected.sampleRate) {
      return null;
    }
    if (manifest.segmentKeys.length !== expected.segmentKeys.length) return null;
    if (manifest.segmentKeys.some((item, index) => item !== expected.segmentKeys[index])) {
      return null;
    }
    if (manifest.segments.length !== expected.texts.length) return null;
    if (manifest.segments.some((segment, index) => segment.text !== expected.texts[index])) {
      return null;
    }
    if (manifest.refIds !== undefined) {
      if (!Array.isArray(manifest.refIds)) return null;
      if (manifest.refIds.length !== expected.refIds.length) return null;
      if (manifest.refIds.some((emotion, index) => emotion !== expected.refIds[index])) {
        return null;
      }
    }
    if (manifest.softSplitMinPauseMs !== expected.softSplitMinPauseMs) return null;
    if (manifest.durationSamples !== wav.pcm.length) return null;
    if (manifest.durationSamples !== sumSegmentSamples(manifest.segments)) return null;

    return { pcm: wav.pcm, manifest };
  } catch {
    return null;
  }
}

/** 章音频的内容寻址路径；落盘之后即可交给对齐器。 */
export function chapterAudioPath(cacheDir: string, key: AssetId, sampleRate: number): string {
  return chapterWavPath(cacheDir, key, sampleRate);
}

/**
 * 合成一章。空文本、超 400 段、采样率不一致都会在进 GPU 前报错。
 */
export async function synthesizeChapter(
  input: ChapterSynthesisInput,
  options: ChapterSynthesisOptions,
): Promise<ChapterSynthesisResult> {
  if (typeof input.text !== "string" || input.text.length === 0) {
    throw new TtsRuntimeError("PIPELINE_EMPTY_TEXT", "chapter.text 不能为空", {
      chapterId: input.chapterId,
    });
  }

  const now = options.now ?? Date.now;
  const startedAt = now();
  const sampleRate = input.sampleRate ?? options.client.expectedSampleRate;
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError(`sampleRate 必须是 8000–192000 的整数，实际 ${String(sampleRate)}`);
  }

  const splitSegments = splitText(input.text);
  if (splitSegments.length === 0) {
    throw new TtsRuntimeError("PIPELINE_EMPTY_TEXT", "切句结果为空", {
      chapterId: input.chapterId,
    });
  }
  if (splitSegments.length > LIMITS.maxSegments) {
    throw new RangeError(
      `段数 ${splitSegments.length} 超过上限 ${LIMITS.maxSegments}（一章不应超过 400 段）`,
    );
  }
  assertLosslessSplit(input.text, splitSegments);

  const seed = input.seed ?? input.params?.seed ?? 20261129;
  const baseParams = resolveBaseParams({ ...input.params, seed });
  const trimPolicy = resolveTrimPolicy({
    ...DEFAULT_CHAPTER_TRIM_POLICY,
    ...input.trimPolicy,
  });
  const cacheParams = cacheParamsOf(baseParams);

  const refIds = splitSegments.map((segment, index) => {
    const planned = input.emotionFor?.(segment.text, index);
    const emotion = planned ?? input.defaultEmotion ?? "neutral";
    if (!isEmotion(emotion)) {
      throw new TtsRuntimeError(
        "PIPELINE_REF_MISSING",
        `第 ${index} 段的 emotion 不是已知值：${String(emotion)}`,
        { chapterId: input.chapterId, index, emotion },
      );
    }
    return emotion;
  });

  const voices = refIds.map((emotion, index) => {
    if (input.voiceRefs === undefined) return input.voice;
    const voice = input.voiceRefs[emotion];
    if (voice === undefined) {
      throw new TtsRuntimeError(
        "PIPELINE_REF_MISSING",
        `emotion=${emotion} 没有对应参考音（第 ${index} 段）`,
        {
          chapterId: input.chapterId,
          index,
          emotion,
          available: Object.keys(input.voiceRefs),
        },
      );
    }
    return voice;
  });

  const segmentKeys = splitSegments.map((segment, index) =>
    segmentKey({
      text: segment.text,
      voiceVersion: voices[index]!.voiceVersion,
      params: cacheParams,
      trimPolicy,
    }),
  );
  const chapterCacheKey = chapterKey(segmentKeys);
  const texts = splitSegments.map((segment) => segment.text);
  const callsAtStart = options.client.httpCalls;

  const cachedChapter = readChapterCache(options.cacheDir, chapterCacheKey, {
    chapterId: input.chapterId,
    texts,
    segmentKeys,
    sampleRate,
    refIds,
    softSplitMinPauseMs: SOFT_SPLIT_MIN_PAUSE_MS,
  });
  if (cachedChapter !== null) {
    options.onProgress?.({ type: "chapter-cache-hit", chapterKey: chapterCacheKey });
    return {
      wavPath: chapterWavPath(options.cacheDir, chapterCacheKey, sampleRate),
      segments: cachedChapter.manifest.segments,
      durationSamples: cachedChapter.pcm.length,
      pcm: cachedChapter.pcm,
      sampleRate,
      chapterKey: chapterCacheKey,
      segmentKeys,
      dirtySegmentIds: [],
      synthCalls: 0,
      segmentCacheHits: splitSegments.length,
      fragmentCount: 0,
      httpCalls: options.client.httpCalls - callsAtStart,
      synthElapsedMs: 0,
      elapsedMs: Math.round(now() - startedAt),
      levelCounts: {},
      refIds: cachedChapter.manifest.refIds ?? refIds,
    };
  }

  const pcmByIndex: Array<Int16Array | null> = new Array(splitSegments.length).fill(null);
  const indicesByKey = new Map<AssetId, number[]>();
  for (let index = 0; index < segmentKeys.length; index += 1) {
    const key = segmentKeys[index]!;
    const list = indicesByKey.get(key);
    if (list === undefined) indicesByKey.set(key, [index]);
    else list.push(index);
  }

  const dirtyKeys: AssetId[] = [];
  for (const key of indicesByKey.keys()) {
    const indices = indicesByKey.get(key)!;
    const cached = readSegmentCache(options.cacheDir, key, sampleRate);
    if (cached !== null) {
      for (const index of indices) {
        pcmByIndex[index] = cached;
        options.onProgress?.({ type: "segment-cache-hit", index, segmentKey: key });
      }
    } else {
      dirtyKeys.push(key);
    }
  }

  const levelCounts: Record<string, number> = {};
  const dirtyIndices = dirtyKeys
    .flatMap((key) => indicesByKey.get(key)!)
    .sort((a, b) => a - b);
  let synthElapsedMs = 0;
  let fragmentCount = 0;

  const synthesizeDirty = async (): Promise<void> => {
    const synthesizeWithSeedFallback = async (
      text: string,
      voice: SynthVoice,
      params: GsvBaseParams,
    ): Promise<GsvSynthResult> => {
      let lastError: unknown;
      for (let attempt = 0; attempt < TRUNCATION_SEED_ATTEMPTS; attempt += 1) {
        const attemptParams =
          attempt === 0
            ? params
            : resolveBaseParams({ ...params, seed: params.seed + attempt });
        try {
          return await options.client.synthesize({ text, voice, params: attemptParams });
        } catch (error) {
          if (
            error instanceof GsvError &&
            error.code === "GSV_TRUNCATED" &&
            attempt + 1 < TRUNCATION_SEED_ATTEMPTS
          ) {
            lastError = error;
            continue;
          }
          throw error;
        }
      }
      throw lastError instanceof Error ? lastError : new Error("截断兜底重试失败");
    };

    for (const key of dirtyKeys) {
      const indices = indicesByKey.get(key)!;
      const index = indices[0]!;
      const segment = splitSegments[index]!;
      options.onProgress?.({ type: "segment-start", index, segmentKey: key });

      const synth = await synthesizeWithSeedFallback(
        segment.text,
        voices[index]!,
        baseParams,
      );
      if (synth.sampleRate !== sampleRate) {
        throw new TtsRuntimeError(
          "PIPELINE_SAMPLE_RATE_MISMATCH",
          `段 ${segment.text} 合成采样率 ${synth.sampleRate} 与本章 ${sampleRate} 不一致`,
          { chapterId: input.chapterId, index },
        );
      }

      const segmentTrimPolicy = isSoftSplit(segment)
        ? { ...trimPolicy, maxTailTrimMs: 0 }
        : trimPolicy;
      // 省略号/破折号保留更长的戏剧停顿；0 表示用户显式关闭句内压缩。
      const effectiveTrimPolicy =
        segmentTrimPolicy.maxInternalPauseMs > 0 && /……|——/.test(segment.text)
          ? {
              ...segmentTrimPolicy,
              maxInternalPauseMs: Math.max(segmentTrimPolicy.maxInternalPauseMs, 600),
            }
          : segmentTrimPolicy;
      const trimmed = trimSilence(synth.pcm, sampleRate, effectiveTrimPolicy);
      if (trimmed.samples.length === 0) {
        throw new TtsRuntimeError("PIPELINE_EMPTY_SEGMENT", `段 ${segment.text} 裁剪后为空`, {
          chapterId: input.chapterId,
          index,
        });
      }

      writeWav(segmentWavPath(options.cacheDir, key, sampleRate), trimmed.samples, sampleRate);
      // 同一章里重复的句子共用同一段缓存音频（内容寻址），不重复进 GPU。
      for (const target of indices) pcmByIndex[target] = trimmed.samples;

      const levelKey = String(synth.level);
      levelCounts[levelKey] = (levelCounts[levelKey] ?? 0) + 1;
      synthElapsedMs += synth.elapsedMs;
      fragmentCount += synth.fragmentCount;
      options.onProgress?.({
        type: "segment-done",
        index,
        segmentKey: key,
        level: synth.level,
        httpCalls: synth.httpCalls,
        seed: synth.params.seed,
        compressedPauses: trimmed.internalPausesCompressed,
        removedPauseSamples: trimmed.internalSamplesRemoved,
      });
    }
  };

  if (dirtyKeys.length > 0) {
    if (options.useGpuLock ?? true) {
      await withGpuLock(
        {
          lockPath: options.lockPath ?? path.join(options.cacheDir, "gpu.lock"),
          timeoutMs: options.lockTimeoutMs,
          owner: `tts:${input.chapterId}`,
        },
        synthesizeDirty,
      );
    } else {
      await synthesizeDirty();
    }
  }

  const residuals = pcmByIndex.map((samples) =>
    samples === null ? null : measureResidualSilence(samples, sampleRate, trimPolicy),
  );
  const softPauseTargetSamples = roundDiv(SOFT_SPLIT_MIN_PAUSE_MS * sampleRate, 1000);

  const concatInputs = splitSegments.map((segment, index) => {
    const samples = pcmByIndex[index];
    if (samples === null || samples === undefined) {
      throw new TtsRuntimeError("PIPELINE_CACHE_CORRUPT", `段 ${index} 既没命中缓存也没合成`, {
        chapterId: input.chapterId,
        index,
      });
    }

    let pauseAfterMs = segment.pauseAfterMs;
    if (index < splitSegments.length - 1 && isSoftSplit(segment)) {
      // 软切接缝保证最小总静音：只补「最小值 - 前段尾 - 后段头」的差额。
      const tail = residuals[index]?.tailSamples ?? 0;
      const nextHead = residuals[index + 1]?.headSamples ?? 0;
      const externalSamples = Math.max(0, softPauseTargetSamples - tail - nextHead);
      pauseAfterMs = roundDiv(externalSamples * 1000, sampleRate);
    }

    return {
      text: segment.text,
      pauseKind: segment.pauseKind,
      pauseAfterMs,
      samples,
    };
  });

  const concat = concatSegments(concatInputs, { sampleRate });
  if (concat.pcm.length !== concat.durationSamples) {
    throw new TtsRuntimeError("PIPELINE_CACHE_CORRUPT", "拼接后 pcm 长度与 durationSamples 不一致", {
      chapterId: input.chapterId,
      pcm: concat.pcm.length,
      durationSamples: concat.durationSamples,
    });
  }

  const wavPath = chapterWavPath(options.cacheDir, chapterCacheKey, sampleRate);
  writeWav(wavPath, concat.pcm, sampleRate);

  const manifest: ChapterManifest = {
    v: CHAPTER_MANIFEST_VERSION,
    chapterKey: chapterCacheKey,
    chapterId: input.chapterId,
    sampleRate,
    durationSamples: concat.durationSamples,
    segments: concat.segments,
    segmentKeys: [...segmentKeys],
    refIds: [...refIds],
    softSplitMinPauseMs: SOFT_SPLIT_MIN_PAUSE_MS,
    createdAt: new Date().toISOString(),
    lastRun: {
      synthCalls: dirtyKeys.length,
      segmentCacheHits: splitSegments.length - dirtyIndices.length,
    },
  };
  const manifestPath = chapterManifestPath(options.cacheDir, chapterCacheKey, sampleRate);
  mkdirSync(path.dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const dirtySegmentIds = dirtyIndices.map((index) => concat.segments[index]!.id);

  return {
    wavPath,
    segments: concat.segments,
    durationSamples: concat.durationSamples,
    pcm: concat.pcm,
    sampleRate,
    chapterKey: chapterCacheKey,
    segmentKeys,
    dirtySegmentIds,
    synthCalls: dirtyKeys.length,
    segmentCacheHits: splitSegments.length - dirtyIndices.length,
    fragmentCount,
    httpCalls: options.client.httpCalls - callsAtStart,
    synthElapsedMs,
    elapsedMs: Math.round(now() - startedAt),
    levelCounts,
    refIds,
  };
}
