/**
 * 对外的运行时：把 LangGraph 的 stream/Command 细节收在这里。
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command, INTERRUPT } from "@langchain/langgraph";
import type { VideoSpec, Voice } from "@video/spec";
import type { AgentInterrupt, Resume } from "./contracts.js";
import { parseAgentInterrupt, parseRenderResume } from "./contracts.js";
import type { Size } from "@video/spec";
import type { AgentDeps, AgentTools } from "./deps.js";
import { buildAgentGraph, type AgentGraph } from "./graph.js";
import { MockLedger, type CreditPricing, type Ledger } from "./ledger/ledger.js";
import { requireChatModelFromEnv, type ChatModel } from "./llm/provider.js";
import { DEFAULT_SAMPLE_RATE, DEFAULT_VOICE } from "./spec/draft.js";
import {
  FakeAlignTool,
  FakeCreativeBriefTool,
  FakeRenderTool,
  FakeTtsTool,
  FakeVerifyTool,
  type AlignTool,
  type CreativeBriefTool,
  type RenderTool,
  type TtsTool,
  type VerifyTool,
} from "./tools/index.js";
import type { AgentStateType } from "./state.js";

export interface AgentRunResult {
  threadId: string;
  status: "interrupt" | "completed" | "aborted";
  interrupt?: AgentInterrupt;
  /** 只有 validate 通过后存在；timed VideoSpec。 */
  spec?: VideoSpec;
  state: AgentStateType;
  /** 本次运行经过的 LangGraph 节点；供 UI 展示运行过程。 */
  trace: RuntimeTraceEvent[];
}

export interface RuntimeTraceEvent {
  node: string;
  at: number;
  keys?: string[];
}

export interface CreateAgentOptions {
  model?: ChatModel;
  ledger?: Ledger;
  tools?: Partial<AgentTools>;
  assetDir?: string;
  voice?: Voice;
  sampleRate?: number;
  /** 输出画幅；不传按 9:16。 */
  size?: Size;
  creditPricing?: CreditPricing;
  m1Demo?: boolean;
  renderScale?: number;
  now?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function threadIdOrThrow(threadId: string): string {
  if (!threadId) throw new Error("threadId 不能为空");
  return threadId;
}

export class AgentRuntime {
  readonly graph: AgentGraph;
  readonly deps: AgentDeps;

  constructor(deps: AgentDeps, graph = buildAgentGraph(deps)) {
    this.deps = deps;
    this.graph = graph;
  }

  async run(input: {
    threadId: string;
    input: string;
    onTrace?: (event: RuntimeTraceEvent) => void;
  }): Promise<AgentRunResult> {
    return this.execute(threadIdOrThrow(input.threadId), { userInput: input.input }, input.onTrace);
  }

  async resume(input: {
    threadId: string;
    resume: Resume;
    onTrace?: (event: RuntimeTraceEvent) => void;
  }): Promise<AgentRunResult> {
    return this.execute(
      threadIdOrThrow(input.threadId),
      new Command({ resume: input.resume }) as unknown,
      input.onTrace,
    );
  }

  async resumeRender(input: {
    threadId: string;
    resume: unknown;
    onTrace?: (event: RuntimeTraceEvent) => void;
  }): Promise<AgentRunResult> {
    return this.resume({
      threadId: input.threadId,
      resume: parseRenderResume(input.resume),
      ...(input.onTrace ? { onTrace: input.onTrace } : {}),
    });
  }

  /**
   * 余额不足后继续：checkpoint 停在失败节点之前（异常没有被节点吞掉），
   * 这里从该边界继续执行同一个节点。
   */
  async continue(
    threadId: string,
    onTrace?: (event: RuntimeTraceEvent) => void,
  ): Promise<AgentRunResult> {
    return this.execute(threadIdOrThrow(threadId), null, onTrace);
  }

  getSpec(specId: string): VideoSpec | undefined {
    return this.deps.validatedSpecs.get(specId);
  }

  async getState(threadId: string): Promise<AgentStateType> {
    const snapshot = await this.graph.getState({
      configurable: { thread_id: threadId },
    });
    return snapshot.values as AgentStateType;
  }

  /**
   * 图当前真正停在哪一步。只读 checkpointer 的 tasks[].interrupts，
   * 不认 UI 消息（消息可能滞后于图）。进程重启后 MemorySaver 为空 → null。
   */
  async pendingInterrupt(threadId: string): Promise<AgentInterrupt | null> {
    const snapshot = await this.graph.getState({
      configurable: { thread_id: threadId },
    });
    for (const task of snapshot.tasks) {
      for (const interrupt of task.interrupts) {
        const value = interrupt.value as unknown;
        if (value !== undefined && value !== null) return parseAgentInterrupt(value);
      }
    }
    return null;
  }

  private async execute(
    threadId: string,
    graphInput: unknown,
    onTrace?: (event: RuntimeTraceEvent) => void,
  ): Promise<AgentRunResult> {
    const config = { configurable: { thread_id: threadId } };
    let interruptValue: unknown = null;
    const trace: RuntimeTraceEvent[] = [];

    const stream = await (
      this.graph.stream as (
        input: unknown,
        options: unknown,
      ) => Promise<AsyncIterable<unknown>>
    )(graphInput, { ...config, streamMode: "updates" });

    for await (const chunk of stream) {
      const record = chunk as unknown as Record<string, unknown>;
      const rawInterrupts = record[INTERRUPT];
      if (Array.isArray(rawInterrupts) && rawInterrupts.length > 0) {
        const last = rawInterrupts.at(-1);
        if (isRecord(last) && "value" in last) interruptValue = last.value;
      }
      for (const [node, update] of Object.entries(record)) {
        if (node === (INTERRUPT as unknown as string)) continue;
        const event: RuntimeTraceEvent = {
          node,
          at: Date.now(),
          ...(isRecord(update) ? { keys: Object.keys(update) } : {}),
        };
        trace.push(event);
        onTrace?.(event);
      }
    }

    const snapshot = await this.graph.getState({ configurable: { thread_id: threadId } });
    const state = snapshot.values as AgentStateType;
    const spec = state.specId ? this.deps.validatedSpecs.get(state.specId) : undefined;

    if (interruptValue !== null) {
      return {
        threadId,
        status: "interrupt",
        interrupt: parseAgentInterrupt(interruptValue),
        ...(spec ? { spec } : {}),
        state,
        trace,
      };
    }

    return {
      threadId,
      status: state.abortReason ? "aborted" : "completed",
      ...(spec ? { spec } : {}),
      state,
      trace,
    };
  }
}

export function createAgentDeps(options: CreateAgentOptions = {}): AgentDeps {
  const assetDir = options.assetDir ?? join(tmpdir(), "video-agent-assets");
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const voice = options.voice ?? { ...DEFAULT_VOICE };

  const tools: AgentTools = {
    tts: (options.tools?.tts ??
      new FakeTtsTool({ assetDir, sampleRate })) as TtsTool,
    align: (options.tools?.align ??
      new FakeAlignTool({ sampleRate })) as AlignTool,
    render: (options.tools?.render ?? new FakeRenderTool()) as RenderTool,
    verify: (options.tools?.verify ?? new FakeVerifyTool()) as VerifyTool,
    goodVido: (options.tools?.goodVido ?? new FakeCreativeBriefTool()) as CreativeBriefTool,
  };

  return {
    model: options.model ?? requireChatModelFromEnv(),
    ledger: options.ledger ?? new MockLedger(),
    tools,
    assetDir,
    voice,
    size: options.size,
    sampleRate,
    pcmCache: new Map<string, Int16Array>(),
    validatedSpecs: new Map<string, VideoSpec>(),
    ...(options.m1Demo !== undefined ? { m1Demo: options.m1Demo } : {}),
    ...(options.renderScale !== undefined ? { renderScale: options.renderScale } : {}),
    ...(options.creditPricing ? { creditPricing: options.creditPricing } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
}

export function createAgent(options: CreateAgentOptions = {}): AgentRuntime {
  const deps = createAgentDeps(options);
  return new AgentRuntime(deps);
}
