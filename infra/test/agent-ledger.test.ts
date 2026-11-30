import assert from "node:assert/strict";
import test from "node:test";
import {
  AgentInsufficientCreditsError,
  PLACEHOLDER_RATE,
  SqlAgentLedger,
  creditsToMicro,
  microToCredits,
} from "../src/credits/agent-ledger.js";
import { balanceOf, memoryDb, seedUser, trialOf, usageCount } from "./helpers.js";

const CALL_ID = `llm_${"a".repeat(64)}`;
const THREAD = "thread-1";

function setup(options: { balanceMicro?: number; trialMicro?: number } = {}) {
  const db = memoryDb();
  const seeded = seedUser(db, {
    balanceMicro: options.balanceMicro ?? 10_000,
    ...(options.trialMicro !== undefined
      ? { trialMicro: options.trialMicro, trialProjectId: THREAD }
      : {}),
  });
  const ledger = new SqlAgentLedger({
    ledger: seeded.ledger,
    userId: seeded.userId,
    threadId: THREAD,
  });
  return { db, userId: seeded.userId, baseLedger: seeded.ledger, ledger };
}

test("Agent 适配器：callId 原样透传，credits 4 位小数精确换算", () => {
  const { db, userId, ledger } = setup();
  try {
    assert.equal(ledger.getBalance(), 1);
    assert.equal(ledger.has(CALL_ID), false);

    const result = ledger.chargeOnce({
      callId: CALL_ID,
      threadId: THREAD,
      node: "script",
      model: "mock-model",
      tokensIn: 120,
      tokensOut: 80,
      credits: 0.1234,
      platformCostUsd: 0.002,
    });

    assert.equal(result.charged, true);
    assert.equal(result.duplicate, false);
    assert.equal(result.event.callId, CALL_ID, "callId 不得被重写");
    assert.equal(result.event.credits, 0.1234);
    assert.equal(result.event.tokensIn, 120);
    assert.equal(result.event.threadId, THREAD);
    assert.equal(result.balanceAfter, 0.8766);
    assert.equal(result.event.platformCostUsd, 0.002);

    assert.equal(ledger.has(CALL_ID), true);
    assert.equal(balanceOf(db, userId), 10_000 - 1234);
    assert.equal(usageCount(db, userId, "llm"), 1);

    const row = db
      .prepare("SELECT call_id, provider_cost_micro_usd FROM usage_events WHERE call_id = ?")
      .get(CALL_ID) as { call_id: string; provider_cost_micro_usd: number };
    assert.equal(row.call_id, CALL_ID);
    assert.equal(row.provider_cost_micro_usd, 2_000);
  } finally {
    db.close();
  }
});

test("Agent 适配器：同一 callId 重放只扣一次，返回第一次事件", () => {
  const { db, userId, ledger } = setup();
  try {
    const input = {
      callId: CALL_ID,
      threadId: THREAD,
      node: "script",
      model: "mock-model",
      tokensIn: 10,
      tokensOut: 10,
      credits: 0.25,
    } as const;

    const first = ledger.chargeOnce(input);
    const second = ledger.chargeOnce(input);
    assert.equal(first.charged, true);
    assert.equal(second.charged, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.event.id, first.event.id);
    assert.equal(second.event.credits, 0.25);
    assert.equal(balanceOf(db, userId), 10_000 - 2_500);
    assert.equal(usageCount(db, userId, "llm"), 1);
  } finally {
    db.close();
  }
});

test("Agent 适配器：余额不足抛 agent 形状错误（可注入 agent 的构造器）", () => {
  const { db, userId, ledger } = setup({ balanceMicro: 1_000 });
  try {
    assert.throws(
      () =>
        ledger.chargeOnce({
          callId: CALL_ID,
          threadId: THREAD,
          node: "script",
          model: "m",
          tokensIn: 1,
          tokensOut: 1,
          credits: 1.5,
        }),
      (error: unknown) => {
        return (
          error instanceof AgentInsufficientCreditsError &&
          error.name === "InsufficientCreditsError" &&
          error.callId === CALL_ID &&
          error.required === 1.5 &&
          error.balance === 0.1
        );
      },
    );
    assert.equal(balanceOf(db, userId), 1_000);
    assert.equal(usageCount(db, userId), 0);

    class AgentOwnError extends Error {
      override readonly name = "InsufficientCreditsError";
      constructor(
        readonly callId: string,
        readonly required: number,
        readonly balance: number,
      ) {
        super("agent own error");
      }
    }
    const seeded = seedUser(db, { balanceMicro: 0 });
    const custom = new SqlAgentLedger({
      ledger: seeded.ledger,
      userId: seeded.userId,
      threadId: THREAD,
      createInsufficientCreditsError: (callId, required, balance) =>
        new AgentOwnError(callId, required, balance),
    });
    assert.throws(
      () =>
        custom.chargeOnce({
          callId: "llm_custom",
          threadId: THREAD,
          node: "script",
          model: "m",
          tokensIn: 1,
          tokensOut: 1,
          credits: 0.0001,
        }),
      AgentOwnError,
    );
  } finally {
    db.close();
  }
});

test("Agent 适配器：试用券计入 getBalance / balanceAfter，绑定本 thread", () => {
  const { db, userId, ledger, baseLedger } = setup({ balanceMicro: 0, trialMicro: 5_000 });
  try {
    assert.equal(ledger.getBalance(), 0.5);
    const result = ledger.chargeOnce({
      callId: CALL_ID,
      threadId: THREAD,
      node: "script",
      model: "m",
      tokensIn: 1,
      tokensOut: 1,
      credits: 0.25,
    });
    assert.equal(result.charged, true);
    assert.equal(result.balanceAfter, 0.25, "余额展示必须含剩余券");
    assert.equal(balanceOf(db, userId), 0);
    assert.equal(trialOf(db, userId), 2_500);

    // 其他 thread 不共享券
    assert.equal(baseLedger.availableMicro(userId, "thread-2"), 0);
  } finally {
    db.close();
  }
});

test("Agent 适配器：platform 重试 credits=0、余额不变、provider 成本落库", () => {
  const { db, userId, ledger } = setup({ balanceMicro: 1_000 });
  try {
    const result = ledger.chargeOnce({
      callId: "llm_retry_platform",
      threadId: THREAD,
      node: "script",
      model: "m",
      tokensIn: 10,
      tokensOut: 5,
      credits: 0,
      platformCostUsd: 0.5,
      reason: "platform",
    });
    assert.equal(result.charged, true);
    assert.equal(result.event.credits, 0);
    assert.equal(result.event.reason, "platform");
    assert.equal(result.event.platformCostUsd, 0.5);
    assert.equal(result.balanceAfter, 0.1);
    assert.equal(balanceOf(db, userId), 1_000);

    const row = db
      .prepare(
        "SELECT credits_micro, platform_cost_micro, provider_cost_micro_usd FROM usage_events WHERE call_id = ?",
      )
      .get("llm_retry_platform") as {
      credits_micro: number;
      platform_cost_micro: number;
      provider_cost_micro_usd: number;
    };
    assert.equal(row.credits_micro, 0);
    assert.equal(row.platform_cost_micro, 500_000);
    assert.equal(row.provider_cost_micro_usd, 500_000);

    const duplicate = ledger.chargeOnce({
      callId: "llm_retry_platform",
      threadId: THREAD,
      node: "script",
      model: "m",
      tokensIn: 10,
      tokensOut: 5,
      credits: 0,
      platformCostUsd: 0.5,
      reason: "platform",
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(usageCount(db, userId, "platform"), 1);
  } finally {
    db.close();
  }
});

test("PLACEHOLDER_RATE：只影响 platform_cost_micro，不影响余额/credits/provider", () => {
  const { db, userId, ledger, baseLedger } = setup({ balanceMicro: 1_000 });
  try {
    assert.equal(PLACEHOLDER_RATE.label, "PLACEHOLDER_RATE");
    assert.equal(PLACEHOLDER_RATE.creditsPerUsd, 100);

    ledger.chargeOnce({
      callId: "llm_placeholder_1",
      threadId: THREAD,
      node: "script",
      model: "m",
      tokensIn: 1,
      tokensOut: 1,
      credits: 0,
      platformCostUsd: 0.5,
      reason: "platform",
    });

    const custom = new SqlAgentLedger({
      ledger: baseLedger,
      userId,
      threadId: THREAD,
      platformCostMicroPerUsd: 2_000_000,
    });
    custom.chargeOnce({
      callId: "llm_placeholder_2",
      threadId: THREAD,
      node: "script",
      model: "m",
      tokensIn: 1,
      tokensOut: 1,
      credits: 0,
      platformCostUsd: 0.25,
      reason: "platform",
    });

    const rows = db
      .prepare(
        `SELECT call_id, credits_micro, platform_cost_micro, provider_cost_micro_usd
           FROM usage_events WHERE call_id LIKE 'llm_placeholder_%' ORDER BY call_id`,
      )
      .all() as unknown as {
      call_id: string;
      credits_micro: number;
      platform_cost_micro: number;
      provider_cost_micro_usd: number;
    }[];

    // 占位汇率只改 platform_cost_micro；credits 恒为 0、provider 始终是原始微美元
    assert.deepEqual(
      rows.map((row) => [row.call_id, row.credits_micro, row.platform_cost_micro, row.provider_cost_micro_usd]),
      [
        ["llm_placeholder_1", 0, 500_000, 500_000],
        ["llm_placeholder_2", 0, 500_000, 250_000],
      ],
    );
    assert.equal(balanceOf(db, userId), 1_000, "平台成本不得影响用户余额");
    assert.equal(ledger.getBalance(), 0.1);
  } finally {
    db.close();
  }
});

test("Agent 适配器：拒绝 platform 带扣费 / refund / grant / 跨 thread", () => {
  const { db, ledger } = setup();
  try {
    assert.throws(
      () =>
        ledger.chargeOnce({
          callId: "p1",
          threadId: THREAD,
          node: "script",
          model: "m",
          tokensIn: 1,
          tokensOut: 1,
          credits: 0.1,
          platformCostUsd: 0.1,
          reason: "platform",
        }),
      /credits 必须为 0/,
    );
    for (const reason of ["refund", "grant"] as const) {
      assert.throws(
        () =>
          ledger.chargeOnce({
            callId: `r-${reason}`,
            threadId: THREAD,
            node: "ops",
            model: "m",
            tokensIn: 0,
            tokensOut: 0,
            credits: 0,
            reason,
          }),
        /不处理 reason/,
      );
    }
    assert.throws(
      () =>
        ledger.chargeOnce({
          callId: "cross",
          threadId: "thread-other",
          node: "script",
          model: "m",
          tokensIn: 1,
          tokensOut: 1,
          credits: 0.1,
        }),
      /threadId 不一致/,
    );
  } finally {
    db.close();
  }
});

test("换算边界：4 位小数精确、超精度拒绝", () => {
  assert.equal(creditsToMicro(1.2345), 12_345);
  assert.equal(creditsToMicro(0.0001), 1);
  assert.equal(creditsToMicro(0), 0);
  assert.equal(microToCredits(12_345), 1.2345);
  assert.throws(() => creditsToMicro(0.00001), /最多 4 位小数/);
  assert.throws(() => creditsToMicro(-0.1), /非负/);
  assert.throws(() => creditsToMicro(Number.NaN), /非负有限数/);
});
