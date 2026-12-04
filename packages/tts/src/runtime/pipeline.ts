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

import { LIMITS, type AssetId, type Segment } from "@video/spec";

import { assertLosslessSplit, splitText } from "../splitter.js";
import { chapterKey, segmentKey } from "../cache.js";
import { concatSegments, sumSegmentSamples } from "../concat.js";
import {
  resolveTrimPolicy,
  trimSilence,
  type ResolvedTrimPolicy,
  type TrimPolicy,
} from "../trim.js";
import { TtsRuntimeError } from "./errors.js";
import type { GsvClient, SynthVoice } from "./gsv.js";
import { cacheParamsOf, resolveBaseParams, type GsvBaseParams } from "./params.js";
import { withGpuLock } from "./lock.js";
import { parseWav, writeWav } from "./wav.js";

export const CHAPTER_MANIFEST_VERSION = "tts-chapter-manifest.v1";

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
}

interface ChapterManifest {
  readonly v: string;
  readonly chapterKey: AssetId;
  readonly chapterId: string;
  readonly sampleRate: number;
  readonly durationSamples: number;
  readonly segments: Segment[];
  readonly segmentKeys: AssetId[];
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
  const trimPolicy = resolveTrimPolicy(input.trimPolicy ?? {});
  const cacheParams = cacheParamsOf(baseParams);

  const segmentKeys = splitSegments.map((segment) =>
    segmentKey({
      text: segment.text,
      voiceVersion: input.voice.voiceVersion,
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
    for (const key of dirtyKeys) {
      const indices = indicesByKey.get(key)!;
      const index = indices[0]!;
      const segment = splitSegments[index]!;
      options.onProgress?.({ type: "segment-start", index, segmentKey: key });

      const synth = await options.client.synthesize({
        text: segment.text,
        voice: input.voice,
        params: baseParams,
      });
      if (synth.sampleRate !== sampleRate) {
        throw new TtsRuntimeError(
          "PIPELINE_SAMPLE_RATE_MISMATCH",
          `段 ${segment.text} 合成采样率 ${synth.sampleRate} 与本章 ${sampleRate} 不一致`,
          { chapterId: input.chapterId, index },
        );
      }

      const trimmed = trimSilence(synth.pcm, sampleRate, trimPolicy);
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

  const concatInputs = splitSegments.map((segment, index) => {
    const samples = pcmByIndex[index];
    if (samples === null || samples === undefined) {
      throw new TtsRuntimeError("PIPELINE_CACHE_CORRUPT", `段 ${index} 既没命中缓存也没合成`, {
        chapterId: input.chapterId,
        index,
      });
    }
    return { text: segment.text, pauseKind: segment.pauseKind, samples };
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
  };
}
