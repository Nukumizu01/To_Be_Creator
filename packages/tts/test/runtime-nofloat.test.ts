import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const RUNTIME_DIR = fileURLToPath(new URL("../src/runtime/", import.meta.url));
const SOURCE_FILES = readdirSync(RUNTIME_DIR)
  .filter((name) => name.endsWith(".ts"))
  .sort();

/**
 * runtime 允许出现无量纲小数（temperature=0.7 / speed=0.95 / penalty=1.35），
 * 但**不允许**出现浮点秒：时间轴仍然只能走整数采样点 + roundDiv。
 */
const FORBIDDEN: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: "采样点 / sampleRate（浮点秒）", re: /\/\s*sampleRate\b/ },
  { name: "sampleRate / 样本数", re: /\bsampleRate\s*\/\s*(?!\/)/ },
  { name: "除以 1000（应走 roundDiv）", re: /\/\s*1000\b/ },
  { name: "0.001 秒", re: /0\.001\b/ },
  { name: "1e-3 秒", re: /1e-3/i },
  { name: "1000.0", re: /1000\.0/ },
  { name: "Float32Array / Float64Array", re: /\bFloat(?:32|64)Array\b/ },
  { name: "parseFloat", re: /\bparseFloat\b/ },
  { name: "Number.parseFloat", re: /\bNumber\.parseFloat\b/ },
];

test("runtime 源码：没有浮点秒、没有浮点音频缓冲", () => {
  assert.ok(SOURCE_FILES.length >= 6, `应扫描到全部 runtime 源文件，实际 ${SOURCE_FILES.length}`);

  for (const file of SOURCE_FILES) {
    const source = readFileSync(`${RUNTIME_DIR}${file}`, "utf8");
    for (const rule of FORBIDDEN) {
      assert.ok(
        !rule.re.test(source),
        `${file} 出现禁止模式「${rule.name}」（${rule.re}）——时间必须走整数采样点`,
      );
    }
  }
});
