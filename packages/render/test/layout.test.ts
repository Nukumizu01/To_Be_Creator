import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutCaption, fitCaptionFont, activeWordIndex, pageForFrame } from "../src/text/caption";
import { fitText, textUnits, wrapUnits } from "../src/text/fit";
import { resolveTheme } from "../src/theme";
import type { ThemeProps, Word } from "../src/types";

const theme: ThemeProps = {
  palette: ["#0E1116", "#F5F7FA", "#FFB020"],
  font: "Noto Sans SC",
  caption: { maxCharsPerLine: 12, maxLines: 2, safeBottomPx: 240, style: "brand" },
};

const TITLE = "为什么同一件事早晚效率差很多而且差距还在持续放大";

test("标题在 9:16 安全区内放得下", () => {
  const tokens = resolveTheme(theme, { width: 1080, height: 1920 });
  const width = 1080 - tokens.safe.x * 2;
  const fitted = fitText({
    text: TITLE,
    maxWidth: width,
    maxHeight: 1920 * 0.42,
    maxLines: 3,
    baseFontSize: tokens.type.title,
    lineHeight: 1.16,
  });
  assert.equal(fitted.fits, true);
  assert.ok(fitted.lines.length <= 3);
  assert.ok(fitted.width <= width + 0.5);
  assert.ok(fitted.fontSize >= 12);
});

test("同一标题在 16:9 也放得下（不会溢出）", () => {
  const tokens = resolveTheme(theme, { width: 1920, height: 1080 });
  const width = 1920 - tokens.safe.x * 2;
  const fitted = fitText({
    text: TITLE,
    maxWidth: width,
    maxHeight: 1080 * 0.42,
    maxLines: 3,
    baseFontSize: tokens.type.title,
    lineHeight: 1.16,
  });
  assert.equal(fitted.fits, true);
  assert.ok(fitted.width <= width + 0.5);
});

test("换行不会超过字号单位上限", () => {
  const lines = wrapUnits("中文ABC mixed 字幕", 5);
  for (const line of lines) assert.ok(textUnits(line) <= 5 + 1e-9);
});

test("字幕分页：每行不超字数、每页不超行数", () => {
  const words: Word[] = Array.from("这是一段用于检查字幕分页是否严格遵守行宽与行数的中文台词").map(
    (t, index) => ({ t, f: index * 6, n: 6 }),
  );
  const layout = layoutCaption(words, { maxCharsPerLine: 12, maxLines: 2 });
  assert.ok(layout.pages.length >= 2);
  for (const page of layout.pages) {
    assert.ok(page.lines.length <= 2);
    for (const line of page.lines) assert.ok(line.units <= 12 + 1e-9);
  }
  assert.equal(layout.pageOfWord.length, words.length);
});

test("字幕分页对超长英文词也能断行", () => {
  const words: Word[] = [{ t: "Supercalifragilisticexpialidocious", f: 0, n: 30 }];
  const layout = layoutCaption(words, { maxCharsPerLine: 8, maxLines: 2 });
  for (const page of layout.pages) {
    for (const line of page.lines) assert.ok(line.units <= 8 + 1e-9);
  }
});

test("单行字幕：短句保持基准字号", () => {
  const tokens = resolveTheme(
    { ...theme, caption: { ...theme.caption, maxLines: 1 } },
    { width: 1080, height: 1920 },
  );
  assert.equal(tokens.caption.maxLines, 1);
  assert.ok(tokens.caption.minFontSize <= tokens.caption.baseFontSize);
  assert.ok(tokens.caption.maxUnitsPerPage >= tokens.caption.maxCharsPerLine);
  const font = fitCaptionFont(
    10,
    tokens.caption.maxWidth,
    tokens.caption.baseFontSize,
    tokens.caption.minFontSize,
  );
  assert.equal(font, tokens.caption.baseFontSize);
});

test("单行字幕：长句先缩字号，不换行", () => {
  const tokens = resolveTheme(
    { ...theme, caption: { ...theme.caption, maxLines: 1 } },
    { width: 1080, height: 1920 },
  );
  const font = fitCaptionFont(
    26,
    tokens.caption.maxWidth,
    tokens.caption.baseFontSize,
    tokens.caption.minFontSize,
  );
  assert.ok(font < tokens.caption.baseFontSize, `font=${font} 应小于基准`);
  assert.ok(font >= tokens.caption.minFontSize, `font=${font} 不应低于下限`);
});

test("单行字幕：到字号下限仍放不下才分页", () => {
  const tokens = resolveTheme(
    { ...theme, caption: { ...theme.caption, maxLines: 1 } },
    { width: 1080, height: 1920 },
  );
  const chars = "一".repeat(tokens.caption.maxUnitsPerPage + 1);
  const words: Word[] = Array.from(chars).map((t, index) => ({ t, f: index * 6, n: 6 }));
  const layout = layoutCaption(words, {
    maxCharsPerLine: tokens.caption.maxCharsPerLine,
    maxLines: 1,
    maxUnitsPerPage: tokens.caption.maxUnitsPerPage,
  });
  assert.equal(layout.pages.length, 2);
  for (const page of layout.pages) {
    assert.equal(page.lines.length, 1);
    assert.ok(page.lines[0]!.units <= tokens.caption.maxUnitsPerPage + 1e-9);
  }
  const minFont = fitCaptionFont(
    tokens.caption.maxUnitsPerPage,
    tokens.caption.maxWidth,
    tokens.caption.baseFontSize,
    tokens.caption.minFontSize,
  );
  assert.ok(minFont >= tokens.caption.minFontSize);
  assert.ok(minFont <= tokens.caption.baseFontSize);
});

test("当前词：区间内命中，停顿保留上一个字", () => {
  const words: Word[] = [
    { t: "甲", f: 0, n: 10 },
    { t: "乙", f: 20, n: 10 },
  ];
  assert.equal(activeWordIndex(words, 0), 0);
  assert.equal(activeWordIndex(words, 9), 0);
  assert.equal(activeWordIndex(words, 10), 0);
  assert.equal(activeWordIndex(words, 19), 0);
  assert.equal(activeWordIndex(words, 20), 1);
  assert.equal(activeWordIndex(words, 99), 1);
});

test("翻页只由当前词决定", () => {
  const words: Word[] = Array.from("一二三四五六七八九十十一十二十三").map((t, index) => ({
    t,
    f: index * 5,
    n: 5,
  }));
  const layout = layoutCaption(words, { maxCharsPerLine: 5, maxLines: 1 });
  assert.equal(layout.pages.length, Math.ceil(words.length / 5));
  assert.equal(pageForFrame(words, layout, 0), 0);
  assert.equal(pageForFrame(words, layout, 5 * 5), 1);
  assert.equal(pageForFrame(words, layout, 5 * 10), 2);
});
