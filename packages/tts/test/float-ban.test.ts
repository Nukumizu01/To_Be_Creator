import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { roundDiv } from "@video/spec";

import { PAUSE_PUNCTUATIONS, PAUSE_TABLE, pauseSamplesFor } from "../src/index.js";

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const SOURCE_FILES = readdirSync(SRC_DIR)
  .filter((name) => name.endsWith(".ts"))
  .sort();

const FORBIDDEN: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: "采样点 / sampleRate（浮点秒）", re: /\/\s*sampleRate\b/ },
  { name: "sampleRate / 样本数", re: /\bsampleRate\s*\/\s*(?!\/)/ },
  { name: "除以 1000（应走 roundDiv）", re: /\/\s*1000\b/ },
  { name: "0.001 秒", re: /0\.001\b/ },
  { name: "1e-3 秒", re: /1e-3/i },
  { name: "1000.0", re: /1000\.0/ },
  { name: "Float32Array / Float64Array", re: /\bFloat(?:32|64)Array\b/ },
  { name: "parseFloat", re: /\bparseFloat\b/ },
];

test("核心路径源码：不出现浮点秒、不出现浮点音频缓冲", () => {
  assert.ok(SOURCE_FILES.length >= 5, `应扫描到全部核心源文件，实际 ${SOURCE_FILES.length}`);

  for (const file of SOURCE_FILES) {
    const source = readFileSync(`${SRC_DIR}${file}`, "utf8");
    for (const rule of FORBIDDEN) {
      assert.ok(
        !rule.re.test(source),
        `${file} 出现禁止模式「${rule.name}」（${rule.re}）——时间必须走整数采样点`,
      );
    }
  }
});

test("毫秒→采样点：所有标点 × 常见采样率都是整数且等于 roundDiv", () => {
  const rates = [8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 192_000];

  for (const sampleRate of rates) {
    for (const kind of PAUSE_PUNCTUATIONS) {
      const actual = pauseSamplesFor(kind, sampleRate);
      const expected = roundDiv(PAUSE_TABLE[kind] * sampleRate, 1000);
      assert.equal(actual, expected, `${kind} @ ${sampleRate}Hz`);
      assert.ok(Number.isInteger(actual));
      assert.ok(actual >= 0);
    }
    assert.equal(pauseSamplesFor("none", sampleRate), 0);
  }
});
