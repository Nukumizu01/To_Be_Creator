/**
 * 测试用假模型：按 schemaName 返回录制好的结构化输出，并复用真实的 Zod 校验。
 *
 * 它只替代“网络 + 模型”，不替代 structured.ts / script-rules.ts。
 */

import {
  LlmOutputError,
  StructuredOutputError,
  type AgentRunResult,
  type AgentRuntime,
  type ChatCompletionRequest,
  type ChatMessage,
  type ChatModel,
  type ChatUsage,
} from "../src/index.js";
import type { VideoSpec } from "@video/spec";

/**
 * 新图首轮会停在 discuss；测试用这句 resume 明确「开始生成」，进入 confirm_brief。
 */
export async function startFromDiscuss(
  agent: AgentRuntime,
  threadId: string,
  text = "开始生成",
): Promise<AgentRunResult> {
  return agent.resume({
    threadId,
    resume: { kind: "discuss", text, start: true, idempotencyKey: `${threadId}_discuss_start` },
  });
}

/**
 * 新图在 validate 后会停在 await_render；测试用空 mp4 路径 + 从 Spec 派生的
 * timeline 直接 resume，避免每个测试重复写这段。
 */
export async function resumeRenderDone(
  agent: AgentRuntime,
  threadId: string,
  spec: VideoSpec,
): Promise<AgentRunResult> {
  const chapter = spec.chapters[0]!;
  const words = chapter.measurement.words;
  const total = chapter.measurement.asset.durationSamples;
  const timeline = chapter.shots.map((shot, index) => {
    const next = chapter.shots[index + 1];
    return {
      shotId: shot.id,
      startSample: words[shot.fromWord]!.startSample,
      endSample: next ? words[next.fromWord]!.startSample : total,
    };
  });
  return agent.resumeRender({
    threadId,
    resume: { kind: "render", status: "done", mp4: "out/test-final.mp4", timeline },
  });
}

export type FakeHandler = (request: ChatCompletionRequest<unknown>, callIndex: number) => unknown;

export class FakeChatModel implements ChatModel {
  readonly id = "fake:scripted";
  readonly calls: Array<{ schemaName: string; messages: ChatMessage[]; system: string }> = [];
  structuredFailures = 0;
  outputParseFailures = 0;

  private readonly handlers: Record<string, FakeHandler>;
  private readonly counts = new Map<string, number>();

  constructor(handlers: Record<string, FakeHandler>) {
    this.handlers = handlers;
  }

  async complete<T>(
    request: ChatCompletionRequest<T>,
  ): Promise<{ data: T; usage: ChatUsage; raw: string }> {
    this.calls.push({
      schemaName: request.schemaName,
      messages: request.messages,
      system: request.system,
    });

    const handler = this.handlers[request.schemaName];
    if (!handler) {
      throw new Error(`FakeChatModel 没有为 ${request.schemaName} 配置 handler`);
    }

    const index = this.counts.get(request.schemaName) ?? 0;
    this.counts.set(request.schemaName, index + 1);

    const rawValue = handler(request as ChatCompletionRequest<unknown>, index);
    const usage: ChatUsage = { in: 1000, out: 500, costUsd: 0.0002 };

    if (typeof rawValue === "string") {
      this.outputParseFailures += 1;
      throw new LlmOutputError("模型输出不是合法 JSON", rawValue, usage);
    }

    const parsed = request.schema.safeParse(rawValue);
    if (!parsed.success) {
      this.structuredFailures += 1;
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("；");
      throw new StructuredOutputError(
        `结构化输出未通过 Zod 校验：${issues}`,
        JSON.stringify(rawValue),
        usage,
        issues,
      );
    }

    return { data: parsed.data, usage, raw: JSON.stringify(rawValue) };
  }

  callsFor(schemaName: string): number {
    return this.counts.get(schemaName) ?? 0;
  }
}
