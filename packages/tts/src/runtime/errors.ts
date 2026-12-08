/**
 * Runtime 子层的错误码。
 *
 * 原则：**调用方必须能按 code 决策**（换音色 / 降级 / 报障），
 * 不允许只靠 message 里的一段中文猜原因。
 */

import type { GsvRetryStepName } from "./params.js";

export type GsvErrorCode =
  /** 连不上（拒绝连接 / DNS / 网线拔了）。 */
  | "GSV_UNREACHABLE"
  /** 单次请求超时或总预算超时。 */
  | "GSV_TIMEOUT"
  /** 非 2xx；看 status + serverMessage。 */
  | "GSV_HTTP_ERROR"
  /** 2xx 但不是合法单声道 16-bit WAV。 */
  | "GSV_BAD_AUDIO"
  /** 响应里出现多段/拼接痕迹（不是 1 fragment）。 */
  | "GSV_FRAGMENT_MISMATCH"
  /** 音频为空，或服务端返回了 1s 空音频兜底。 */
  | "GSV_EMPTY_AUDIO"
  /** 服务端采样率与本章不一致（写进整轨会变调）。 */
  | "GSV_SAMPLE_RATE_MISMATCH"
  /** 四级重试后仍有重复/异常拖长。 */
  | "GSV_REPETITION"
  /** 音频明显短于该文本的下限，疑似吞字/提前结束。 */
  | "GSV_TRUNCATED"
  /** 调用方主动 abort。 */
  | "GSV_ABORTED";

export interface GsvAttemptRecord {
  readonly level: number;
  readonly name: GsvRetryStepName;
  /** 该级实际发出的 HTTP 请求数（重切级别可能 > 1）。 */
  readonly requests: number;
  readonly ok: boolean;
  readonly errorCode?: GsvErrorCode;
  readonly errorMessage?: string;
  /** 该级音频被判定为重复/异常拖长。 */
  readonly repetition?: boolean;
  /** 该级音频被判定为明显过短（疑似吞字/提前结束）。 */
  readonly truncated?: boolean;
  readonly durationSamples?: number;
}

export class GsvError extends Error {
  readonly code: GsvErrorCode;
  readonly retryable: boolean;
  readonly status?: number;
  readonly serverMessage?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly attempts: readonly GsvAttemptRecord[];

  constructor(
    code: GsvErrorCode,
    message: string,
    options: {
      readonly retryable: boolean;
      readonly status?: number;
      readonly serverMessage?: string;
      readonly detail?: Readonly<Record<string, unknown>>;
      readonly attempts?: readonly GsvAttemptRecord[];
      readonly cause?: unknown;
    },
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "GsvError";
    this.code = code;
    this.retryable = options.retryable;
    this.status = options.status;
    this.serverMessage = options.serverMessage;
    this.detail = options.detail;
    this.attempts = options.attempts ?? [];
  }

  withAttempts(attempts: readonly GsvAttemptRecord[]): GsvError {
    return new GsvError(this.code, this.message, {
      retryable: this.retryable,
      status: this.status,
      serverMessage: this.serverMessage,
      detail: this.detail,
      attempts,
      cause: this.cause,
    });
  }
}

export type WavErrorCode =
  | "WAV_NOT_RIFF"
  | "WAV_UNSUPPORTED_FORMAT"
  | "WAV_EMPTY_DATA"
  | "WAV_MULTIPLE_DATA"
  | "WAV_TRAILING_BYTES"
  | "WAV_TRUNCATED";

export class WavFormatError extends Error {
  readonly code: WavErrorCode;

  constructor(code: WavErrorCode, message: string) {
    super(message);
    this.name = "WavFormatError";
    this.code = code;
  }
}

export type TtsRuntimeErrorCode =
  | "PIPELINE_EMPTY_TEXT"
  | "PIPELINE_EMPTY_SEGMENT"
  | "PIPELINE_SAMPLE_RATE_MISMATCH"
  | "PIPELINE_CACHE_CORRUPT"
  | "PIPELINE_LOCK_TIMEOUT"
  | "PIPELINE_REF_MISSING"
  | "VOICE_PROFILE_INVALID"
  | "VOICE_ROLE_MISMATCH"
  | "GSV_HANDSHAKE_MISMATCH";

export class TtsRuntimeError extends Error {
  readonly code: TtsRuntimeErrorCode;
  readonly detail?: Readonly<Record<string, unknown>>;

  constructor(
    code: TtsRuntimeErrorCode,
    message: string,
    detail?: Readonly<Record<string, unknown>>,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "TtsRuntimeError";
    this.code = code;
    this.detail = detail;
  }
}
