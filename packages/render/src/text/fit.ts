/**
 * 文本排版估算（纯函数，无 DOM）。
 *
 * 为什么要自己算：模板必须保证「9:16 与 16:9 文字都不溢出」，
 * 而 Web 字体度量在渲染时不可用于布局决策（也不该在组件里做语义判断）。
 * 这里用保守的字宽模型 + 整数像素阶梯，保证最坏情况也装得下：
 * - CJK / 全角标点：1em
 * - 拉丁大写：0.62em，小写：0.56em，窄字符：0.32em，空格：0.3em
 *
 * 结果只是布局参数（字号、行数），不改变内容。
 */

export interface FitRequest {
  text: string;
  maxWidth: number;
  maxHeight: number;
  maxLines: number;
  baseFontSize: number;
  minFontSize?: number;
  lineHeight: number;
  /** 字距（em），默认 0。 */
  letterSpacingEm?: number;
}

export interface FitResult {
  fontSize: number;
  lines: string[];
  width: number;
  height: number;
  fits: boolean;
}

export function charUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code > 0x2e7f) return 1; // CJK、全角标点、假名、谚文
  if (code <= 0x20) return 0.3;
  if ("iIlj|!.,:;'".includes(ch)) return 0.32;
  if ("mwMW@".includes(ch)) return 0.86;
  if (ch === " ") return 0.3;
  if (ch >= "A" && ch <= "Z") return 0.64;
  if (ch >= "0" && ch <= "9") return 0.56;
  if (ch >= "a" && ch <= "z") return 0.56;
  return 0.55;
}

export function textUnits(text: string): number {
  let units = 0;
  for (const ch of text) units += charUnits(ch);
  return units;
}

/** 贪心换行：以 em 为单位，保证每行 ≤ maxUnits。 */
export function wrapUnits(text: string, maxUnits: number): string[] {
  if (maxUnits <= 0) return [text];
  const lines: string[] = [];
  let line = "";
  let units = 0;
  for (const ch of text) {
    const u = charUnits(ch);
    if (units + u > maxUnits && line.length > 0) {
      lines.push(line);
      line = "";
      units = 0;
    }
    line += ch;
    units += u;
  }
  if (line.length > 0 || lines.length === 0) lines.push(line);
  return lines;
}

/** 在整数像素阶梯上找「能装下」的最大字号。 */
export function fitText(request: FitRequest): FitResult {
  const {
    text,
    maxWidth,
    maxHeight,
    maxLines,
    baseFontSize,
    minFontSize = 8,
    lineHeight,
    letterSpacingEm = 0,
  } = request;

  const start = Math.max(minFontSize, Math.floor(baseFontSize));

  for (let size = start; size >= minFontSize; size -= 2) {
    const maxUnits = maxWidth / size;
    // 显式换行是标题块的一部分：先按 \n 分段，再对每段做贪心换行。
    const lines = text
      .split(/\r?\n/u)
      .flatMap((paragraph) => (paragraph.length > 0 ? wrapUnits(paragraph, maxUnits) : [""]));
    const widest = Math.max(...lines.map(textUnits));
    const width = widest * size + Math.max(0, widest - 1) * letterSpacingEm * size;
    const height = lines.length * size * lineHeight;
    const candidate: FitResult = {
      fontSize: size,
      lines,
      width,
      height,
      fits: lines.length <= maxLines && width <= maxWidth + 0.5 && height <= maxHeight + 0.5,
    };
    if (candidate.fits) return candidate;
  }

  // 最小字号都装不下：返回最小字号的结果并标记 fits=false，由调用方决定降级（省略号/换页）。
  const size = minFontSize;
  const lines = text
    .split(/\r?\n/u)
    .flatMap((paragraph) =>
      paragraph.length > 0 ? wrapUnits(paragraph, Math.max(1, maxWidth / size)) : [""],
    );
  const widest = Math.max(...lines.map(textUnits));
  return {
    fontSize: size,
    lines,
    width: widest * size + Math.max(0, widest - 1) * letterSpacingEm * size,
    height: lines.length * size * lineHeight,
    fits: false,
  };
}
