import assert from "node:assert/strict";
import test from "node:test";
import {
  checkScript,
  countHan,
  formatScriptIssuesForPrompt,
  hasArabicDigits,
  hasEmoji,
  normalizeArabicDigits,
  splitSpeechClauses,
  stripEmoji,
} from "../src/index.js";

const HAN =
  "天空为什么是蓝色的因为阳光进入大气以后短波的蓝光更容易被空气分子散射我们看到的颜色其实是四面八方散射过来的光日落时阳光要穿过更厚的大气蓝光被散射掉剩下红橙光所以我们看到橙红色";

function makeHanText(hanCount: number): string {
  let out = "";
  let cursor = 0;
  let remaining = hanCount;
  while (remaining > 0) {
    const take = Math.min(20, remaining);
    let chunk = "";
    for (let index = 0; index < take; index += 1) {
      chunk += HAN[(cursor + index) % HAN.length];
    }
    cursor += take;
    out += `${chunk}。`;
    remaining -= take;
  }
  return out;
}

test("合规稿件通过五条规则", () => {
  const result = checkScript(makeHanText(300), 60);
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.stats.hanChars, 300);
  assert.equal(result.stats.charsPerSecond, 5);
  assert.ok(result.stats.longestClauseHan <= 32);
});

test("语速边界 3.9 与 6.0 都算通过（含边界）", () => {
  assert.equal(countHan(makeHanText(390)), 390);
  assert.equal(checkScript(makeHanText(390), 100).ok, true);
  assert.equal(checkScript(makeHanText(600), 100).ok, true);
});

test("语速低于 3.9 或高于 6.0 被拒", () => {
  const low = checkScript(makeHanText(389), 100);
  const high = checkScript(makeHanText(601), 100);
  assert.equal(low.ok, false);
  assert.ok(low.issues.some((issue) => issue.code === "SCRIPT_RATE"));
  assert.equal(high.ok, false);
  assert.ok(high.issues.some((issue) => issue.code === "SCRIPT_RATE"));
});

test("阿拉伯数字被拒", () => {
  const text = `${makeHanText(300).slice(0, -1)}2026。`;
  const result = checkScript(text, 60);
  assert.ok(result.issues.some((issue) => issue.code === "SCRIPT_ARABIC_NUMERALS"));
});

test("末句没有终止标点被拒", () => {
  const text = makeHanText(300).replace(/。$/u, "");
  const result = checkScript(text, 60);
  assert.ok(result.issues.some((issue) => issue.code === "SCRIPT_TERMINAL_PUNCTUATION"));
});

test("单句超过 32 汉字被拒", () => {
  const text = `${makeHanText(300)}${"汉".repeat(33)}。`;
  const result = checkScript(text, 60);
  assert.ok(result.issues.some((issue) => issue.code === "SCRIPT_CLAUSE_TOO_LONG"));
});

test("emoji 被拒", () => {
  const text = `${makeHanText(300).slice(0, -1)}🙂。`;
  const result = checkScript(text, 60);
  assert.ok(result.issues.some((issue) => issue.code === "SCRIPT_EMOJI"));
});

test("数字规范化：阿拉伯数字 → 中文读法", () => {
  assert.equal(normalizeArabicDigits("2026年"), "二零二六年");
  assert.equal(normalizeArabicDigits("3.5"), "三点五");
  assert.equal(hasArabicDigits(normalizeArabicDigits("版本２０２６")), false);
});

test("emoji 规范化与检测", () => {
  assert.equal(hasEmoji("你好🙂"), true);
  assert.equal(stripEmoji("你好🙂世界"), "你好世界");
});

test("按停顿标点切小句，保留标点", () => {
  assert.deepEqual(splitSpeechClauses("第一句。第二句，第三句！"), [
    "第一句。",
    "第二句，",
    "第三句！",
  ]);
});

test("规则反馈不出现数字门槛", () => {
  const feedback = formatScriptIssuesForPrompt([
    { code: "SCRIPT_RATE", message: "语速不对 3.9 到 6.0" },
    { code: "SCRIPT_CLAUSE_TOO_LONG", message: "超过 32 字" },
  ]);
  assert.equal(/3\.9|6\.0|32/u.test(feedback), false);
  assert.match(feedback, /篇幅/u);
  assert.match(feedback, /句子过长/u);
});
