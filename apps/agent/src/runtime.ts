/**
 * 对外的运行时：把 LangGraph 的 stream/Command 细节收在这里。
 *
 * v1 的 `invoke` 不返回 __interrupt__；必须用 streamMode: "updates" 捕获中断。
 */

import { Command, INTERRUPT } from "@langchain/langgraph";
import type { AgentInterrupt, Resume } from "./contracts.js";
import { parseAgentInterrupt, parseRenderResume } from "./contracts.js";
import type { AgentDeps, AgentTools } from "./deps.js";
import { buildAgentGraph, type AgentGraph } from "./graph.js";
import { MockLedger, type CreditPricing, type Ledger } from "./ledger/ledger.js";
import { requireChatModelFromEnv, type ChatModel } from "./llm/provider.js";
import {
  FakeCreativeBriefTool,
  FakeRenderTool,
  FakeTtsTool,
  FakeVerifyTool,
  type CreativeBriefTool,
  type RenderTool,
  type TtsTool,
  type VerifyTool,
} from "./tools/index.js";
import type { AgentStateType } from "./state.js";

export interface AgentRunResult {
  threadId: string;
  status: "interrupt" | "completed" | "aborted";
  /** 只有 status=interrupt 时存在。 */
  interrupt?: AgentInterrupt;
  state: AgentStateType;
}

export interface CreateAgentOptions {
  model?: ChatModel;
  ledger?: Ledger;
  tools?: Partial<AgentTools>;
  creditPricing?: CreditPricing;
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

  async run(input: { threadId: string; input: string }): Promise<AgentRunResult> {
    if (!input.threadId) throw new Error("run 需要 threadId");
    return this.execute(input.threadId, { userInput: input.input });
  }

  async resume(input: { threadId: string; resume: Resume }): Promise<AgentRunResult> {
    // LangGraph 的 Command 泛型带着节点名联合；运行时边界统一收窄一次。
    return this.execute(threadIdOrThrow(input.threadId), new Command({ resume: input.resume }) as unknown);
  }

  /** render 回调专用：只接受 render resume，避免前端误用。 */
  async resumeRender(input: {
    threadId: string;
    resume: unknown;
  }): Promise<AgentRunResult> {
    return this.resume({
      threadId: input.threadId,
      resume: parseRenderResume(input.resume),
    });
  }

  async getState(threadId: string): Promise<AgentStateType> {
    const snapshot = await this.graph.getState({
      configurable: { thread_id: threadId },
    });
    return snapshot.values as AgentStateType;
  }

  private async execute(threadId: string, graphInput: unknown): Promise<AgentRunResult> {
    const config = { configurable: { thread_id: threadId } };
    let interruptValue: unknown = null;

    // graph.stream 的重载类型与 Command 泛型耦合；这里只把运行时值透传，边界外已校验。
    const stream = await (this.graph.stream as (input: unknown, options: unknown) => Promise<AsyncIterable<unknown>>)(
      graphInput,
      { ...config, streamMode: "updates" },
    );

    for await (const chunk of stream) {
      const record = chunk as unknown as Record<string, unknown>;
      const rawInterrupts = record[INTERRUPT];
      if (Array.isArray(rawInterrupts) && rawInterrupts.length > 0) {
        const last = rawInterrupts.at(-1);
        if (isRecord(last) && "value" in last) interruptValue = last.value;
      }
    }

    const snapshot = await this.graph.getState({ configurable: { thread_id: threadId } });
    const state = snapshot.values as AgentStateType;

    if (interruptValue !== null) {
      return {
        threadId,
        status: "interrupt",
        interrupt: parseAgentInterrupt(interruptValue),
        state,
      };
    }

    return {
      threadId,
      status: state.abortReason ? "aborted" : "completed",
      state,
    };
  }
}

export function createAgent(options: CreateAgentOptions = {}): AgentRuntime {
  const tools: AgentTools = {
    tts: (options.tools?.tts ?? new FakeTtsTool()) as TtsTool,
    render: (options.tools?.render ?? new FakeRenderTool()) as RenderTool,
    verify: (options.tools?.verify ?? new FakeVerifyTool()) as VerifyTool,
    goodVido: (options.tools?.goodVido ?? new FakeCreativeBriefTool()) as CreativeBriefTool,
  };

  const deps: AgentDeps = {
    model: options.model ?? requireChatModelFromEnv(),
    ledger: options.ledger ?? new MockLedger(),
    tools,
    ...(options.creditPricing ? { creditPricing: options.creditPricing } : {}),
    ...(options.now ? { now: options.now } : {}),
  };

  return new AgentRuntime(deps);
}
