import assert from "node:assert/strict";
import test from "node:test";
import {
  CreditAmountError,
  MICRO_PER_CREDIT,
  ceilDiv,
  costFromTokens,
  formatCredits,
  formatMicro,
  microCredits,
  parseCredits,
  sumMicro,
} from "../src/credits/units.js";

test("parseCredits: 字符串积分精确到 4 位小数", () => {
  assert.equal(parseCredits("1"), 10_000);
  assert.equal(parseCredits("1.5"), 15_000);
  assert.equal(parseCredits("0.0001"), 1);
  assert.equal(parseCredits("12.3456"), 123_456);
  assert.equal(parseCredits("0"), 0);
  assert.equal(parseCredits("1000000"), 1_000_000 * MICRO_PER_CREDIT);
});

test("parseCredits: number 是微积分，避免单位歧义", () => {
  assert.equal(parseCredits(12345), 12345);
  assert.equal(parseCredits(microCredits(7)), 7);
});

test("parseCredits: 拒绝浮点、负数、科学计数法、超过 4 位小数", () => {
  for (const bad of [0.1, 1.2345, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => parseCredits(bad as never), CreditAmountError, `应拒绝 ${String(bad)}`);
  }
  for (const bad of ["1e3", "-1", "1.23456", "01", "1.", ".5", "", "1,5"]) {
    assert.throws(() => parseCredits(bad), CreditAmountError, `应拒绝字符串 ${bad}`);
  }
});

test("格式化：精确值不丢精度，展示值向下截断", () => {
  assert.equal(formatMicro(15_000), "1.5");
  assert.equal(formatMicro(1), "0.0001");
  assert.equal(formatMicro(10_001), "1.0001");
  assert.equal(formatCredits(19_999, 2), "1.99");
  assert.equal(formatCredits(19_999, 0), "1");
  assert.equal(formatCredits(15_000, 1), "1.5");
});

test("代价换算：按千 token 整数单价 + 向上取整，无浮点", () => {
  const price = { microPer1kIn: 15_000, microPer1kOut: 60_000 }; // 1.5 / 6 积分每千 token
  assert.equal(costFromTokens({ in: 1000, out: 0 }, price), 15_000);
  assert.equal(costFromTokens({ in: 1, out: 0 }, price), 15); // 15/1000 向上取整
  assert.equal(costFromTokens({ in: 0, out: 1 }, price), 60);
  assert.equal(costFromTokens({ in: 0, out: 0 }, price), 0);
  assert.equal(costFromTokens({ in: 1000, out: 500 }, price), 45_000);
  assert.equal(ceilDiv(11, 10), 2);
});

test("sumMicro 与非负整数校验", () => {
  assert.equal(sumMicro([1, 2, 3]), 6);
  assert.throws(() => sumMicro([1.5]), CreditAmountError);
  assert.throws(() => microCredits(-1), CreditAmountError);
});
