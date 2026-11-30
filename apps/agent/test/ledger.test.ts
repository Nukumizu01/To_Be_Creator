import assert from "node:assert/strict";
import test from "node:test";
import {
  InsufficientCreditsError,
  MockLedger,
  creditsForUsage,
  roundCredits,
} from "../src/index.js";

const base = {
  threadId: "thread_1",
  node: "script",
  model: "fake",
  tokensIn: 1000,
  tokensOut: 500,
  credits: 1.5,
};

test("同一 callId 重放只扣一次", () => {
  const ledger = new MockLedger({ initialBalance: 100 });
  const first = ledger.chargeOnce({ ...base, callId: "llm_same" });
  const second = ledger.chargeOnce({ ...base, callId: "llm_same" });

  assert.equal(first.charged, true);
  assert.equal(second.charged, false);
  assert.equal(second.duplicate, true);
  assert.equal(ledger.chargeCount, 1);
  assert.equal(ledger.duplicateCount, 1);
  assert.equal(ledger.totalCredits, 1.5);
  assert.equal(ledger.getBalance(), 98.5);
});

test("不同 callId 正常累加扣费", () => {
  const ledger = new MockLedger({ initialBalance: 100 });
  ledger.chargeOnce({ ...base, callId: "llm_a" });
  ledger.chargeOnce({ ...base, callId: "llm_b" });
  assert.equal(ledger.chargeCount, 2);
  assert.equal(ledger.totalCredits, 3);
  assert.equal(ledger.getBalance(), 97);
});

test("余额不足时抛错且不落 event", () => {
  const ledger = new MockLedger({ initialBalance: 1 });
  assert.throws(
    () => ledger.chargeOnce({ ...base, credits: 2, callId: "llm_over" }),
    InsufficientCreditsError,
  );
  assert.equal(ledger.chargeCount, 0);
  assert.equal(ledger.getBalance(), 1);
});

test("credits 按 1000 token 粒度换算并保留 4 位小数", () => {
  assert.equal(creditsForUsage({ in: 1000, out: 500 }), 1.5);
  assert.equal(
    creditsForUsage({ in: 1000, out: 1000 }, { inputPer1k: 2, outputPer1k: 3 }),
    5,
  );
  assert.equal(roundCredits(1.23456), 1.2346);
});
