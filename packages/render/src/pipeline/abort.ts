/**
 * 渲染中止语义。
 *
 * Remotion 自己的取消信号是 `cancelSignal`，不是 `AbortSignal`。外部统一传
 * `AbortSignal`，由 `pipeline/render.ts` 桥接；本文件只负责：
 * - 把 `AbortSignal.reason` 归类成结构化 `ABORTED` / `TIMEOUT`；
 * - 在渲染边界抛出 `RenderAbortError`，调用方不需要解析 DOMException；
 * - 提供可复用的 `throwIfAborted` / `raceWithAbort`。
 */

export type RenderAbortCode = "ABORTED" | "TIMEOUT";

export interface RenderAbortContext {
  stage: string;
  shotId?: string;
  output?: string;
}

interface ReasonInfo {
  name?: string;
  code?: string;
  message?: string;
}

function reasonInfo(reason: unknown): ReasonInfo {
  if (reason === undefined || reason === null) return {};
  if (typeof reason === "string") return { message: reason };
  if (typeof reason === "object") {
    const value = reason as { name?: unknown; code?: unknown; message?: unknown };
    return {
      ...(typeof value.name === "string" ? { name: value.name } : {}),
      ...(typeof value.code === "string" ? { code: value.code } : {}),
      ...(typeof value.message === "string" ? { message: value.message } : {}),
    };
  }
  return { message: String(reason) };
}

/** `AbortSignal.timeout()` 的 reason 是 `TimeoutError`；其他的都算主动取消。 */
export function classifyAbortReason(reason: unknown): RenderAbortCode {
  const info = reasonInfo(reason);
  if (info.name === "TimeoutError" || info.code === "TIMEOUT") return "TIMEOUT";
  if (/timeout/i.test(info.name ?? "") || /timeout/i.test(info.message ?? "")) return "TIMEOUT";
  return "ABORTED";
}

export class RenderAbortError extends Error {
  override name = "RenderAbortError";
  readonly code: RenderAbortCode;
  readonly stage: string;
  readonly shotId?: string;
  readonly output?: string;
  readonly reasonName?: string;
  readonly reasonInfo?: string;

  constructor(
    code: RenderAbortCode,
    message: string,
    context: RenderAbortContext,
    reason?: unknown,
  ) {
    super(message);
    this.code = code;
    this.stage = context.stage;
    this.shotId = context.shotId;
    this.output = context.output;
    const info = reasonInfo(reason);
    this.reasonName = info.name;
    this.reasonInfo = info.message;
  }

  /** CLI / 工具层的结构化错误，不依赖栈信息。 */
  toJSON(): {
    ok: false;
    code: RenderAbortCode;
    stage: string;
    message: string;
    shotId?: string;
    output?: string;
    reason?: { name?: string; message?: string };
  } {
    return {
      ok: false,
      code: this.code,
      stage: this.stage,
      message: this.message,
      ...(this.shotId ? { shotId: this.shotId } : {}),
      ...(this.output ? { output: this.output } : {}),
      ...(this.reasonName || this.reasonInfo
        ? {
            reason: {
              ...(this.reasonName ? { name: this.reasonName } : {}),
              ...(this.reasonInfo ? { message: this.reasonInfo } : {}),
            },
          }
        : {}),
    };
  }
}

export function isRenderAbortError(error: unknown): error is RenderAbortError {
  return error instanceof RenderAbortError;
}

export function abortErrorFromSignal(
  signal: AbortSignal,
  context: RenderAbortContext,
): RenderAbortError {
  const code = classifyAbortReason(signal.reason);
  const where = context.shotId ? `（${context.shotId}）` : "";
  const label = code === "TIMEOUT" ? "渲染超时" : "渲染已中止";
  return new RenderAbortError(
    code,
    `${code}: ${label}${where} @ ${context.stage}`,
    context,
    signal.reason,
  );
}

/** 已中止立即抛结构化错误；未中止不做任何事。 */
export function throwIfAborted(
  signal: AbortSignal | undefined,
  context: RenderAbortContext,
): void {
  if (signal?.aborted) throw abortErrorFromSignal(signal, context);
}

/**
 * 给不可取消的 Promise 套一个「abort 立即 reject」的外壳。
 * 底层 Promise 仍会完成，但其结果被丢弃；不会留下未处理的 rejection。
 */
export function raceWithAbort<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  context: RenderAbortContext,
): Promise<T> {
  if (!signal) return work;
  throwIfAborted(signal, context);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortErrorFromSignal(signal, context));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
