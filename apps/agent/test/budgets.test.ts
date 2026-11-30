import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_LIMITS,
  BudgetExceededError,
  LIMITS,
  assertLlmCallAllowed,
  assertTurnAllowed,
  initialBudget,
} from "../src/index.js";

test("预算常量来自 budgets.ts，与 design 对齐", () => {
  assert.equal(LIMITS.maxTurns, 40);
  assert.equal(LIMITS.maxLlmCalls, 160);
  assert.equal(AGENT_LIMITS.maxSchemaRetries, 2);
  assert.equal(AGENT_LIMITS.maxScriptAttempts, 3);
  assert.equal(AGENT_LIMITS.maxClauseHanChars, 32);
  assert.equal(AGENT_LIMITS.scriptCharsPerSecMin, 3.9);
  assert.equal(AGENT_LIMITS.scriptCharsPerSecMax, 6.0);
});

test("初始预算全为 0", () => {
  assert.deepEqual(initialBudget(), {
    renders: 0,
    fixes: 0,
    turns: 0,
    ttsCalls: 0,
    llmCalls: 0,
  });
});

test("maxTurns 超限抛 BudgetExceededError", () => {
  assert.throws(() => assertTurnAllowed(LIMITS.maxTurns + 1), BudgetExceededError);
  assert.doesNotThrow(() => assertTurnAllowed(LIMITS.maxTurns));
});

test("maxLlmCalls 超限抛 BudgetExceededError", () => {
  assert.throws(() => assertLlmCallAllowed({ max: 1, used: 1 }), BudgetExceededError);
  assert.doesNotThrow(() => assertLlmCallAllowed({ max: 1, used: 0 }));
});
