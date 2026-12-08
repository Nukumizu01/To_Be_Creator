import { STYLE_PACK_IDS, type StylePack, type StylePackId } from "./types.ts";

const HEX = /^#[0-9a-fA-F]{6}$/;

export function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** WCAG 相对亮度。 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 对比度，1–21。 */
export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const light = Math.max(a, b);
  const dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}

export function isStylePackId(value: unknown): value is StylePackId {
  return typeof value === "string" && (STYLE_PACK_IDS as readonly string[]).includes(value);
}

/**
 * 校验一个 Style Pack。返回错误列表；空数组表示通过。
 * 只做确定性检查，不读参考图、不调模型。
 */
export function validateStylePack(pack: StylePack): string[] {
  const errors: string[] = [];
  if (!isStylePackId(pack.id)) errors.push(`未知 id：${String(pack.id)}`);
  if (!/^\d+\.\d+\.\d+$/u.test(pack.version)) errors.push(`version 不是语义化版本：${pack.version}`);
  if (pack.label.trim().length === 0) errors.push("label 为空");
  if (pack.bestFor.length === 0) errors.push("bestFor 为空");

  if (pack.palette.length !== 3) errors.push("palette 必须是 [背景, 墨色, 强调色]");
  for (const color of pack.palette) {
    if (!HEX.test(color)) errors.push(`颜色不是 #RRGGBB：${color}`);
  }
  if (pack.backgroundTones) {
    for (const color of pack.backgroundTones) {
      if (!HEX.test(color)) errors.push(`backgroundTones 颜色非法：${color}`);
    }
  }

  if (pack.type.font.trim().length === 0) errors.push("font 为空");
  if (!(pack.type.titleScale > 0 && pack.type.titleScale < 1)) errors.push("titleScale 必须在 0–1");
  if (!(pack.type.heroScale > 0 && pack.type.heroScale < 1)) errors.push("heroScale 必须在 0–1");
  if (pack.motion.trim().length === 0) errors.push("motion 为空");
  if (pack.prompt.trim().length === 0) errors.push("prompt 为空");

  const c = pack.constraints;
  if (!(c.maxSolidBlockArea >= 0 && c.maxSolidBlockArea <= 0.4)) {
    errors.push(`maxSolidBlockArea 越界：${c.maxSolidBlockArea}`);
  }
  if (!(c.accentArea >= 0 && c.accentArea <= 0.4)) errors.push(`accentArea 越界：${c.accentArea}`);
  if (!Number.isInteger(c.maxTextLayers) || c.maxTextLayers < 1) {
    errors.push(`maxTextLayers 非法：${c.maxTextLayers}`);
  }
  if (!Number.isInteger(c.maxTextChars) || c.maxTextChars < 4) {
    errors.push(`maxTextChars 非法：${c.maxTextChars}`);
  }
  if (!(c.minContrast >= 1 && c.minContrast <= 21)) errors.push(`minContrast 越界：${c.minContrast}`);

  if (HEX.test(pack.palette[1] ?? "") && HEX.test(pack.palette[0] ?? "")) {
    const ratio = contrastRatio(pack.palette[1]!, pack.palette[0]!);
    if (ratio < c.minContrast) {
      errors.push(`墨色/背景对比度 ${ratio.toFixed(2)} < ${c.minContrast}`);
    }
  }

  return errors;
}
