/**
 * 品牌套件 → 布局 token。
 *
 * 规则（design §13 / §14）：
 * - 模板不得自带硬编码颜色/字体，一律从 theme 读
 * - 字号、安全区、间距全部按画面短边/高度换算成相对单位
 * - 同一份组件同时服务 9:16 与 16:9
 */

import type {
  CaptionHighlightMode,
  SizeProps,
  ThemeCaption,
  ThemeLogo,
  ThemeProps,
} from "./types";

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace("#", "");
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** sRGB 相对亮度（0–1），用于自动决定黑/白前景。 */
export function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export interface CaptionTokens {
  fontSize: number;
  lineHeight: number;
  bottom: number;
  maxWidth: number;
  maxCharsPerLine: number;
  maxLines: number;
  style: ThemeCaption["style"];
  highlight: CaptionHighlightMode;
  paddingX: number;
  paddingY: number;
  radius: number;
  letterSpacingEm: number;
}

export interface ThemeTokens {
  colors: {
    bg: string;
    fg: string;
    accent: string;
    muted: string;
    surface: string;
    surfaceStrong: string;
    accentSoft: string;
    line: string;
  };
  fontFamily: string;
  minSide: number;
  safe: {
    x: number;
    top: number;
    captionBottom: number;
  };
  type: {
    kicker: number;
    title: number;
    hero: number;
    body: number;
    chip: number;
    caption: number;
  };
  radius: number;
  gap: number;
  logo: ThemeLogo | null;
  logoHeight: number;
  caption: CaptionTokens;
}

export function resolveTheme(theme: ThemeProps, size: SizeProps): ThemeTokens {
  const minSide = Math.min(size.width, size.height);
  const [bg = "#000000", fg = "#FFFFFF", accent = fg] = theme.palette;
  const fgIsLight = luminance(fg) > 0.5;
  const surfaceBase = fgIsLight ? fg : bg;

  const safeX = Math.round(minSide * 0.062);
  const safeTop = Math.round(size.height * 0.058);
  const captionBottom = Math.max(
    Math.round(size.height * 0.045),
    Math.round((theme.caption.safeBottomPx * size.height) / 1920),
  );

  const captionMaxWidth = size.width - safeX * 2;
  const maxChars = Math.max(4, theme.caption.maxCharsPerLine);
  // 双约束：横向按「一行 N 个字」反推，纵向不超过画面高度的 6.2%。
  const captionFont = Math.max(
    12,
    Math.min(
      Math.floor(captionMaxWidth / (maxChars * 1.02)),
      Math.round(size.height * 0.062),
    ),
  );

  return {
    colors: {
      bg,
      fg,
      accent,
      muted: withAlpha(fg, 0.62),
      surface: withAlpha(surfaceBase, fgIsLight ? 0.08 : 0.07),
      surfaceStrong: withAlpha(surfaceBase, fgIsLight ? 0.14 : 0.12),
      accentSoft: withAlpha(accent, 0.16),
      line: withAlpha(fg, 0.16),
    },
    fontFamily: `"${theme.font}", "Noto Sans SC", "Microsoft YaHei", sans-serif`,
    minSide,
    safe: {
      x: safeX,
      top: safeTop,
      captionBottom,
    },
    type: {
      kicker: Math.round(minSide * 0.026),
      title: Math.round(minSide * 0.078),
      hero: Math.round(minSide * 0.108),
      body: Math.round(minSide * 0.036),
      chip: Math.round(minSide * 0.03),
      caption: captionFont,
    },
    radius: Math.round(minSide * 0.024),
    gap: Math.round(minSide * 0.032),
    logo: theme.logo ?? null,
    logoHeight: Math.round(minSide * 0.048),
    caption: {
      fontSize: captionFont,
      lineHeight: 1.32,
      bottom: captionBottom,
      maxWidth: captionMaxWidth,
      maxCharsPerLine: maxChars,
      maxLines: theme.caption.maxLines,
      style: theme.caption.style,
      highlight: theme.caption.highlight ?? "char",
      paddingX: Math.round(captionFont * 0.5),
      paddingY: Math.round(captionFont * 0.22),
      radius: Math.round(captionFont * 0.28),
      letterSpacingEm: 0,
    },
  };
}
