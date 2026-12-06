/**
 * 幂等扣费（design §15.1）。
 *
 * callId = sha256(threadId + node + round + inputHash)，由 llm/structured.ts 生成。
 * LangGraph 在 resume 时会重放节点，所以扣费必须按 callId 去重；同一 callId 只扣一次。
 */

export interface ChatUsageLike {
  in: number;
  out: number;
}

export interface CreditPricing {
  /** 每 1000 input token 扣多少积分。 */
  inputPer1k: number;
  /** 每 1000 output token 扣多少积分。 */
  outputPer1k: number;
}

/** design §15.3：1 积分 = 1000 tokens；模型价目表可覆盖。 */
export const DEFAULT_CREDIT_PRICING: CreditPricing = {
  inputPer1k: 1,
  outputPer1k: 1,
};

export function roundCredits(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function creditsForUsage(usage: ChatUsageLike, pricing: CreditPricing = DEFAULT_CREDIT_PRICING): number {
  return roundCredits((usage.in / 1000) * pricing.inputPer1k + (usage.out / 1000) * pricing.outputPer1k);
}

export type UsageReason = "llm" | "platform" | "refund" | "grant";

export interface ChargeInput {
  callId: string;
  threadId: string;
  node: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  credits: number;
  /** 系统重试不计费时 credits=0，但平台成本仍记录（design §15.3）。 */
  platformCostUsd?: number;
  reason?: UsageReason;
  createdAt?: number;
}

/** design §15.2 的记录结构。 */
export interface UsageEvent {
  id: string;
  threadId: string;
  node: string;
  callId: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  credits: number;
  balanceAfter: number;
  platformCostUsd: number;
  reason: UsageReason;
  createdAt: number;
}

export interface ChargeResult {
  charged: boolean;
  duplicate: boolean;
  event: UsageEvent;
  balanceAfter: number;
}

export interface Ledger {
  /**
   * 允许同步 Mock 或异步数据库实现；调用方必须 await。
   * 唯一键是 callId，重复调用返回第一次的 event。
   */
  chargeOnce(input: ChargeInput): ChargeResult | Promise<ChargeResult>;
  has(callId: string): boolean;
  getBalance(): number;
}

export class InsufficientCreditsError extends Error {
  readonly callId: string;
  readonly required: number;
  readonly balance: number;

  constructor(callId: string, required: number, balance: number) {
    super(`积分不足：需要 ${required}，余额 ${balance}（callId=${callId}）`);
    this.name = "InsufficientCreditsError";
    this.callId = callId;
    this.required = required;
    this.balance = balance;
  }
}

export interface MockLedgerOptions {
  initialBalance?: number;
  now?: () => number;
}

/**
 * 内存版账本，用于本地开发和测试。
 *
 * - 同一个 callId 重放：直接返回第一次的 event，不重复扣减。
 * - 余额不足：抛错，不落 event（不允许透支）。
 */
export class MockLedger implements Ledger {
  private readonly byCallId = new Map<string, UsageEvent>();
  private readonly events: UsageEvent[] = [];
  private readonly now: () => number;
  private balance: number;
  private sequence = 0;
  private duplicates = 0;

  constructor(options: MockLedgerOptions = {}) {
    this.balance = options.initialBalance ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  chargeOnce(input: ChargeInput): ChargeResult {
    const existing = this.byCallId.get(input.callId);
    if (existing) {
      this.duplicates += 1;
      return {
        charged: false,
        duplicate: true,
        event: existing,
        balanceAfter: this.balance,
      };
    }

    const credits = roundCredits(input.credits);
    if (credits < 0) throw new Error(`credits 不能为负：${credits}`);
    if (credits > this.balance) {
      throw new InsufficientCreditsError(input.callId, credits, this.balance);
    }

    this.balance = roundCredits(this.balance - credits);
    this.sequence += 1;

    const event: UsageEvent = {
      id: `use_${String(this.sequence).padStart(6, "0")}`,
      threadId: input.threadId,
      node: input.node,
      callId: input.callId,
      model: input.model,
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      credits,
      balanceAfter: this.balance,
      platformCostUsd: input.platformCostUsd ?? 0,
      reason: input.reason ?? "llm",
      createdAt: input.createdAt ?? this.now(),
    };

    this.byCallId.set(input.callId, event);
    this.events.push(event);

    return { charged: true, duplicate: false, event, balanceAfter: this.balance };
  }

  has(callId: string): boolean {
    return this.byCallId.has(callId);
  }

  getBalance(): number {
    return this.balance;
  }

  /** 本地充值（M1 /billing/topup 用）；不写 usage event，不算消费。 */
  grant(credits: number): number {
    if (!Number.isFinite(credits) || credits <= 0) throw new Error(`充值积分必须为正数：${credits}`);
    this.balance = roundCredits(this.balance + credits);
    return this.balance;
  }

  /** 测试/看板用：唯一扣费次数（不是调用次数）。 */
  get chargeCount(): number {
    return this.events.filter((event) => event.reason === "llm").length;
  }

  get duplicateCount(): number {
    return this.duplicates;
  }

  get totalCredits(): number {
    return roundCredits(this.events.reduce((sum, event) => sum + event.credits, 0));
  }

  listEvents(): readonly UsageEvent[] {
    return [...this.events];
  }
}
