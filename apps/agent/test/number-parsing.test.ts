import assert from "node:assert/strict";
import { test } from "node:test";
import { numbersIn } from "../src/generation/shotPlan.js";

test("numbersIn：保留阿拉伯数字", () => {
  assert.deepEqual(numbersIn("循环 800 次后容量掉到 80%"), [800, 80]);
  assert.deepEqual(numbersIn("提升 3.5 倍"), [3.5]);
});

test("numbersIn：解析中文百分比与倍数（tech-02 回归）", () => {
  assert.deepEqual(numbersIn("最好保持在百分之二十到百分之八十之间"), [20, 80]);
  assert.deepEqual(numbersIn("充到百分之百"), [100]);
  assert.deepEqual(numbersIn("效率提升三倍"), [3]);
  assert.deepEqual(numbersIn("大约一百二十次循环"), []);
  assert.deepEqual(numbersIn("一百二十次循环"), [120]);
});

test("numbersIn：不把模糊量词当成数据", () => {
  assert.deepEqual(numbersIn("一般也就几百次"), []);
  assert.deepEqual(numbersIn("一百多次循环"), []);
  assert.deepEqual(numbersIn("说一句话"), []);
});
