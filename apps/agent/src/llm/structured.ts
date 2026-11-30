/**
 * 结构化输出 + Zod 校验 + 失败重试（design §7）。
 *
 * 策略顺序：provider 优先走原生 JSON Schema；失败后把 Zod 错误回喂，最多重试 2 次。
 * 每次真正发出的模型调用都按 callId 幂等扣费（design §15.1）。
 */

import { createHash } from "node:crypto";
import type { z } from "zod";
import {
  AGENT_LIMITS,
  assertLlmCallAllowed,
  type LlmCallBudget,
} from "../budgets.js";
import {
  creditsForUsage,
  DEFAULT_CREDIT_PRICING,
  InsufficientCreditsError,
  type CreditPricing,
  type Ledger,
} from "../ledger/ledger.js";
import {
  isRecoverableLlmError,
  type ChatMessage,
  type ChatModel,
  type ChatUsage,
} from "./provider.js";

export interface StructuredCallOptions<T> {
  model: ChatModel;
  ledger: Ledger;
  threadId: string;
  /** 节点名，进 callId 与 UsageEvent。 */
  node: string;
  /** 同一节点内的第几轮（script 的重写轮次也算）。 */
  round: number;
  budget: LlmCallBudget;
  system: string;
  messages: ChatMessage[];
  schema: z.ZodType<T>;
  schemaName: string;
  maxRetries?: number;
  temperature?: number;
  maxTokens?: number;
  creditPricing?: CreditPricing;
  signal?: AbortSignal;
  now?: () => number;
}

export interface StructuredCallResult<T> {
  data: T;
  /** 实际发出的模型调用次数（含 schema 失败重试）。 */
  attempts: number;
  usage: ChatUsage;
  callIds: string[];
}

function addUsage(total: ChatUsage, usage: ChatUsage): ChatUsage {
  return {
    in: total.in + usage.in,
    out: total.out + usage.out,
    costUsd: total.costUsd + usage.costUsd,
  };
}

function hashCallId(input: {
  threadId: string;
  node: string;
  round: number;
  /** schema 重试序号；同一次节点重放会依次得到相同序号，因此幂等性不变。 */
  schemaAttempt: number;
  schemaName: string;
  system: string;
  messages: ChatMessage[];
}): string {
  const canonical = JSON.stringify({
    threadId: input.threadId,
    node: input.node,
    round: input.round,
    schemaAttempt: input.schemaAttempt,
    schemaName: input.schemaName,
    system: input.system,
    messages: input.messages,
  });
  return `llm_${createHash("sha256").update(canonical).digest("hex")}`;
}

/**
 * 调模型并拿到通过 Zod 的数据。
 *
 * 注意：callId 只由 threadId/node/round/input 决定，不包含时间戳。
 * 因此 interrupt replay 重放同一节点时，同一输入会得到同一 callId，账本只扣一次。
 */
export async function callStructured<T>(
  options: StructuredCallOptions<T>,
): Promise<StructuredCallResult<T>> {
  if (!options.threadId) throw new Error("callStructured 需要 threadId（用于幂等扣费）");

  const maxRetries = options.maxRetries ?? AGENT_LIMITS.maxSchemaRetries;
  const pricing = options.creditPricing ?? DEFAULT_CREDIT_PRICING;
  const baseMessages = options.messages;

  let feedback: string | null = null;
  let lastRaw = "";
  let attempts = 0;
  let usage: ChatUsage = { in: 0, out: 0, costUsd: 0 };
  const callIds: string[] = [];

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    assertLlmCallAllowed(options.budget);
    options.budget.used += 1;
    attempts += 1;

    const messages: ChatMessage[] = feedback
      ? [
          ...baseMessages,
          { role: "assistant", content: lastRaw.slice(0, 4000) },
          {
            role: "user",
            content: `上一次输出未通过结构校验：${feedback}\n请修正这些问题，只输出完整的 JSON 对象。`,
          },
        ]
      : baseMessages;

    const callId = hashCallId({
      threadId: options.threadId,
      node: options.node,
      round: options.round,
      schemaAttempt: attempt,
      schemaName: options.schemaName,
      system: options.system,
      messages,
    });
    callIds.push(callId);

    // design §15：余额到 0 就停在“下一个 LLM 调用之前”，不要先花再报错。
    const balance = options.ledger.getBalance();
    if (balance <= 0) {
      throw new InsufficientCreditsError(callId, 0, balance);
    }

    try {
      const response = await options.model.complete({
        system: options.system,
        messages,
        schema: options.schema,
        schemaName: options.schemaName,
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });

      usage = addUsage(usage, response.usage);
      await options.ledger.chargeOnce({
        callId,
        threadId: options.threadId,
        node: options.node,
        model: options.model.id,
        tokensIn: response.usage.in,
        tokensOut: response.usage.out,
        credits: creditsForUsage(response.usage, pricing),
        platformCostUsd: response.usage.costUsd,
        reason: "llm",
        ...(options.now ? { createdAt: options.now() } : {}),
      });

      return { data: response.data, attempts, usage, callIds };
    } catch (error) {
      if (isRecoverableLlmError(error)) {
        usage = addUsage(usage, error.usage);
        await options.ledger.chargeOnce({
          callId,
          threadId: options.threadId,
          node: options.node,
          model: options.model.id,
          tokensIn: error.usage.in,
          tokensOut: error.usage.out,
          credits: creditsForUsage(error.usage, pricing),
          platformCostUsd: error.usage.costUsd,
          reason: "llm",
          ...(options.now ? { createdAt: options.now() } : {}),
        });

        feedback = error instanceof Error ? error.message : String(error);
        lastRaw = error.raw;
        if (attempt < maxRetries) continue;
      }
      throw error;
    }
  }

  // 循环必然 return 或 throw；这里只为类型收窄。
  throw new Error("callStructured 未产生结果");
}
