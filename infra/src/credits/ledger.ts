/**
 * 积分账本 —— 全仓唯一允许写 credits / usage_events 的模块。
 *
 * 三条硬规则（对应 design-v1.0 §15.1）：
 *   1. 幂等：usage_events.call_id 是唯一键；同一 callId 无论调多少次只落一条、只扣一次。
 *   2. 不透支：扣减是单条 `UPDATE ... WHERE balance_micro >= ?`，配合列级 CHECK，
 *      并发下要么扣成功要么整事务回滚，不存在负余额。
 *   3. 原子：幂等键占用 + 余额扣减 + 事件落库在同一个 BEGIN IMMEDIATE 事务里，
 *      没有"扣了钱没记账"或"记了账没扣钱"的中间态。
 *
 * 试用券（封顶券）：credits.trial_micro，绑定到首次消费的 project，只能用于该项目，
 * 上限 = trial_cap_micro；券不够时回落到付费余额，永不产生负余额。
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../db/open.js";
import { withBusyRetry, withTransaction } from "../db/tx.js";
import {
  type CreditInput,
  type MicroCredit,
  type TokenUsage,
  assertTokenUsage,
  formatMicro,
  parseCredits,
} from "./units.js";

export type UsageReason = "llm" | "platform" | "refund" | "grant";

export interface Account {
  userId: string;
  /** 付费余额（整数微积分，>= 0） */
  balanceMicro: number;
  /** 试用券剩余（整数微积分，>= 0） */
  trialMicro: number;
  /** 试用券封顶值（0 表示没有券） */
  trialCapMicro: number;
  /** 试用券绑定的项目；null = 尚未绑定 */
  trialProjectId: string | null;
  version: number;
  updatedAt: number;
}

export interface ChargeContext {
  userId: string;
  /** 计费节点名（用于 trace / 明细，如 "script"） */
  node: string;
  model?: string;
  jobId?: string;
  projectId?: string;
  /** 是否允许使用试用券（默认 true） */
  allowTrial?: boolean;
  /** 供应商成本（整数微美元，1 USD = 1_000_000）；只记账，不参与扣费 */
  providerCostMicroUsd?: number;
}

export interface ChargeResult {
  status: "charged" | "duplicate";
  eventId: string;
  callId: string;
  chargedMicro: number;
  paidMicro: number;
  trialMicro: number;
  balanceAfterMicro: number;
  trialAfterMicro: number;
  /** true = 该 callId 之前已入账（本次没有扣费） */
  duplicate: boolean;
  /** duplicate 且请求参数与历史事件不一致：说明调用方 callId 生成有 bug，必须告警 */
  mismatch: boolean;
}

export interface UsageEvent {
  id: string;
  callId: string;
  userId: string;
  projectId: string | null;
  jobId: string | null;
  node: string;
  model: string | null;
  reason: UsageReason;
  tokensIn: number;
  tokensOut: number;
  creditsMicro: number;
  paidMicro: number;
  trialMicro: number;
  balanceAfterMicro: number;
  trialAfterMicro: number;
  platformCostMicro: number;
  /** 供应商成本（整数微美元）；llm/platform 行都可能非 0，与扣费无关 */
  providerCostMicroUsd: number;
  createdAt: number;
}

export class LedgerError extends Error {
  override readonly name: string = "LedgerError";
}

export class AccountNotFoundError extends LedgerError {
  override readonly name = "AccountNotFoundError";
  constructor(readonly userId: string) {
    super(`积分账户不存在: ${userId}`);
  }
}

export class InsufficientCreditsError extends LedgerError {
  override readonly name = "InsufficientCreditsError";
  readonly code = "INSUFFICIENT_CREDITS";
  constructor(
    readonly requiredMicro: number,
    readonly balanceMicro: number,
    readonly trialMicro: number,
  ) {
    super(
      `余额不足：需要 ${formatMicro(requiredMicro)} 积分，可用 ${formatMicro(
        balanceMicro + trialMicro,
      )}（付费 ${formatMicro(balanceMicro)} + 试用 ${formatMicro(trialMicro)}）`,
    );
  }
}

export class IdempotencyConflictError extends LedgerError {
  override readonly name = "IdempotencyConflictError";
  readonly code = "IDEMPOTENCY_CONFLICT";
  constructor(
    readonly callId: string,
    readonly existingReason: UsageReason,
    readonly incomingReason: UsageReason,
  ) {
    super(`callId ${callId} 已用于 reason=${existingReason}，不能再用作 reason=${incomingReason}`);
  }
}

export interface LedgerOptions {
  now?: () => number;
  newId?: () => string;
}

interface AccountRow {
  user_id: string;
  balance_micro: number;
  trial_micro: number;
  trial_cap_micro: number;
  trial_project_id: string | null;
  version: number;
  updated_at: number;
}

interface UsageRow {
  id: string;
  call_id: string;
  user_id: string;
  project_id: string | null;
  job_id: string | null;
  node: string;
  model: string | null;
  reason: UsageReason;
  tokens_in: number;
  tokens_out: number;
  credits_micro: number;
  paid_micro: number;
  trial_micro: number;
  balance_after_micro: number;
  trial_after_micro: number;
  platform_cost_micro: number;
  provider_cost_micro_usd: number;
  created_at: number;
}

/** 写库用的 camelCase 形状（与 UsageEvent 同构，少 project_id 映射负担） */
interface NewUsageEvent {
  id: string;
  callId: string;
  userId: string;
  projectId: string | null;
  jobId: string | null;
  node: string;
  model: string | null;
  reason: UsageReason;
  tokensIn: number;
  tokensOut: number;
  creditsMicro: number;
  paidMicro: number;
  trialMicro: number;
  balanceAfterMicro: number;
  trialAfterMicro: number;
  platformCostMicro: number;
  providerCostMicroUsd: number;
  createdAt: number;
}

function mapAccount(row: AccountRow): Account {
  return {
    userId: row.user_id,
    balanceMicro: row.balance_micro,
    trialMicro: row.trial_micro,
    trialCapMicro: row.trial_cap_micro,
    trialProjectId: row.trial_project_id,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row: UsageRow): UsageEvent {
  return {
    id: row.id,
    callId: row.call_id,
    userId: row.user_id,
    projectId: row.project_id,
    jobId: row.job_id,
    node: row.node,
    model: row.model,
    reason: row.reason,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    creditsMicro: row.credits_micro,
    paidMicro: row.paid_micro,
    trialMicro: row.trial_micro,
    balanceAfterMicro: row.balance_after_micro,
    trialAfterMicro: row.trial_after_micro,
    platformCostMicro: row.platform_cost_micro,
    providerCostMicroUsd: row.provider_cost_micro_usd,
    createdAt: row.created_at,
  };
}

export class Ledger {
  readonly #db: Db;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #statements = new Map<string, ReturnType<Db["prepare"]>>();

  constructor(db: Db, options: LedgerOptions = {}) {
    this.#db = db;
    this.#now = options.now ?? (() => Date.now());
    this.#newId = options.newId ?? (() => randomUUID());
  }

  #stmt(sql: string) {
    const cached = this.#statements.get(sql);
    if (cached) return cached;
    const prepared = this.#db.prepare(sql);
    this.#statements.set(sql, prepared);
    return prepared;
  }

  /** 建账户（幂等）。注册时调用；账本内部也会兜底。 */
  ensureAccount(userId: string): Account {
    withTransaction(this.#db, () => {
      this.#stmt("INSERT INTO credits (user_id, updated_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING")
        .run(userId, this.#now());
    });
    return this.getAccount(userId);
  }

  getAccount(userId: string): Account {
    const row = this.#stmt("SELECT * FROM credits WHERE user_id = ?").get(userId) as AccountRow | undefined;
    if (!row) throw new AccountNotFoundError(userId);
    return mapAccount(row);
  }

  /**
   * 预检：当前可用是否 >= 预估。不写库、不产生 usage_event。
   * 可用 = 付费余额 + 本项目可用的试用券剩余。
   */
  canAfford(userId: string, estimated: CreditInput, context: { projectId?: string } = {}): boolean {
    const need = parseCredits(estimated);
    const account = this.getAccount(userId);
    return this.#spendableTrial(account, need, context.projectId) + account.balanceMicro >= need;
  }

  /** 给 UI 用：可用额度（付费 + 本项目可用券）。 */
  availableMicro(userId: string, projectId?: string): number {
    const account = this.getAccount(userId);
    return account.balanceMicro + this.#spendableTrial(account, Number.MAX_SAFE_INTEGER, projectId);
  }

  #spendableTrial(account: Account, need: number, projectId: string | undefined): number {
    if (account.trialMicro <= 0) return 0;
    // 券必须绑定项目才能花：没有 projectId 时不能用券（避免券被跨项目花掉）。
    if (account.trialProjectId === null && projectId === undefined) return 0;
    if (account.trialProjectId !== null && account.trialProjectId !== projectId) return 0;
    return Math.min(account.trialMicro, need);
  }

  /**
   * 幂等扣费。同一 callId 调 N 次只扣 1 次。
   *
   * @param callId sha256(threadId + node + round + inputHash)（见 §15.1①）
   * @param tokens 本次 LLM 用量（只记账，不参与换算）
   * @param cost   本次应扣积分（4 位小数以内的十进制字符串，或整数积分）
   */
  chargeOnce(
    callId: string,
    tokens: TokenUsage,
    cost: CreditInput,
    context: ChargeContext,
  ): ChargeResult {
    assertCallId(callId);
    assertTokenUsage(tokens);
    const amount = parseCredits(cost);
    if (!context.userId) throw new LedgerError("chargeOnce 需要 context.userId");
    if (!context.node) throw new LedgerError("chargeOnce 需要 context.node（trace 归属）");
    const providerCostMicroUsd = assertMicroUsd(context.providerCostMicroUsd ?? 0, "providerCostMicroUsd");

    return withBusyRetry(() =>
      withTransaction(this.#db, () => {
        const existing = this.#findByCallId(callId);
        if (existing) {
          if (existing.reason !== "llm") {
            throw new IdempotencyConflictError(callId, existing.reason, "llm");
          }
          return this.#duplicateCharge(existing, amount, tokens);
        }

        const account = this.getAccount(context.userId);
        const trialBudget =
          context.allowTrial === false ? 0 : this.#spendableTrial(account, amount, context.projectId);
        const trialUsed = Math.min(trialBudget, account.trialMicro);
        const paidUsed = amount - trialUsed;

        if (paidUsed > account.balanceMicro) {
          throw new InsufficientCreditsError(amount, account.balanceMicro, account.trialMicro);
        }

        const eventId = this.#newId();
        const now = this.#now();
        const balanceAfter = account.balanceMicro - paidUsed;
        const trialAfter = account.trialMicro - trialUsed;

        // 先占住幂等键：并发下同一 callId 只可能有一条（UNIQUE 兜底）。
        this.#insertEvent({
          id: eventId,
          callId,
          userId: context.userId,
          projectId: context.projectId ?? null,
          jobId: context.jobId ?? null,
          node: context.node,
          model: context.model ?? null,
          reason: "llm",
          tokensIn: tokens.in,
          tokensOut: tokens.out,
          creditsMicro: -amount,
          paidMicro: paidUsed,
          trialMicro: trialUsed,
          balanceAfterMicro: balanceAfter,
          trialAfterMicro: trialAfter,
          platformCostMicro: 0,
          providerCostMicroUsd,
          createdAt: now,
        });

        // 原子扣减：余额或券不够时 changes=0，整个事务回滚（包括上面的事件）。
        const changed = this.#stmt(
          `UPDATE credits
              SET balance_micro = balance_micro - ?,
                  trial_micro   = trial_micro - ?,
                  trial_project_id = CASE WHEN ? > 0 THEN COALESCE(trial_project_id, ?) ELSE trial_project_id END,
                  version = version + 1,
                  updated_at = ?
            WHERE user_id = ?
              AND balance_micro >= ?
              AND trial_micro >= ?
              AND (? = 0 OR trial_project_id IS NULL OR trial_project_id = ?)`,
        ).run(
          paidUsed,
          trialUsed,
          trialUsed,
          context.projectId ?? null,
          now,
          context.userId,
          paidUsed,
          trialUsed,
          trialUsed,
          context.projectId ?? null,
        );

        if (ChangedCount(changed) !== 1) {
          throw new InsufficientCreditsError(amount, account.balanceMicro, account.trialMicro);
        }

        return {
          status: "charged" as const,
          eventId,
          callId,
          chargedMicro: amount,
          paidMicro: paidUsed,
          trialMicro: trialUsed,
          balanceAfterMicro: balanceAfter,
          trialAfterMicro: trialAfter,
          duplicate: false,
          mismatch: false,
        };
      }),
    );
  }

  #duplicateCharge(existing: UsageRow, amount: number, tokens: TokenUsage): ChargeResult {
    const mismatch =
      existing.credits_micro !== -amount ||
      existing.tokens_in !== tokens.in ||
      existing.tokens_out !== tokens.out;
    return {
      status: "duplicate",
      eventId: existing.id,
      callId: existing.call_id,
      chargedMicro: 0,
      paidMicro: 0,
      trialMicro: 0,
      balanceAfterMicro: existing.balance_after_micro,
      trialAfterMicro: existing.trial_after_micro,
      duplicate: true,
      mismatch,
    };
  }

  /**
   * 退款（按原扣费 callId）。同一笔只能退一次：退款事件的 callId 固定为
   * `refund:<原callId>`，靠唯一键幂等。
   */
  refund(
    callId: string,
    context: { userId?: string; node?: string; reason?: string } = {},
  ): { status: "refunded" | "duplicate"; eventId: string; refundedMicro: number; balanceAfterMicro: number; trialAfterMicro: number } {
    assertCallId(callId);
    const refundCallId = `refund:${callId}`;

    return withBusyRetry(() =>
      withTransaction(this.#db, () => {
        const already = this.#findByCallId(refundCallId);
        if (already) {
          if (already.reason !== "refund") throw new IdempotencyConflictError(refundCallId, already.reason, "refund");
          return {
            status: "duplicate" as const,
            eventId: already.id,
            refundedMicro: already.credits_micro,
            balanceAfterMicro: already.balance_after_micro,
            trialAfterMicro: already.trial_after_micro,
          };
        }

        const original = this.#findByCallId(callId);
        if (!original) throw new LedgerError(`退款失败：找不到扣费记录 ${callId}`);
        if (original.reason !== "llm") {
          throw new LedgerError(`退款失败：${callId} 的 reason=${original.reason}，只有 llm 扣费可退`);
        }
        if (context.userId && context.userId !== original.user_id) {
          throw new LedgerError(`退款失败：${callId} 属于 ${original.user_id}`);
        }
        if (original.credits_micro === 0) {
          throw new LedgerError(`退款失败：${callId} 金额为 0`);
        }

        const account = this.getAccount(original.user_id);
        const paidBack = original.paid_micro;
        const trialBack = original.trial_micro;
        const balanceAfter = account.balanceMicro + paidBack;
        const trialAfter = Math.min(account.trialCapMicro, account.trialMicro + trialBack);

        const changed = this.#stmt(
          `UPDATE credits
              SET balance_micro = balance_micro + ?,
                  trial_micro   = MIN(trial_cap_micro, trial_micro + ?),
                  version = version + 1,
                  updated_at = ?
            WHERE user_id = ?`,
        ).run(paidBack, trialBack, this.#now(), original.user_id);
        if (ChangedCount(changed) !== 1) throw new AccountNotFoundError(original.user_id);

        const eventId = this.#newId();
        this.#insertEvent({
          id: eventId,
          callId: refundCallId,
          userId: original.user_id,
          projectId: original.project_id,
          jobId: original.job_id,
          node: context.node ?? `refund:${original.node}`,
          model: original.model,
          reason: "refund",
          tokensIn: 0,
          tokensOut: 0,
          creditsMicro: paidBack + trialBack,
          paidMicro: paidBack,
          trialMicro: trialBack,
          balanceAfterMicro: balanceAfter,
          trialAfterMicro: trialAfter,
          platformCostMicro: 0,
          providerCostMicroUsd: original.provider_cost_micro_usd,
          createdAt: this.#now(),
        });

        return {
          status: "refunded" as const,
          eventId,
          refundedMicro: paidBack + trialBack,
          balanceAfterMicro: balanceAfter,
          trialAfterMicro: trialAfter,
        };
      }),
    );
  }

  /**
   * 发放积分。
   *   kind="paid" ：直接加余额（充值/补偿），callId 建议由订单号派生。
   *   kind="trial"：试用封顶券，每个用户只能发一次，callId 默认 `trial:<userId>`。
   */
  grant(
    userId: string,
    amount: CreditInput,
    context: { kind: "paid" | "trial"; callId?: string; projectId?: string; node?: string },
  ): { status: "granted" | "duplicate"; eventId: string; grantedMicro: number; balanceAfterMicro: number; trialAfterMicro: number } {
    const value = parseCredits(amount);
    if (value <= 0) throw new LedgerError("grant 金额必须 > 0");
    const callId = context.callId ?? (context.kind === "trial" ? `trial:${userId}` : this.#newId());

    return withBusyRetry(() =>
      withTransaction(this.#db, () => {
        const existing = this.#findByCallId(callId);
        if (existing) {
          if (existing.reason !== "grant") throw new IdempotencyConflictError(callId, existing.reason, "grant");
          return {
            status: "duplicate" as const,
            eventId: existing.id,
            grantedMicro: existing.credits_micro,
            balanceAfterMicro: existing.balance_after_micro,
            trialAfterMicro: existing.trial_after_micro,
          };
        }

        const account = this.getAccount(userId);
        if (context.kind === "trial" && account.trialCapMicro > 0) {
          throw new LedgerError(`用户 ${userId} 已经领过试用券（cap=${formatMicro(account.trialCapMicro)}），不能重复发放`);
        }
        const now = this.#now();
        const balanceAfter = context.kind === "paid" ? account.balanceMicro + value : account.balanceMicro;
        const trialAfter = context.kind === "trial" ? value : account.trialMicro;

        if (context.kind === "paid") {
          this.#stmt(
            "UPDATE credits SET balance_micro = balance_micro + ?, version = version + 1, updated_at = ? WHERE user_id = ?",
          ).run(value, now, userId);
        } else {
          this.#stmt(
            `UPDATE credits
                SET trial_micro = ?, trial_cap_micro = ?, trial_project_id = ?, version = version + 1, updated_at = ?
              WHERE user_id = ?`,
          ).run(value, value, context.projectId ?? null, now, userId);
        }

        const eventId = this.#newId();
        this.#insertEvent({
          id: eventId,
          callId,
          userId,
          projectId: context.projectId ?? null,
          jobId: null,
          node: context.node ?? (context.kind === "trial" ? "grant:trial" : "grant:paid"),
          model: null,
          reason: "grant",
          tokensIn: 0,
          tokensOut: 0,
          creditsMicro: value,
          paidMicro: context.kind === "paid" ? value : 0,
          trialMicro: context.kind === "trial" ? value : 0,
          balanceAfterMicro: balanceAfter,
          trialAfterMicro: trialAfter,
          platformCostMicro: 0,
          providerCostMicroUsd: 0,
          createdAt: now,
        });

        return {
          status: "granted" as const,
          eventId,
          grantedMicro: value,
          balanceAfterMicro: balanceAfter,
          trialAfterMicro: trialAfter,
        };
      }),
    );
  }

  /**
   * 系统重试记账：不扣用户积分（credits = 0），平台成本单独记，供内部核算。
   * @param platformCost 平台承担的成本（整数微积分，必须 > 0）
   */
  recordPlatformRetry(request: {
    callId: string;
    userId: string;
    tokens: TokenUsage;
    platformCost: CreditInput;
    node: string;
    model?: string;
    jobId?: string;
    projectId?: string;
    /** 供应商成本（整数微美元）；只记账，不参与扣费 */
    providerCostMicroUsd?: number;
  }): { status: "recorded" | "duplicate"; eventId: string; platformCostMicro: number; balanceAfterMicro: number } {
    assertCallId(request.callId);
    assertTokenUsage(request.tokens);
    const platformCost = parseCredits(request.platformCost);
    if (platformCost <= 0) throw new LedgerError("recordPlatformRetry 的 platformCost 必须 > 0");

    return withBusyRetry(() =>
      withTransaction(this.#db, () => {
        const existing = this.#findByCallId(request.callId);
        if (existing) {
          if (existing.reason !== "platform") {
            throw new IdempotencyConflictError(request.callId, existing.reason, "platform");
          }
          return {
            status: "duplicate" as const,
            eventId: existing.id,
            platformCostMicro: existing.platform_cost_micro,
            balanceAfterMicro: existing.balance_after_micro,
          };
        }

        const account = this.getAccount(request.userId);
        const eventId = this.#newId();
        this.#insertEvent({
          id: eventId,
          callId: request.callId,
          userId: request.userId,
          projectId: request.projectId ?? null,
          jobId: request.jobId ?? null,
          node: request.node,
          model: request.model ?? null,
          reason: "platform",
          tokensIn: request.tokens.in,
          tokensOut: request.tokens.out,
          creditsMicro: 0,
          paidMicro: 0,
          trialMicro: 0,
          balanceAfterMicro: account.balanceMicro,
          trialAfterMicro: account.trialMicro,
          platformCostMicro: platformCost,
          providerCostMicroUsd: assertMicroUsd(request.providerCostMicroUsd ?? 0, "providerCostMicroUsd"),
          createdAt: this.#now(),
        });

        return {
          status: "recorded" as const,
          eventId,
          platformCostMicro: platformCost,
          balanceAfterMicro: account.balanceMicro,
        };
      }),
    );
  }

  #findByCallId(callId: string): UsageRow | undefined {
    return this.#stmt("SELECT * FROM usage_events WHERE call_id = ?").get(callId) as UsageRow | undefined;
  }

  #insertEvent(row: NewUsageEvent): void {
    this.#stmt(
      `INSERT INTO usage_events
         (id, call_id, user_id, project_id, job_id, node, model, reason,
          tokens_in, tokens_out, credits_micro, paid_micro, trial_micro,
          balance_after_micro, trial_after_micro, platform_cost_micro,
          provider_cost_micro_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      row.id,
      row.callId,
      row.userId,
      row.projectId,
      row.jobId,
      row.node,
      row.model,
      row.reason,
      row.tokensIn,
      row.tokensOut,
      row.creditsMicro,
      row.paidMicro,
      row.trialMicro,
      row.balanceAfterMicro,
      row.trialAfterMicro,
      row.platformCostMicro,
      row.providerCostMicroUsd,
      row.createdAt,
    );
  }

  listUsage(filter: {
    userId?: string;
    jobId?: string;
    projectId?: string;
    reason?: UsageReason;
    callId?: string;
    limit?: number;
  } = {}): UsageEvent[] {
    const clauses: string[] = [];
    const params: (string | number | null)[] = [];
    if (filter.userId) {
      clauses.push("user_id = ?");
      params.push(filter.userId);
    }
    if (filter.jobId) {
      clauses.push("job_id = ?");
      params.push(filter.jobId);
    }
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.reason) {
      clauses.push("reason = ?");
      params.push(filter.reason);
    }
    if (filter.callId) {
      clauses.push("call_id = ?");
      params.push(filter.callId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(1, filter.limit ?? 200), 1000);
    const rows = this.#db
      .prepare(`SELECT * FROM usage_events ${where} ORDER BY created_at ASC, rowid ASC LIMIT ${limit}`)
      .all(...(params as never[])) as unknown as UsageRow[];
    return rows.map(mapEvent);
  }

  /** 汇总：扣费/退款/平台成本分别统计，用于对账。 */
  totals(filter: { userId?: string; projectId?: string; jobId?: string } = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const [column, value] of [
      ["user_id", filter.userId],
      ["project_id", filter.projectId],
      ["job_id", filter.jobId],
    ] as const) {
      if (value) {
        clauses.push(`${column} = ?`);
        params.push(value);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const row = this.#db
      .prepare(
        `SELECT
           COUNT(*) FILTER (WHERE reason = 'llm')      AS llm_count,
           COALESCE(SUM(CASE WHEN reason = 'llm' THEN -credits_micro END), 0) AS charged_micro,
           COALESCE(SUM(CASE WHEN reason = 'refund' THEN credits_micro END), 0) AS refunded_micro,
           COALESCE(SUM(platform_cost_micro), 0) AS platform_cost_micro,
           COALESCE(SUM(provider_cost_micro_usd), 0) AS provider_cost_micro_usd,
           COALESCE(SUM(CASE WHEN reason = 'grant' THEN credits_micro END), 0) AS granted_micro
         FROM usage_events ${where}`,
      )
      .get(...(params as never[])) as {
      llm_count: number;
      charged_micro: number;
      refunded_micro: number;
      platform_cost_micro: number;
      provider_cost_micro_usd: number;
      granted_micro: number;
    };
    return {
      llmCount: row.llm_count,
      chargedMicro: row.charged_micro,
      refundedMicro: row.refunded_micro,
      platformCostMicro: row.platform_cost_micro,
      providerCostMicroUsd: row.provider_cost_micro_usd,
      grantedMicro: row.granted_micro,
    };
  }

  /** 幂等键是否已存在（任意 reason）。 */
  hasCallId(callId: string): boolean {
    const row = this.#db.prepare("SELECT 1 AS found FROM usage_events WHERE call_id = ?").get(callId) as
      | { found: number }
      | undefined;
    return row !== undefined;
  }

  /** 按 callId 读事件（Agent 适配器在 duplicate 时需要原始金额）。 */
  getEventByCallId(callId: string): UsageEvent | null {
    const row = this.#findByCallId(callId);
    return row ? mapEvent(row) : null;
  }
}

function assertCallId(callId: string): void {
  if (typeof callId !== "string" || callId.trim().length === 0) {
    throw new LedgerError("callId 不能为空（幂等键）");
  }
  if (callId.length > 256) throw new LedgerError(`callId 过长（>256）: ${callId.slice(0, 32)}…`);
}

function assertMicroUsd(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new LedgerError(`${label} 必须是非负整数微美元，收到 ${String(value)}`);
  }
  return value;
}

/** node:sqlite 的 run() 返回 { changes }（number | bigint 视版本而定） */
function ChangedCount(result: { changes: number | bigint }): number {
  return typeof result.changes === "bigint" ? Number(result.changes) : result.changes;
}

export type { MicroCredit };
