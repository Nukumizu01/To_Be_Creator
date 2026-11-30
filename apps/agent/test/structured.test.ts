import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  BudgetExceededError,
  InsufficientCreditsError,
  MockLedger,
  StructuredOutputError,
  callStructured,
} from "../src/index.js";
import { FakeChatModel } from "./helpers.js";

const OutputSchema = z.strictObject({ value: z.number().int() });

function baseOptions(model: FakeChatModel, ledger: MockLedger) {
  return {
    model,
    ledger,
    threadId: "thread_structured",
    node: "unit",
    round: 0,
    budget: { max: 10, used: 0 },
    system: "只输出 JSON",
    messages: [{ role: "user" as const, content: "给我一个整数" }],
    schema: OutputSchema,
    schemaName: "UnitOutput",
  };
}

test("schema 失败后把错误回喂并重试成功", async () => {
  const model = new FakeChatModel({
    UnitOutput: (_request, index) => (index === 0 ? { value: "不是数字" } : { value: 42 }),
  });
  const ledger = new MockLedger();

  const result = await callStructured(baseOptions(model, ledger));
  assert.equal(result.data.value, 42);
  assert.equal(result.attempts, 2);
  assert.equal(ledger.chargeCount, 2);
  assert.equal(model.calls.length, 2);
  assert.equal(model.calls[1]!.messages.length, 3);
  assert.match(String(model.calls[1]!.messages[2]!.content), /未通过结构校验/u);
});

test("重试 2 次仍失败则抛 StructuredOutputError", async () => {
  const model = new FakeChatModel({ UnitOutput: () => ({ value: "永远不对" }) });
  const ledger = new MockLedger();
  const options = baseOptions(model, ledger);

  await assert.rejects(() => callStructured(options), StructuredOutputError);
  assert.equal(options.budget.used, 3);
  assert.equal(ledger.chargeCount, 3);
});

test("LLM 预算用尽时不发请求", async () => {
  const model = new FakeChatModel({ UnitOutput: () => ({ value: 1 }) });
  const ledger = new MockLedger();
  const options = baseOptions(model, ledger);
  options.budget = { max: 0, used: 0 };

  await assert.rejects(() => callStructured(options), BudgetExceededError);
  assert.equal(model.calls.length, 0);
  assert.equal(ledger.chargeCount, 0);
});

test("余额为 0 时停在下一个 LLM 调用之前", async () => {
  const model = new FakeChatModel({ UnitOutput: () => ({ value: 1 }) });
  const ledger = new MockLedger({ initialBalance: 0 });

  await assert.rejects(() => callStructured(baseOptions(model, ledger)), InsufficientCreditsError);
  assert.equal(model.calls.length, 0);
  assert.equal(ledger.chargeCount, 0);
});

test("同一输入重放：模型被调两次，但只扣一次", async () => {
  const model = new FakeChatModel({ UnitOutput: () => ({ value: 7 }) });
  const ledger = new MockLedger();

  const first = await callStructured(baseOptions(model, ledger));
  const replay = await callStructured(baseOptions(model, ledger));

  assert.equal(first.data.value, 7);
  assert.equal(replay.data.value, 7);
  assert.equal(model.calls.length, 2);
  assert.equal(ledger.chargeCount, 1);
  assert.equal(ledger.duplicateCount, 1);
});
