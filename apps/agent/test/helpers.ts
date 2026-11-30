/**
 * 测试用假模型：按 schemaName 返回录制好的结构化输出，并复用真实的 Zod 校验。
 *
 * 它只替代“网络 + 模型”，不替代 structured.ts / script-rules.ts。
 */

import {
  LlmOutputError,
  StructuredOutputError,
  type ChatCompletionRequest,
  type ChatMessage,
  type ChatModel,
  type ChatUsage,
} from "../src/index.js";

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
