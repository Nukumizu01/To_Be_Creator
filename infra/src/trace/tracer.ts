/**
 * Tracer：进程内累计 → 结束时一次性写出 TaskTrace。
 *
 * 用法（Agent/worker）：
 *   const tracer = new Tracer({ jobId, userId, projectId, specId, specVersion });
 *   tracer.span("script", () => llm.call(...));
 *   tracer.addUsage(usageEvent);              // 从账本返回的事件喂进来
 *   tracer.addCompute({ kind: "render", frames: 1800, gpuMs: 0, durationMs: 42000 });
 *   const trace = tracer.finish("succeeded");
 *   jobs.saveTrace(jobId, trace);             // 唯一写者：该 job 的 runner
 */
import type { TaskTrace, TraceNode, TraceNodeUsage, TraceStatus, UsageLike } from "./types.js";
import { TraceError } from "./types.js";

export interface TracerOptions {
  jobId: string;
  userId: string;
  projectId?: string | null;
  specId?: string | null;
  specVersion?: number | null;
  taskId?: string;
  meta?: Record<string, unknown>;
  now?: () => number;
  /** 每次节点结束/用量变化时回调（可接 jobRepo.saveTrace 做崩溃恢复） */
  onUpdate?: (trace: TaskTrace) => void;
}

interface NodeState extends TraceNodeUsage {
  key: string;
  label: string;
  count: number;
  totalDurationMs: number;
  firstStartedAt: number;
  lastEndedAt: number;
  frames: number;
  gpuMs: number;
}

interface Span {
  key: string;
  label: string;
  startedAt: number;
}

export class Tracer {
  readonly jobId: string;
  readonly taskId: string;
  readonly userId: string;
  readonly projectId: string | null;
  readonly specId: string | null;
  readonly specVersion: number | null;
  readonly startedAt: number;

  readonly #now: () => number;
  readonly #nodes = new Map<string, NodeState>();
  readonly #openSpans = new Map<string, Span[]>();
  readonly #meta: Record<string, unknown>;
  readonly #onUpdate: ((trace: TaskTrace) => void) | undefined;

  #spans = 0;
  #repairRounds = 0;
  #issues = 0;
  #error: { code: string; message: string } | null = null;
  #status: TraceStatus = "running";
  #endedAt: number | null = null;

  constructor(options: TracerOptions) {
    if (!options.jobId) throw new TraceError("Tracer 需要 jobId（一条任务一条 trace）");
    this.jobId = options.jobId;
    this.taskId = options.taskId ?? options.jobId;
    this.userId = options.userId;
    this.projectId = options.projectId ?? null;
    this.specId = options.specId ?? null;
    this.specVersion = options.specVersion ?? null;
    this.#meta = { ...(options.meta ?? {}) };
    this.#now = options.now ?? (() => Date.now());
    this.#onUpdate = options.onUpdate;
    this.startedAt = this.#now();
  }

  /** 同步 span：自动记录耗时，异常也会落节点（带 error meta）。 */
  span<T>(key: string, fn: () => T, options: { label?: string } = {}): T {
    const span = this.startSpan(key, options);
    try {
      return fn();
    } finally {
      this.endSpan(span);
    }
  }

  async spanAsync<T>(key: string, fn: () => Promise<T>, options: { label?: string } = {}): Promise<T> {
    const span = this.startSpan(key, options);
    try {
      return await fn();
    } finally {
      this.endSpan(span);
    }
  }

  startSpan(key: string, options: { label?: string } = {}): Span {
    if (!key) throw new TraceError("span key 不能为空");
    const span: Span = { key, label: options.label ?? key, startedAt: this.#now() };
    const list = this.#openSpans.get(key) ?? [];
    list.push(span);
    this.#openSpans.set(key, list);
    return span;
  }

  endSpan(span: Span): void {
    const endedAt = this.#now();
    const list = this.#openSpans.get(span.key) ?? [];
    const index = list.lastIndexOf(span);
    if (index >= 0) list.splice(index, 1);
    const state = this.#node(span.key, span.label);
    state.count += 1;
    state.totalDurationMs += Math.max(0, endedAt - span.startedAt);
    state.firstStartedAt = state.firstStartedAt === 0 ? span.startedAt : Math.min(state.firstStartedAt, span.startedAt);
    state.lastEndedAt = Math.max(state.lastEndedAt, endedAt);
    this.#spans += 1;
  }

  /** 喂一条账本事件（llm/platform/refund/grant 都会进 totals，便于对账）。 */
  addUsage(event: UsageLike): void {
    for (const value of [
      event.tokensIn,
      event.tokensOut,
      event.creditsMicro,
      event.platformCostMicro,
      event.providerCostMicroUsd ?? 0,
    ]) {
      if (!Number.isSafeInteger(value)) throw new TraceError(`usage 必须是整数: ${value}`);
    }
    const state = this.#node(event.node, event.node);
    state.tokensIn += event.tokensIn;
    state.tokensOut += event.tokensOut;
    state.creditsMicro += event.creditsMicro;
    state.platformCostMicro += event.platformCostMicro;
    state.providerCostMicroUsd += event.providerCostMicroUsd ?? 0;
    if (event.reason === "llm") state.calls += 1;
    this.#onUpdate?.(this.snapshot());
  }

  /** TTS / 对齐 / 渲染的物理用量。render 必须 frames > 0（渲染帧数进 trace）。 */
  addCompute(input: {
    kind: "tts" | "align" | "render";
    node?: string;
    frames?: number;
    gpuMs?: number;
  }): void {
    const frames = input.frames ?? 0;
    const gpuMs = input.gpuMs ?? 0;
    if (!Number.isSafeInteger(frames) || frames < 0) throw new TraceError(`frames 非法: ${frames}`);
    if (!Number.isSafeInteger(gpuMs) || gpuMs < 0) throw new TraceError(`gpuMs 非法: ${gpuMs}`);
    if (input.kind === "render" && frames <= 0) throw new TraceError("渲染节点必须记录 frames > 0");
    const state = this.#node(input.node ?? `compute:${input.kind}`, input.kind);
    state.frames += frames;
    state.gpuMs += gpuMs;
    this.#onUpdate?.(this.snapshot());
  }

  setRepairRounds(rounds: number): void {
    if (!Number.isSafeInteger(rounds) || rounds < 0) throw new TraceError(`repairRounds 非法: ${rounds}`);
    this.#repairRounds = rounds;
  }

  setIssues(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) throw new TraceError(`issues 非法: ${count}`);
    this.#issues = count;
  }

  setError(code: string, message: string): void {
    this.#error = { code, message };
  }

  finish(status: Exclude<TraceStatus, "running">): TaskTrace {
    // 未闭合的 span 按"已结束"处理，避免 trace 缺节点。
    for (const list of this.#openSpans.values()) {
      for (const span of list.splice(0)) this.endSpan(span);
    }
    this.#status = status;
    this.#endedAt = this.#now();
    const trace = this.snapshot();
    this.#onUpdate?.(trace);
    return trace;
  }

  snapshot(): TaskTrace {
    const endedAt = this.#endedAt ?? this.#now();
    const nodes = [...this.#nodes.values()]
      .map((state) => this.#toNode(state))
      .sort((a, b) => a.firstStartedAt - b.firstStartedAt || a.key.localeCompare(b.key));

    const totals = nodes.reduce(
      (acc, node) => {
        acc.tokensIn += node.tokensIn;
        acc.tokensOut += node.tokensOut;
        acc.creditsMicro += node.creditsMicro;
        acc.platformCostMicro += node.platformCostMicro;
        acc.providerCostMicroUsd += node.providerCostMicroUsd;
        acc.llmCalls += node.calls;
        acc.frames += node.frames;
        acc.gpuMs += node.gpuMs;
        return acc;
      },
      {
        nodes: nodes.length,
        spans: this.#spans,
        durationMs: Math.max(0, endedAt - this.startedAt),
        tokensIn: 0,
        tokensOut: 0,
        creditsMicro: 0,
        platformCostMicro: 0,
        providerCostMicroUsd: 0,
        llmCalls: 0,
        frames: 0,
        gpuMs: 0,
      },
    );

    return {
      version: 1,
      jobId: this.jobId,
      taskId: this.taskId,
      userId: this.userId,
      projectId: this.projectId,
      specId: this.specId,
      specVersion: this.specVersion,
      status: this.#status,
      startedAt: this.startedAt,
      endedAt: this.#endedAt,
      durationMs: totals.durationMs,
      nodes,
      totals,
      repairRounds: this.#repairRounds,
      issues: this.#issues,
      error: this.#error,
      meta: { ...this.#meta },
    };
  }

  #node(key: string, label: string): NodeState {
    const existing = this.#nodes.get(key);
    if (existing) return existing;
    const created: NodeState = {
      key,
      label,
      count: 0,
      totalDurationMs: 0,
      firstStartedAt: 0,
      lastEndedAt: 0,
      frames: 0,
      gpuMs: 0,
      tokensIn: 0,
      tokensOut: 0,
      creditsMicro: 0,
      platformCostMicro: 0,
      providerCostMicroUsd: 0,
      calls: 0,
    };
    this.#nodes.set(key, created);
    return created;
  }

  #toNode(state: NodeState): TraceNode {
    return {
      key: state.key,
      label: state.label,
      count: state.count,
      totalDurationMs: state.totalDurationMs,
      firstStartedAt: state.firstStartedAt,
      lastEndedAt: state.lastEndedAt,
      tokensIn: state.tokensIn,
      tokensOut: state.tokensOut,
      creditsMicro: state.creditsMicro,
      platformCostMicro: state.platformCostMicro,
      providerCostMicroUsd: state.providerCostMicroUsd,
      calls: state.calls,
      frames: state.frames,
      gpuMs: state.gpuMs,
    };
  }
}
