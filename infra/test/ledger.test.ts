import assert from "node:assert/strict";
import test from "node:test";
import {
  InsufficientCreditsError,
  IdempotencyConflictError,
  LedgerError,
  Ledger,
} from "../src/credits/ledger.js";
import { CreditAmountError } from "../src/credits/units.js";
import { memoryDb, balanceOf, seedUser, trialOf, usageCount } from "./helpers.js";

const ctx = { userId: "", node: "script" };

test("同一 callId 调 5 次：只扣 1 次、只落 1 条 usage_event", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 10_000 });
    const callId = "sha256:call-1";
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(ledger.chargeOnce(callId, { in: 100, out: 50 }, "0.5", { ...ctx, userId }));
    }

    assert.equal(results.filter((r) => r.status === "charged").length, 1);
    assert.equal(results.filter((r) => r.duplicate).length, 4);
    assert.equal(usageCount(db, userId), 1);
    assert.equal(usageCount(db, userId, "llm"), 1);
    assert.equal(balanceOf(db, userId), 10_000 - 5_000);
    assert.equal(results[0]!.balanceAfterMicro, 5_000);

    // 5 次返回值一致指向同一条事件
    assert.equal(new Set(results.map((r) => r.eventId)).size, 1);
  } finally {
    db.close();
  }
});

test("同 callId 参数不同：仍然只扣一次，但标记 mismatch（暴露调用方 bug）", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 10_000 });
    const first = ledger.chargeOnce("call-x", { in: 10, out: 5 }, "0.25", { ...ctx, userId });
    const second = ledger.chargeOnce("call-x", { in: 999, out: 5 }, "0.25", { ...ctx, userId });

    assert.equal(first.status, "charged");
    assert.equal(second.status, "duplicate");
    assert.equal(second.mismatch, true);
    assert.equal(balanceOf(db, userId), 10_000 - 2_500);
    assert.equal(usageCount(db, userId), 1);
  } finally {
    db.close();
  }
});

test("余额不足：canAfford=false，charge 抛 InsufficientCreditsError，不产生 usage_event", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 0 });
    assert.equal(ledger.canAfford(userId, "0.0001"), false);
    assert.equal(ledger.canAfford(userId, 1), false);

    assert.throws(
      () => ledger.chargeOnce("call-broke", { in: 100, out: 100 }, "1", { ...ctx, userId }),
      InsufficientCreditsError,
    );
    assert.equal(usageCount(db, userId), 0);
    assert.equal(balanceOf(db, userId), 0);
  } finally {
    db.close();
  }
});

test("恰好花光余额可以扣到 0；再扣 1 微积分失败", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 100 });
    assert.equal(ledger.canAfford(userId, "0.01"), true);
    const result = ledger.chargeOnce("call-exact", { in: 1, out: 1 }, "0.01", { ...ctx, userId });
    assert.equal(result.balanceAfterMicro, 0);
    assert.equal(balanceOf(db, userId), 0);

    assert.throws(
      () => ledger.chargeOnce("call-over", { in: 1, out: 1 }, "0.0001", { ...ctx, userId }),
      InsufficientCreditsError,
    );
    assert.equal(usageCount(db, userId), 1);
    assert.equal(balanceOf(db, userId), 0);
  } finally {
    db.close();
  }
});

test("浮点积分不入账", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 10_000 });
    assert.throws(
      () => ledger.chargeOnce("call-float", { in: 1, out: 1 }, 0.5 as never, { ...ctx, userId }),
      CreditAmountError,
    );
    assert.equal(usageCount(db, userId), 0);
    assert.equal(balanceOf(db, userId), 10_000);
  } finally {
    db.close();
  }
});

test("grant 付费积分 + 幂等", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 0 });
    const first = ledger.grant(userId, "10", { kind: "paid", callId: "topup:order-1" });
    const second = ledger.grant(userId, "10", { kind: "paid", callId: "topup:order-1" });

    assert.equal(first.status, "granted");
    assert.equal(second.status, "duplicate");
    assert.equal(balanceOf(db, userId), 100_000);
    assert.equal(usageCount(db, userId, "grant"), 1);
  } finally {
    db.close();
  }
});

test("试用封顶券：只花一次、绑定首个项目、超出回落余额、不发负余额", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 5_000 });

    const granted = ledger.grant(userId, "0.6", { kind: "trial" });
    assert.equal(granted.status, "granted");
    assert.equal(trialOf(db, userId), 6_000);
    assert.equal(balanceOf(db, userId), 5_000);

    // 没有项目上下文时不能用券（避免券被跨项目花掉）
    assert.equal(ledger.canAfford(userId, "0.6"), false);

    // 项目 p1：券出 6000，余额不动
    const charged = ledger.chargeOnce("p1:call-1", { in: 1, out: 1 }, "0.6", {
      ...ctx,
      userId,
      projectId: "p1",
    });
    assert.equal(charged.trialMicro, 6_000);
    assert.equal(charged.paidMicro, 0);
    assert.equal(charged.trialAfterMicro, 0);
    assert.equal(balanceOf(db, userId), 5_000);

    // 项目 p2：券已绑 p1，不能用；回落到付费余额
    const p2 = ledger.chargeOnce("p2:call-1", { in: 1, out: 1 }, "0.3", {
      ...ctx,
      userId,
      projectId: "p2",
    });
    assert.equal(p2.trialMicro, 0);
    assert.equal(p2.paidMicro, 3_000);
    assert.equal(balanceOf(db, userId), 2_000);

    // 第二次发券被拒绝（一个用户一次）
    assert.throws(() => ledger.grant(userId, "1", { kind: "trial", callId: "trial:manual" }), LedgerError);
    assert.equal(trialOf(db, userId), 0);
  } finally {
    db.close();
  }
});

test("试用券 + 付费混合扣费：两桶都在一条事件里对账", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 10_000, trialMicro: 2_000, trialProjectId: "p1" });
    const result = ledger.chargeOnce("p1:mixed", { in: 10, out: 10 }, "0.5", {
      ...ctx,
      userId,
      projectId: "p1",
    });
    assert.equal(result.trialMicro, 2_000);
    assert.equal(result.paidMicro, 3_000);
    assert.equal(trialOf(db, userId), 0);
    assert.equal(balanceOf(db, userId), 7_000);

    const event = ledger.listUsage({ userId, reason: "llm" })[0]!;
    assert.equal(event.creditsMicro, -5_000);
    assert.equal(event.trialMicro + event.paidMicro, 5_000);
  } finally {
    db.close();
  }
});

test("refund：同一次扣费只能退一次，退款事件唯一", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 50_000 });
    ledger.chargeOnce("call-refundable", { in: 10, out: 10 }, "1.2", { ...ctx, userId });
    assert.equal(balanceOf(db, userId), 50_000 - 12_000);

    const first = ledger.refund("call-refundable", { node: "refund" });
    const second = ledger.refund("call-refundable", { node: "refund" });
    assert.equal(first.status, "refunded");
    assert.equal(first.refundedMicro, 12_000);
    assert.equal(second.status, "duplicate");
    assert.equal(balanceOf(db, userId), 50_000);
    assert.equal(usageCount(db, userId, "refund"), 1);

    // 不存在/非法 callId
    assert.throws(() => ledger.refund("does-not-exist"), LedgerError);
    assert.throws(() => ledger.refund("refund:call-refundable"), LedgerError);
  } finally {
    db.close();
  }
});

test("refund 试用券部分回到券桶（不超封顶）", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 10_000, trialMicro: 4_000, trialProjectId: "p1" });
    ledger.chargeOnce("p1:trial-refund", { in: 1, out: 1 }, "0.4", { ...ctx, userId, projectId: "p1" });
    assert.equal(trialOf(db, userId), 0);

    const refund = ledger.refund("p1:trial-refund");
    assert.equal(refund.refundedMicro, 4_000);
    assert.equal(trialOf(db, userId), 4_000);
    assert.equal(balanceOf(db, userId), 10_000);
  } finally {
    db.close();
  }
});

test("系统重试：reason=platform，credits=0，platformCost>0，余额不变", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 7_777 });
    const result = ledger.recordPlatformRetry({
      callId: "platform:retry-1",
      userId,
      tokens: { in: 1_000, out: 500 },
      platformCost: "0.42",
      node: "script",
      model: "mock-model",
    });
    assert.equal(result.status, "recorded");
    assert.equal(result.platformCostMicro, 4_200);
    assert.equal(balanceOf(db, userId), 7_777);

    const duplicate = ledger.recordPlatformRetry({
      callId: "platform:retry-1",
      userId,
      tokens: { in: 1_000, out: 500 },
      platformCost: "0.42",
      node: "script",
    });
    assert.equal(duplicate.status, "duplicate");
    assert.equal(usageCount(db, userId, "platform"), 1);

    const event = ledger.listUsage({ userId, reason: "platform" })[0]!;
    assert.equal(event.creditsMicro, 0);
    assert.equal(event.platformCostMicro, 4_200);

    // platformCost 必须 > 0
    assert.throws(
      () =>
        ledger.recordPlatformRetry({
          callId: "platform:zero",
          userId,
          tokens: { in: 0, out: 0 },
          platformCost: "0",
          node: "script",
        }),
      LedgerError,
    );

    // 同一个 callId 不能既当扣费又当平台重试
    ledger.chargeOnce("shared-call", { in: 1, out: 1 }, "0.01", { ...ctx, userId });
    assert.throws(
      () =>
        ledger.recordPlatformRetry({
          callId: "shared-call",
          userId,
          tokens: { in: 1, out: 1 },
          platformCost: "0.01",
          node: "script",
        }),
      IdempotencyConflictError,
    );
  } finally {
    db.close();
  }
});

test("totals 对账：扣费/退款/发放/平台成本分列", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 20_000 });
    ledger.grant(userId, "1", { kind: "paid", callId: "grant:1" });
    ledger.chargeOnce("t1", { in: 1, out: 1 }, "0.5", { ...ctx, userId });
    ledger.chargeOnce("t2", { in: 1, out: 1 }, "0.25", { ...ctx, userId });
    ledger.refund("t2");
    ledger.recordPlatformRetry({
      callId: "t3",
      userId,
      tokens: { in: 1, out: 1 },
      platformCost: 300,
      node: "script",
    });

    const totals = ledger.totals({ userId });
    assert.equal(totals.llmCount, 2);
    assert.equal(totals.chargedMicro, 7_500);
    assert.equal(totals.refundedMicro, 2_500);
    assert.equal(totals.grantedMicro, 10_000);
    assert.equal(totals.platformCostMicro, 300);
    assert.equal(balanceOf(db, userId), 20_000 + 10_000 - 7_500 + 2_500);
  } finally {
    db.close();
  }
});

test("provider 成本：整数微美元落库，不参与扣费", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 10_000 });
    const result = ledger.chargeOnce("call-provider", { in: 10, out: 5 }, "0.1", {
      ...ctx,
      userId,
      providerCostMicroUsd: 12_345,
    });
    assert.equal(result.status, "charged");
    assert.equal(balanceOf(db, userId), 9_000);

    const event = ledger.listUsage({ userId, reason: "llm" })[0]!;
    assert.equal(event.providerCostMicroUsd, 12_345);
    assert.equal(ledger.totals({ userId }).providerCostMicroUsd, 12_345);

    assert.throws(
      () =>
        ledger.chargeOnce("call-provider-bad", { in: 1, out: 1 }, "0.0001", {
          ...ctx,
          userId,
          providerCostMicroUsd: 1.5,
        }),
      /非负整数微美元/,
    );
    assert.throws(
      () =>
        db
          .prepare("UPDATE usage_events SET provider_cost_micro_usd = 1.5 WHERE call_id = 'call-provider'")
          .run(),
      /CHECK constraint failed/,
    );
  } finally {
    db.close();
  }
});

test("账本实例可复用 prepared statement；外部直接改负数被 CHECK 拦下", () => {
  const db = memoryDb();
  try {
    const { userId, ledger } = seedUser(db, { balanceMicro: 1_000 });
    const ledger2 = new Ledger(db);
    ledger.chargeOnce("a1", { in: 1, out: 1 }, "0.01", { ...ctx, userId });
    ledger2.chargeOnce("a2", { in: 1, out: 1 }, "0.01", { ...ctx, userId });
    assert.equal(balanceOf(db, userId), 800);

    assert.throws(
      () => db.prepare("UPDATE credits SET balance_micro = balance_micro - 1000 WHERE user_id = ?").run(userId),
      /CHECK constraint failed/,
    );
  } finally {
    db.close();
  }
});
