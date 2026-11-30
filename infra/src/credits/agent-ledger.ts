/**
 * 给 apps/agent（Agent 线）的 Ledger 适配器。
 *
 * 目标：apps/agent 不改一行，用 `AgentDeps.ledger` 直接注入即可换成 SQLite 账本。
 * 对齐点（见 apps/agent/src/ledger/ledger.ts）：
 *   - callId 原样透传（`llm_<sha256>`），适配器不重写、不截断；
 *   - threadId → usage_events.project_id（试用券按 thread 绑定）；
 *   - credits（4 位小数 number）→ 整数微积分，只在边界换算一次；
 *   - platformCostUsd → 整数微美元（1 USD = 1_000_000）落 provider_cost_micro_usd；
 *   - 余额不足抛 `InsufficientCreditsError` 形状的错误，可注入 agent 的构造器保证 instanceof。
 *
 * 不做：refund / grant（属于运维动作，不在 Agent 调用链上）。
 */
import {
  InsufficientCreditsError as LedgerInsufficientCreditsError,
} from "./ledger.js";
import type { Ledger, UsageEvent } from "./ledger.js";
import { MICRO_PER_CREDIT } from "./units.js";

export type AgentUsageReason = "llm" | "platform" | "refund" | "grant";

/** 与 apps/agent/src/ledger/ledger.ts 的 ChargeInput 同构。 */
export interface AgentChargeInput {
  callId: string;
  threadId: string;
  node: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  credits: number;
  platformCostUsd?: number;
  reason?: AgentUsageReason;
  createdAt?: number;
}

/** 与 apps/agent 的 UsageEvent 同构。 */
export interface AgentUsageEvent {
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
  reason: AgentUsageReason;
  createdAt: number;
}

export interface AgentChargeResult {
  charged: boolean;
  duplicate: boolean;
  event: AgentUsageEvent;
  balanceAfter: number;
}

/** 与 apps/agent 的 Ledger 接口同构。 */
export interface AgentLedger {
  chargeOnce(input: AgentChargeInput): AgentChargeResult;
  has(callId: string): boolean;
  getBalance(): number;
}

const MICRO_USD_PER_USD = 1_000_000;

/**
 * 占位汇率：1 USD = 100 积分。
 *
 * 只用于把 Agent 传来的 `platformCostUsd` 折算成 `platform_cost_micro`（内部核算口径）；
 * **不影响** 用户余额、`usage_events.credits_micro`、`balance_after_micro`。
 * 原始供应商成本另存 `provider_cost_micro_usd`（整数微美元），trace 也保留原始值。
 * M1 实测后校准；调用方可传 `platformCostMicroPerUsd` 覆盖。
 */
export const PLACEHOLDER_RATE = {
  label: "PLACEHOLDER_RATE",
  microPerUsd: 1_000_000,
  creditsPerUsd: 100,
} as const;

export class AgentInsufficientCreditsError extends Error {
  override readonly name = "InsufficientCreditsError";
  readonly callId: string;
  readonly required: number;
  readonly balance: number;

  constructor(callId: string, required: number, balance: number) {
    super(`积分不足：需要 ${required}，余额 ${balance}（callId=${callId}）`);
    this.callId = callId;
    this.required = required;
    this.balance = balance;
  }
}

export interface AgentLedgerAdapterOptions {
  ledger: Ledger;
  /** 扣费账户（与 thread 的归属用户一致） */
  userId: string;
  /** 该 Agent 会话的 threadId；用于 getBalance 计算本 thread 可用的试用券 */
  threadId?: string;
  /**
   * 强烈建议传入 apps/agent 的 InsufficientCreditsError 构造器，
   * 保证 agent 侧 `instanceof InsufficientCreditsError` 成立。
   */
  createInsufficientCreditsError?: (callId: string, required: number, balance: number) => Error;
  /** 1 USD 折多少微积分（平台成本内部核算占位；默认 1 USD = 100 积分） */
  platformCostMicroPerUsd?: number;
  now?: () => number;
}

export class SqlAgentLedger implements AgentLedger {
  readonly #ledger: Ledger;
  readonly #userId: string;
  readonly #threadId: string | undefined;
  readonly #createError: ((callId: string, required: number, balance: number) => Error) | undefined;
  readonly #microPerUsd: number;
  readonly #now: () => number;

  constructor(options: AgentLedgerAdapterOptions) {
    if (!options.userId) throw new Error("SqlAgentLedger 需要 userId");
    this.#ledger = options.ledger;
    this.#userId = options.userId;
    this.#threadId = options.threadId;
    this.#createError = options.createInsufficientCreditsError;
    this.#microPerUsd = options.platformCostMicroPerUsd ?? PLACEHOLDER_RATE.microPerUsd;
    this.#now = options.now ?? (() => Date.now());
    if (!Number.isSafeInteger(this.#microPerUsd) || this.#microPerUsd <= 0) {
      throw new Error(`platformCostMicroPerUsd 必须是正整数: ${this.#microPerUsd}`);
    }
  }

  /** 可用额度（付费 + 本 thread 的试用券），返回 4 位小数积分。 */
  getBalance(): number {
    return microToCredits(this.#ledger.availableMicro(this.#userId, this.#threadId));
  }

  has(callId: string): boolean {
    return this.#ledger.hasCallId(callId);
  }

  chargeOnce(input: AgentChargeInput): AgentChargeResult {
    const reason = input.reason ?? "llm";
    if (reason === "refund" || reason === "grant") {
      throw new Error(`SqlAgentLedger 不处理 reason=${reason}（退款/发放走运维账本接口）`);
    }
    if (this.#threadId && input.threadId !== this.#threadId) {
      throw new Error(
        `threadId 不一致：adapter=${this.#threadId}，input=${input.threadId}（余额会算错）`,
      );
    }

    if (reason === "platform") {
      if (input.credits !== 0) {
        throw new Error(`reason=platform 时 credits 必须为 0，收到 ${input.credits}`);
      }
      const usd = input.platformCostUsd ?? 0;
      if (!(usd > 0)) throw new Error("reason=platform 需要 platformCostUsd > 0");

      const result = this.#ledger.recordPlatformRetry({
        callId: input.callId,
        userId: this.#userId,
        tokens: { in: input.tokensIn, out: input.tokensOut },
        // 平台成本（积分口径）按占位汇率折算；只用于内部核算。
        platformCost: Math.max(1, Math.round(usd * this.#microPerUsd)),
        providerCostMicroUsd: usdToMicroUsd(usd),
        node: input.node,
        model: input.model,
        projectId: input.threadId,
      });
      return this.#result(input, result.status === "recorded");
    }

    const micro = creditsToMicro(input.credits, input.callId);
    let charged: boolean;
    try {
      const result = this.#ledger.chargeOnce(
        input.callId,
        { in: input.tokensIn, out: input.tokensOut },
        micro,
        {
          userId: this.#userId,
          node: input.node,
          model: input.model,
          projectId: input.threadId,
          providerCostMicroUsd: usdToMicroUsd(input.platformCostUsd ?? 0),
        },
      );
      charged = result.status === "charged";
    } catch (error) {
      if (error instanceof LedgerInsufficientCreditsError) {
        throw this.#insufficient(input.callId, error);
      }
      throw error;
    }

    return this.#result(input, charged);
  }

  #result(input: AgentChargeInput, charged: boolean): AgentChargeResult {
    const stored = this.#ledger.getEventByCallId(input.callId);
    if (!stored) throw new Error(`账本事件缺失: ${input.callId}`);
    // Agent 的 balanceAfter 是“还能花多少”，必须含本 thread 的试用券。
    const balanceAfter = microToCredits(
      this.#ledger.availableMicro(this.#userId, input.threadId),
    );
    return {
      charged,
      duplicate: !charged,
      event: { ...toAgentEvent(stored, input), balanceAfter },
      balanceAfter,
    };
  }

  #insufficient(callId: string, error: LedgerInsufficientCreditsError): Error {
    const required = microToCredits(error.requiredMicro);
    const balance = microToCredits(error.balanceMicro + error.trialMicro);
    if (this.#createError) return this.#createError(callId, required, balance);
    return new AgentInsufficientCreditsError(callId, required, balance);
  }
}

export function createAgentLedger(options: AgentLedgerAdapterOptions): AgentLedger {
  return new SqlAgentLedger(options);
}

function toAgentEvent(event: UsageEvent, input: AgentChargeInput): AgentUsageEvent {
  return {
    id: event.id,
    threadId: event.projectId ?? input.threadId,
    node: event.node,
    callId: event.callId,
    model: event.model ?? input.model,
    tokensIn: event.tokensIn,
    tokensOut: event.tokensOut,
    credits: event.creditsMicro === 0 ? 0 : microToCredits(-event.creditsMicro),
    balanceAfter: microToCredits(event.balanceAfterMicro),
    platformCostUsd: event.providerCostMicroUsd / MICRO_USD_PER_USD,
    reason: event.reason,
    createdAt: event.createdAt,
  };
}

/** 4 位小数积分 → 整数微积分；超精度直接拒绝，不静默四舍五入。 */
export function creditsToMicro(credits: number, callId = ""): number {
  if (!Number.isFinite(credits) || credits < 0) {
    throw new Error(`credits 必须是非负有限数: ${credits}（callId=${callId}）`);
  }
  const micro = Math.round(credits * MICRO_PER_CREDIT);
  if (!Number.isSafeInteger(micro)) throw new Error(`credits 超出安全范围: ${credits}`);
  if (Math.abs(credits - micro / MICRO_PER_CREDIT) > 1e-9) {
    throw new Error(`credits 最多 4 位小数: ${credits}（callId=${callId}）`);
  }
  return micro;
}

export function microToCredits(micro: number): number {
  if (!Number.isSafeInteger(micro)) throw new Error(`微积分必须是整数: ${micro}`);
  return micro / MICRO_PER_CREDIT;
}

export function usdToMicroUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd < 0) throw new Error(`USD 金额必须是非负有限数: ${usd}`);
  const micro = Math.round(usd * MICRO_USD_PER_USD);
  if (!Number.isSafeInteger(micro)) throw new Error(`USD 金额超出安全范围: ${usd}`);
  return micro;
}
