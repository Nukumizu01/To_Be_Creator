/**
 * GPT-SoVITS api_v2 适配器。
 *
 * 真实端点（`D:\Soft\GPT-SoVITS\...\api_v2.py`）：
 * - `POST /tts`，body 即 `TTS_Request`（snake_case），返回 `audio/wav`；
 * - 非流式模式下 `next(tts_generator)` 只返回一条**已拼好的**音频；
 * - `cut0` 不切句，所以一条文本就是一个 fragment；
 * - 失败时返回 400 + `{"message":"tts failed","Exception":"..."}`。
 *
 * 本文件只做三件事：发请求、把 WAV 解成 int16、按四级阶梯重试。
 * 不碰 spec、不碰对齐、不缓存（缓存键与落盘在 pipeline）。
 */

import { spokenText, roundDiv } from "@video/spec";

import { splitText } from "../splitter.js";
import { GsvError, WavFormatError, type GsvAttemptRecord, type GsvErrorCode } from "./errors.js";
import {
  RETRY_LADDER,
  paramsForStep,
  resolveBaseParams,
  type GsvBaseParams,
  type GsvRetryStep,
} from "./params.js";
import type { GsvLanguage } from "./voices.js";
import { parseWav, type WavData } from "./wav.js";

/** pipeline 只需要这 7 个字段；`ResolvedVoiceProfile` 结构上满足。 */
export interface SynthVoice {
  readonly profileId: string;
  readonly voiceVersion: string;
  readonly refAudioPath: string;
  readonly promptText: string;
  readonly promptLang: GsvLanguage;
  readonly textLang: GsvLanguage;
}

export interface GsvSynthRequest {
  readonly text: string;
  readonly voice: SynthVoice;
  readonly params?: Partial<GsvBaseParams>;
  readonly signal?: AbortSignal;
}

export interface GsvSynthResult {
  readonly pcm: Int16Array;
  readonly sampleRate: number;
  /** 结构性断言：单次响应只允许一个合法 WAV / 一个 fragment。 */
  readonly fragmentCount: 1;
  readonly text: string;
  readonly level: GsvRetryStep["level"];
  readonly levelName: GsvRetryStep["name"];
  readonly repetitionSuspected: boolean;
  readonly truncationSuspected: boolean;
  readonly attempts: readonly GsvAttemptRecord[];
  readonly httpCalls: number;
  readonly elapsedMs: number;
  readonly params: GsvBaseParams;
}

export interface GsvClientOptions {
  /** 默认 `http://127.0.0.1:9880`。 */
  readonly baseUrl?: string;
  /** 测试注入口；默认全局 fetch。 */
  readonly fetchImpl?: typeof fetch;
  /** 单次 HTTP 超时，默认 90s（冷启动/长句留余量）。 */
  readonly attemptTimeoutMs?: number;
  /** 整段四级阶梯的总预算，默认 300s。 */
  readonly totalTimeoutMs?: number;
  /** 期望采样率；默认 32000（v2/v2Pro 都是 32k）。 */
  readonly expectedSampleRate?: number;
  /** 阶梯上限，测试可收窄；默认 3（走满四级）。 */
  readonly maxLevel?: GsvRetryStep["level"];
  /** 四级都判定重复时是否仍接受最后一条（默认 false，宁可报错）。 */
  readonly acceptRepetition?: boolean;
  /** 判定过短时是否仍接受（默认 false；测试可用合成短音开）。 */
  readonly acceptTruncation?: boolean;
  /** 测试时钟。 */
  readonly now?: () => number;
}

export const DEFAULT_GSV_BASE_URL = "http://127.0.0.1:9880";

/* ------------------------------------------------------------------ *
 * 重复/拖长检测（无 ASR 时的兜底）
 * ------------------------------------------------------------------ */

export const REPETITION_MAX_MS_PER_SPOKEN_CHAR = 350;
export const REPETITION_BASE_MS = 1_200;
/** duration > expectedMax × 3/2 判异常。 */
export const REPETITION_DURATION_RATIO_NUM = 3;
export const REPETITION_DURATION_RATIO_DEN = 2;
/** 段内静音 ≥ 600ms 判异常（cut0 不应在段内插停顿）。 */
export const REPETITION_MIN_INTERNAL_GAP_MS = 600;
export const REPETITION_MIN_SPOKEN_CHARS = 4;
export const REPETITION_FRAME_MS = 20;

export interface RepetitionVerdict {
  readonly suspected: boolean;
  readonly reasons: readonly string[];
  readonly durationSamples: number;
  readonly expectedMaxSamples: number;
  readonly maxInternalGapSamples: number;
  readonly spokenChars: number;
}

/**
 * 判断一条音频是否像“复读/异常拖长”。
 *
 * 为什么不用 ASR：TTS runtime 不加载对齐模型（显存留给合成）。
 * 两个信号足够触发**重试**（不是直接判死）：
 * 1. 时长远超「字数 × 350ms + 1.2s」的 1.5 倍；
 * 2. 段内出现 ≥600ms 静音（仅当文本里没有 `，、：；…` 这类句内停顿标点；
 *    整句合成时，逗号后的长停顿是合法的，不能当复读）。
 */
export function detectRepetition(
  pcm: Int16Array,
  sampleRate: number,
  text: string,
): RepetitionVerdict {
  const spokenChars = spokenText(text).length;
  const hasPausePunctuation = /[，、：；…]/.test(text);
  const expectedMaxSamples = roundDiv(
    (spokenChars * REPETITION_MAX_MS_PER_SPOKEN_CHAR + REPETITION_BASE_MS) * sampleRate,
    1000,
  );

  const reasons: string[] = [];
  if (
    spokenChars >= REPETITION_MIN_SPOKEN_CHARS &&
    pcm.length * REPETITION_DURATION_RATIO_DEN >
      expectedMaxSamples * REPETITION_DURATION_RATIO_NUM
  ) {
    reasons.push(
      `时长 ${pcm.length} 样本超过预期上限 ${expectedMaxSamples} 的 1.5 倍`,
    );
  }

  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const amplitude = Math.abs(pcm[i]!);
    if (amplitude > peak) peak = amplitude;
  }

  let maxInternalGapSamples = 0;
  if (peak > 0) {
    const threshold = Math.max(200, roundDiv(peak, 50));
    const frameSamples = Math.max(1, roundDiv(REPETITION_FRAME_MS * sampleRate, 1000));
    const frameCount = roundDiv(pcm.length + frameSamples - 1, frameSamples);
    let runStart = -1;
    let soundFrames = 0;

    for (let frame = 0; frame < frameCount; frame += 1) {
      const start = frame * frameSamples;
      const end = Math.min(start + frameSamples, pcm.length);
      let sum = 0;
      for (let i = start; i < end; i += 1) sum += Math.abs(pcm[i]!);
      const silent = sum < threshold * (end - start);

      if (silent) {
        if (runStart < 0) runStart = frame;
      } else {
        soundFrames += 1;
        if (runStart > 0) {
          const gapSamples = (frame - runStart) * frameSamples;
          if (gapSamples > maxInternalGapSamples) maxInternalGapSamples = gapSamples;
        }
        runStart = -1;
      }
    }

    // 整条都是静音：交给 empty 检查，不在这里报“重复”。
    if (soundFrames > 0 && !hasPausePunctuation) {
      const minGapSamples = roundDiv(REPETITION_MIN_INTERNAL_GAP_MS * sampleRate, 1000);
      if (maxInternalGapSamples >= minGapSamples) {
        reasons.push(`段内出现 ${maxInternalGapSamples} 样本静音（阈值 ${minGapSamples}）`);
      }
    }
  }

  return {
    suspected: reasons.length > 0,
    reasons,
    durationSamples: pcm.length,
    expectedMaxSamples,
    maxInternalGapSamples,
    spokenChars,
  };
}

/* ------------------------------------------------------------------ *
 * 截断检测（吞字 / 提前结束）
 * ------------------------------------------------------------------ */

/** 正常中文口播的下限：约 90ms/字，再加 250ms 起音。 */
export const TRUNCATION_MIN_MS_PER_SPOKEN_CHAR = 90;
export const TRUNCATION_BASE_MS = 250;
/** 时长 < 预期下限的 1/2 判截断。 */
export const TRUNCATION_RATIO_NUM = 1;
export const TRUNCATION_RATIO_DEN = 2;
/** 太短的语气词（嗯/啊）不判截断，避免误伤。 */
export const TRUNCATION_MIN_SPOKEN_CHARS = 4;

export interface TruncationVerdict {
  readonly suspected: boolean;
  readonly durationSamples: number;
  readonly expectedMinSamples: number;
  readonly spokenChars: number;
}

/**
 * 判断音频是否明显短于文本下限。
 *
 * 真实案例：同一句 16 字，seed=20261129 只生成了 520ms，
 * seed=1/2 是 4.0–4.3s。没有这个检查，吞字会被当成正常音频写进整轨。
 */
export function detectTruncation(
  pcm: Int16Array,
  sampleRate: number,
  text: string,
): TruncationVerdict {
  const spokenChars = spokenText(text).length;
  const expectedMinSamples = roundDiv(
    (spokenChars * TRUNCATION_MIN_MS_PER_SPOKEN_CHAR + TRUNCATION_BASE_MS) * sampleRate,
    1000,
  );
  const suspected =
    spokenChars >= TRUNCATION_MIN_SPOKEN_CHARS &&
    pcm.length * TRUNCATION_RATIO_DEN < expectedMinSamples * TRUNCATION_RATIO_NUM;

  return {
    suspected,
    durationSamples: pcm.length,
    expectedMinSamples,
    spokenChars,
  };
}

/* ------------------------------------------------------------------ *
 * 句内再切（第 3 级）
 * ------------------------------------------------------------------ */

/** 每块朗读字上限；超过就再切，缩短单次生成跨度。 */
export const RESPLIT_MAX_SPOKEN_CHARS = 16;

/**
 * 第 3 级用：先把句子按句内标点摊开，再合并到 ≤16 字。
 * 原文没有标点时按 code point 对半切，**不劈开代理对**。
 */
export function splitForRetry(
  text: string,
  maxSpokenChars: number = RESPLIT_MAX_SPOKEN_CHARS,
): string[] {
  if (!Number.isInteger(maxSpokenChars) || maxSpokenChars < 1) {
    throw new RangeError(`maxSpokenChars 必须是正整数，实际 ${String(maxSpokenChars)}`);
  }

  const pieces = splitText(text).flatMap((piece) => {
    if (spokenText(piece.text).length <= maxSpokenChars) return [piece.text];
    const chunks = piece.text.split(/(?<=[，、：；])/u).filter((chunk) => chunk.length > 0);
    return chunks.length > 1 ? chunks : [piece.text];
  });
  const merged: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (
      current.length > 0 &&
      spokenText(current + piece).length > maxSpokenChars
    ) {
      merged.push(current);
      current = piece;
    } else {
      current += piece;
    }
  }
  if (current.length > 0) merged.push(current);

  if (merged.length > 1) return merged;

  const chars = [...text];
  if (chars.length < 2) return [text];
  const middle = Math.floor(chars.length / 2);
  return [chars.slice(0, middle).join(""), chars.slice(middle).join("")];
}

function joinPcm(chunks: readonly Int16Array[]): Int16Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const joined = new Int16Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

/* ------------------------------------------------------------------ *
 * 客户端
 * ------------------------------------------------------------------ */

interface HttpAttemptOutcome {
  readonly wav: WavData;
}

export class GsvClient {
  readonly baseUrl: string;
  readonly attemptTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly expectedSampleRate: number;
  readonly maxLevel: GsvRetryStep["level"];
  readonly acceptRepetition: boolean;
  readonly acceptTruncation: boolean;

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private requestCount = 0;

  constructor(options: GsvClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_GSV_BASE_URL).replace(/\/+$/, "");
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? 90_000;
    this.totalTimeoutMs = options.totalTimeoutMs ?? 300_000;
    this.expectedSampleRate = options.expectedSampleRate ?? 32_000;
    this.maxLevel = options.maxLevel ?? 3;
    this.acceptRepetition = options.acceptRepetition ?? false;
    this.acceptTruncation = options.acceptTruncation ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;

    if (this.attemptTimeoutMs <= 0) {
      throw new RangeError(`attemptTimeoutMs 必须 > 0，实际 ${String(this.attemptTimeoutMs)}`);
    }
    if (this.totalTimeoutMs <= 0) {
      throw new RangeError(`totalTimeoutMs 必须 > 0，实际 ${String(this.totalTimeoutMs)}`);
    }
    if (!Number.isInteger(this.expectedSampleRate)) {
      throw new RangeError(`expectedSampleRate 必须是整数，实际 ${String(this.expectedSampleRate)}`);
    }
  }

  /** 累计 HTTP 请求数（含重试）；pipeline 用它证明“缓存命中 0 调用”。 */
  get httpCalls(): number {
    return this.requestCount;
  }

  async synthesize(request: GsvSynthRequest): Promise<GsvSynthResult> {
    const text = request.text;
    if (typeof text !== "string" || spokenText(text).length === 0) {
      throw new GsvError("GSV_EMPTY_AUDIO", "待合成文本为空（没有可朗读的字）", {
        retryable: false,
        detail: { text },
      });
    }

    const base = resolveBaseParams(request.params ?? {});
    const startedAt = this.now();
    const callsAtStart = this.requestCount;
    const deadline = startedAt + this.totalTimeoutMs;
    const attempts: GsvAttemptRecord[] = [];
    let lastError: GsvError | null = null;

    for (const step of RETRY_LADDER) {
      if (step.level > this.maxLevel) break;
      if (this.now() > deadline) {
        throw new GsvError("GSV_TIMEOUT", `四级重试总预算 ${this.totalTimeoutMs}ms 已用尽`, {
          retryable: false,
          detail: { text, profileId: request.voice.profileId },
          attempts,
          cause: lastError,
        });
      }

      const before = this.requestCount;
      const params = paramsForStep(base, step);
      const pieces = step.resplit ? splitForRetry(text) : [text];

      if (step.resplit && pieces.length < 2) {
        attempts.push({
          level: step.level,
          name: step.name,
          requests: 0,
          ok: false,
          errorMessage: "文本无法再切，跳过该级",
        });
        continue;
      }

      try {
        const chunks: Int16Array[] = [];
        for (const piece of pieces) {
          if (this.now() > deadline) {
            throw new GsvError("GSV_TIMEOUT", `四级重试总预算 ${this.totalTimeoutMs}ms 已用尽`, {
              retryable: true,
              detail: { piece },
            });
          }
          const outcome = await this.requestOnce(piece, request.voice, params, request.signal);
          chunks.push(outcome.wav.pcm);
        }

        const pcm = joinPcm(chunks);
        const requests = this.requestCount - before;
        const verdict = detectRepetition(pcm, this.expectedSampleRate, text);
        const truncation = detectTruncation(pcm, this.expectedSampleRate, text);
        const repetitionBad = verdict.suspected && !this.acceptRepetition;
        const truncationBad = truncation.suspected && !this.acceptTruncation;

        if (repetitionBad || truncationBad) {
          const reasons = [...verdict.reasons];
          if (truncationBad) {
            reasons.push(
              `时长 ${pcm.length} 样本低于截断下限 ${truncation.expectedMinSamples} 的 50%`,
            );
          }
          attempts.push({
            level: step.level,
            name: step.name,
            requests,
            ok: false,
            repetition: verdict.suspected,
            truncated: truncation.suspected,
            durationSamples: pcm.length,
            errorMessage: reasons.join("；"),
          });
          lastError = new GsvError(
            truncationBad ? "GSV_TRUNCATED" : "GSV_REPETITION",
            `第 ${step.level} 级音频不合格：${reasons.join("；")}`,
            {
              retryable: true,
              detail: {
                text,
                profileId: request.voice.profileId,
                level: step.level,
                durationSamples: pcm.length,
                expectedMaxSamples: verdict.expectedMaxSamples,
                expectedMinSamples: truncation.expectedMinSamples,
                maxInternalGapSamples: verdict.maxInternalGapSamples,
              },
            },
          );
          continue;
        }

        attempts.push({
          level: step.level,
          name: step.name,
          requests,
          ok: true,
          repetition: verdict.suspected,
          truncated: truncation.suspected,
          durationSamples: pcm.length,
        });

        return {
          pcm,
          sampleRate: this.expectedSampleRate,
          fragmentCount: 1,
          text,
          level: step.level,
          levelName: step.name,
          repetitionSuspected: verdict.suspected,
          truncationSuspected: truncation.suspected,
          attempts,
          httpCalls: this.requestCount - callsAtStart,
          elapsedMs: Math.round(this.now() - startedAt),
          params,
        };
      } catch (error) {
        const gsvError = toGsvError(error);
        attempts.push({
          level: step.level,
          name: step.name,
          requests: this.requestCount - before,
          ok: false,
          errorCode: gsvError.code,
          errorMessage: gsvError.message,
        });
        lastError = gsvError;
        if (!gsvError.retryable) {
          throw gsvError.withAttempts(attempts);
        }
      }
    }

    const finalError =
      lastError ??
      new GsvError("GSV_BAD_AUDIO", "四级重试未产出可用音频", {
        retryable: true,
        detail: { text },
      });
    // 阶梯已经走完：对调用方来说这条不再“可重试”，避免外层无限重试。
    throw new GsvError(finalError.code, finalError.message, {
      retryable: false,
      status: finalError.status,
      serverMessage: finalError.serverMessage,
      detail: finalError.detail,
      attempts,
      cause: finalError,
    });
  }

  private async requestOnce(
    text: string,
    voice: SynthVoice,
    params: GsvBaseParams,
    externalSignal?: AbortSignal,
  ): Promise<HttpAttemptOutcome> {
    if (externalSignal?.aborted) {
      throw new GsvError("GSV_ABORTED", "调用方在请求前已 abort", { retryable: false });
    }

    const timeoutSignal = AbortSignal.timeout(this.attemptTimeoutMs);
    const signal =
      externalSignal === undefined
        ? timeoutSignal
        : AbortSignal.any([timeoutSignal, externalSignal]);

    this.requestCount += 1;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/tts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "audio/wav, application/json",
        },
        body: JSON.stringify(buildRequestBody(text, voice, params)),
        signal,
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new GsvError("GSV_ABORTED", "请求被调用方 abort", {
          retryable: false,
          cause: error,
        });
      }
      throw toGsvError(error);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok || contentType.includes("application/json")) {
      const bodyText = await response.text().catch(() => "");
      const parsed = parseServerError(bodyText);
      if (!response.ok) {
        throw new GsvError("GSV_HTTP_ERROR", `GPT-SoVITS 返回 HTTP ${response.status}：${parsed.message}`, {
          retryable: isRetryableStatus(response.status, parsed.message),
          status: response.status,
          serverMessage: parsed.message,
          detail: { text, exception: parsed.exception },
        });
      }
      throw new GsvError("GSV_BAD_AUDIO", `GPT-SoVITS 返回 JSON 而不是音频：${parsed.message}`, {
        retryable: true,
        status: response.status,
        serverMessage: parsed.message,
      });
    }

    let wav: WavData;
    try {
      const bytes = Buffer.from(await response.arrayBuffer());
      wav = parseWav(bytes);
    } catch (error) {
      throw toGsvError(error);
    }

    if (wav.sampleRate !== this.expectedSampleRate) {
      throw new GsvError(
        "GSV_SAMPLE_RATE_MISMATCH",
        `服务端返回 ${wav.sampleRate}Hz，本章要求 ${this.expectedSampleRate}Hz（写进整轨会变调）`,
        {
          retryable: false,
          detail: { text, actual: wav.sampleRate, expected: this.expectedSampleRate },
        },
      );
    }
    if (wav.pcm.length === 0) {
      throw new GsvError("GSV_EMPTY_AUDIO", "服务端返回了空音频", {
        retryable: true,
        detail: { text },
      });
    }

    return { wav };
  }
}

export function createGsvClient(options: GsvClientOptions = {}): GsvClient {
  return new GsvClient(options);
}

/* ------------------------------------------------------------------ *
 * 协议映射与错误归类
 * ------------------------------------------------------------------ */

/** 严格按 api_v2 `TTS_Request` 的字段名发请求。 */
export function buildRequestBody(
  text: string,
  voice: SynthVoice,
  params: GsvBaseParams,
): Record<string, unknown> {
  return {
    text,
    text_lang: voice.textLang,
    ref_audio_path: voice.refAudioPath,
    aux_ref_audio_paths: [],
    prompt_text: voice.promptText,
    prompt_lang: voice.promptLang,
    top_k: params.topK,
    top_p: params.topP,
    temperature: params.temperature,
    text_split_method: params.textSplitMethod,
    batch_size: params.batchSize,
    batch_threshold: params.batchThreshold,
    split_bucket: params.splitBucket,
    speed_factor: params.speedFactor,
    fragment_interval: params.fragmentInterval,
    seed: params.seed,
    media_type: "wav",
    streaming_mode: 0,
    parallel_infer: params.parallelInfer,
    repetition_penalty: params.repetitionPenalty,
    sample_steps: params.sampleSteps,
    super_sampling: params.superSampling,
  };
}

function parseServerError(bodyText: string): { message: string; exception?: string } {
  const trimmed = bodyText.trim();
  if (trimmed.length === 0) return { message: "(空响应体)" };
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const message = typeof parsed["message"] === "string" ? parsed["message"] : trimmed.slice(0, 300);
    const exception =
      typeof parsed["Exception"] === "string" ? parsed["Exception"] : undefined;
    return exception === undefined ? { message } : { message, exception };
  } catch {
    return { message: trimmed.slice(0, 300) };
  }
}

/** api_v2 把“生成失败”也塞在 400 里，只有这种 400 值得重试。 */
function isRetryableStatus(status: number, message: string): boolean {
  if (status === 408 || status === 425 || status === 429) return true;
  if (status >= 500) return true;
  if (status === 400) return message.toLowerCase().includes("tts failed");
  return false;
}

function toGsvError(error: unknown): GsvError {
  if (error instanceof GsvError) return error;

  if (error instanceof WavFormatError) {
    const code: GsvErrorCode =
      error.code === "WAV_TRAILING_BYTES" || error.code === "WAV_MULTIPLE_DATA"
        ? "GSV_FRAGMENT_MISMATCH"
        : error.code === "WAV_EMPTY_DATA"
          ? "GSV_EMPTY_AUDIO"
          : "GSV_BAD_AUDIO";
    return new GsvError(code, `音频不合法：${error.message}`, {
      retryable: true,
      detail: { wavCode: error.code },
      cause: error,
    });
  }

  if (error instanceof DOMException) {
    if (error.name === "TimeoutError") {
      return new GsvError("GSV_TIMEOUT", "请求超时", { retryable: true, cause: error });
    }
    if (error.name === "AbortError") {
      return new GsvError("GSV_ABORTED", "请求被 abort", { retryable: false, cause: error });
    }
  }

  const cause = (error as { cause?: unknown }).cause;
  const code =
    typeof cause === "object" && cause !== null
      ? ((cause as { code?: unknown }).code ??
        (cause as { cause?: { code?: unknown } }).cause?.code)
      : undefined;

  const message = error instanceof Error ? error.message : String(error);
  return new GsvError("GSV_UNREACHABLE", `连不上 GPT-SoVITS：${message}`, {
    retryable: true,
    detail: { code: typeof code === "string" ? code : undefined },
    cause: error,
  });
}
