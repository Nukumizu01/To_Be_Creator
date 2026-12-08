import assert from "node:assert/strict";
import { test } from "node:test";

import { spokenText } from "@video/spec";

import {
  MAX_SPOKEN_CHARS,
  PAUSE_TABLE,
  assertLosslessSplit,
  isSoftSplit,
  splitText,
} from "../src/index.js";

test("无损切句：引号 / 省略号 / 英文混排 / emoji / 空白", () => {
  const cases = [
    "",
    "你好。",
    "他说：「走。」然后呢……再说。",
    "Hello, world! 你好。",
    "GPT-SoVITS 只负责念好一句；时间由我们自己记账！",
    "「引号」『嵌套』（括号）【方头】《书名》〈尖角〉",
    "emoji😀也要能无损保留。",
    "   ",
    "\n\t\r\n",
    "。！？；：，、",
    "字".repeat(1_000),
    "A1 B2，C3？D4：E5；F6、G7！H8。",
  ];

  for (const text of cases) {
    const segments = splitText(text);
    assert.equal(
      segments.map((segment) => segment.text).join(""),
      text,
      `切句不无损：${JSON.stringify(text.slice(0, 40))}`,
    );
    assertLosslessSplit(text, segments);
    for (const segment of segments) {
      assert.ok(segment.text.length > 0, "不允许出现空段");
    }
  }
});

test("句末断句：只在 。！？ 断，句内标点留在段内", () => {
  const segments = splitText("甲。乙！丙？丁；戊：己，庚、辛");
  assert.deepEqual(
    segments.map((segment) => segment.text),
    ["甲。", "乙！", "丙？", "丁；戊：己，庚、辛"],
  );
  assert.deepEqual(
    segments.map((segment) => segment.pauseKind),
    ["。", "！", "？", "、"],
  );
  assert.deepEqual(
    segments.map((segment) => segment.pauseAfterMs),
    [600, 600, 450, 0],
  );
});

test("短句不按逗号切：整句交给模型处理句内停顿", () => {
  const segments = splitText(
    "很多人以为，效率是把时间塞满。其实，真正拉开差距的，是你敢不敢停下来。",
  );
  assert.deepEqual(
    segments.map((segment) => segment.text),
    [
      "很多人以为，效率是把时间塞满。",
      "其实，真正拉开差距的，是你敢不敢停下来。",
    ],
  );
  assert.deepEqual(
    segments.map((segment) => segment.pauseKind),
    ["。", "。"],
  );
  assert.deepEqual(
    segments.map((segment) => segment.pauseAfterMs),
    [600, 0],
  );
});

test("停顿表：六个标点 + none 的毫秒值", () => {
  assert.deepEqual(PAUSE_TABLE, {
    "。": 600,
    "！": 600,
    "？": 450,
    "；": 350,
    "：": 200,
    "，": 180,
    "、": 150,
    none: 0,
  });
});

test("32 字硬上限：恰好 32 不断，33 断成 32+1，64 断成 32+32，65 断成 32+32+1", () => {
  const exact = splitText("字".repeat(MAX_SPOKEN_CHARS));
  assert.equal(exact.length, 1);
  assert.equal(exact[0]!.text.length, MAX_SPOKEN_CHARS);
  assert.equal(exact[0]!.pauseAfterMs, 0);

  const over = splitText("字".repeat(33));
  assert.deepEqual(
    over.map((segment) => segment.text.length),
    [32, 1],
  );
  assert.deepEqual(
    over.map((segment) => segment.pauseKind),
    ["none", "none"],
  );
  assert.deepEqual(
    over.map((segment) => segment.pauseAfterMs),
    [0, 0],
  );

  assert.deepEqual(
    splitText("字".repeat(64)).map((segment) => segment.text.length),
    [32, 32],
  );
  assert.deepEqual(
    splitText("字".repeat(65)).map((segment) => segment.text.length),
    [32, 32, 1],
  );

  // 与 spec 的 spokenText 口径一致：英文按字符计，emoji 代理对按 2 个 code unit 计。
  assert.deepEqual(
    splitText("a".repeat(33)).map((segment) => segment.text.length),
    [32, 1],
  );
  assert.deepEqual(
    splitText("😀".repeat(20)).map((segment) => [...segment.text].length),
    [16, 4],
  );
});

test("32 字后紧跟标点：在句内标点软切，外部停顿 0", () => {
  const segments = splitText(`${"字".repeat(32)}，后面`);
  assert.deepEqual(
    segments.map((segment) => segment.text),
    [`${"字".repeat(32)}，`, "后面"],
  );
  assert.deepEqual(
    segments.map((segment) => segment.pauseKind),
    ["，", "none"],
  );
  assert.deepEqual(
    segments.map((segment) => segment.pauseAfterMs),
    [0, 0],
  );
  assert.equal(isSoftSplit(segments[0]!), true);
});

test("超过 32 字的长句：在逗号处软切，段内不超过 32 字", () => {
  const text =
    "这是前半句大约有二十个字需要慢慢说，这是后半句也有二十个字需要慢慢说。";
  const segments = splitText(text);

  assert.equal(segments.map((segment) => segment.text).join(""), text);
  assert.ok(segments.length >= 2);
  for (const segment of segments) {
    assert.ok(
      spokenText(segment.text).length <= MAX_SPOKEN_CHARS,
      `段超 32 字：${segment.text}`,
    );
  }
  const soft = segments[0]!;
  assert.ok(soft.text.endsWith("，"));
  assert.equal(soft.pauseAfterMs, 0);
  assert.equal(isSoftSplit(soft), true);
});

test("单字句 / 空输入 / 纯标点 / 纯空白", () => {
  const single = splitText("好");
  assert.equal(single.length, 1);
  assert.equal(single[0]!.text, "好");
  assert.equal(single[0]!.pauseKind, "none");
  assert.equal(single[0]!.pauseAfterMs, 0);

  assert.deepEqual(splitText(""), []);

  const pure = splitText("。。。！？");
  assert.equal(pure.length, 1);
  assert.equal(pure[0]!.text, "。。。！？");
  assert.equal(pure[0]!.pauseKind, "？");
  assert.equal(pure[0]!.pauseAfterMs, 0);

  const spaces = splitText("  \n\t");
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0]!.text, "  \n\t");
  assert.equal(spaces[0]!.pauseAfterMs, 0);
});

test("句首标点不单独成段（没有可挂靠的前段）", () => {
  const segments = splitText("。。你好。");
  assert.deepEqual(
    segments.map((segment) => segment.text),
    ["。。你好。"],
  );
  assert.equal(segments[0]!.pauseKind, "。");
});

test("连续标点 + 右引号归并到一个断点", () => {
  const run = splitText("真的吗？！");
  assert.equal(run.length, 1);
  assert.equal(run[0]!.pauseKind, "！");

  // 冒号是句内标点，不再单独切段；整句交给模型处理「说：」的停顿。
  const quoted = splitText("他说：「走。」然后");
  assert.deepEqual(
    quoted.map((segment) => segment.text),
    ["他说：「走。」", "然后"],
  );
  assert.deepEqual(
    quoted.map((segment) => segment.pauseKind),
    ["。", "none"],
  );
  assert.deepEqual(
    quoted.map((segment) => segment.pauseAfterMs),
    [600, 0],
  );

  const nested = splitText("（示例。）继续");
  assert.deepEqual(
    nested.map((segment) => segment.text),
    ["（示例。）", "继续"],
  );
});

test("省略号不参与断句（表里没有），英文标点也不误伤", () => {
  const ellipsis = splitText("然后呢……再说");
  assert.equal(ellipsis.length, 1);
  assert.equal(ellipsis[0]!.text, "然后呢……再说");
  assert.equal(ellipsis[0]!.pauseKind, "none");

  const english = splitText("Hello, world! 你好。");
  assert.equal(english.length, 1);
  assert.equal(english[0]!.text, "Hello, world! 你好。");
  assert.equal(english[0]!.pauseKind, "。");

  const mixed = splitText("你好。Hello, world!");
  assert.deepEqual(
    mixed.map((segment) => segment.text),
    ["你好。", "Hello, world!"],
  );
  assert.deepEqual(
    mixed.map((segment) => segment.pauseKind),
    ["。", "none"],
  );
});

test("段首空白挂到前一段：TTS 请求不以换行开头", () => {
  const segments = splitText("第一句。\n第二句。");
  assert.deepEqual(
    segments.map((segment) => segment.text),
    ["第一句。\n", "第二句。"],
  );
  assert.equal(segments.map((segment) => segment.text).join(""), "第一句。\n第二句。");
});

test("末段 pause=0，但 pauseKind 保留原句信息", () => {
  const segments = splitText("第一句。第二句！");
  assert.equal(segments.length, 2);
  assert.equal(segments[0]!.pauseAfterMs, 600);
  assert.equal(segments[1]!.pauseAfterMs, 0);
  assert.equal(segments[1]!.pauseKind, "！");
});

test("assertLosslessSplit：篡改段文本会报错", () => {
  const segments = splitText("你好。世界！");
  assert.throws(() => assertLosslessSplit("你好。世界！", [{ ...segments[0]!, text: "你好" }]));
  assert.throws(() => assertLosslessSplit("", [{ text: "", pauseKind: "none", pauseAfterMs: 0 }]));
});
