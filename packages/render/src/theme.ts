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

/** 线性混色，用于同一强调色的高光/阴影档位。只接受 #rrggbb。 */
export function mixHex(hex: string, target: string, amount: number): string {
  const a = hexToRgb(hex);
  const b = hexToRgb(target);
  const mix = (from: number, to: number) =>
    Math.round(from + (to - from) * amount)
      .toString(16)
      .padStart(2, "0");
  return `#${mix(a.r, b.r)}${mix(a.g, b.g)}${mix(a.b, b.b)}`;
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
  /** 单行字号上限（短边 3.6%）。 */
  baseFontSize: number;
  /** 单行字号下限（短边 3%）；到下限仍放不下才分页。 */
  minFontSize: number;
  /** 单页可容纳的字宽单位；用于「先缩字号、再分页」。 */
  maxUnitsPerPage: number;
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
  // 参考片的字幕是「安静的一行白字」，不是占满屏幕的大字卡片。
  // 单行策略（P0-5）：先按短边 3.6% 给基准字号，长句优先缩字号；
  // 缩到短边 3% 仍放不下才分页。
  const baseCaptionFont = Math.max(
    28,
    Math.min(
      44,
      Math.round(minSide * 0.036),
      Math.floor(captionMaxWidth / (maxChars * 1.02)),
    ),
  );
  const minCaptionFont = Math.min(
    baseCaptionFont,
    Math.max(24, Math.round(minSide * 0.03)),
  );
  const widthUnits = Math.floor(captionMaxWidth / (minCaptionFont * 1.02));
  // 单页最多放到基准字数的 2 倍，避免 16:9 上出现铺满整行的长句。
  const captionMaxUnits = Math.max(maxChars, Math.min(widthUnits, maxChars * 2));
  const captionFont = baseCaptionFont;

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
      // 参考片的标题更接近 150–170px（1080 短边）；旧值 0.108 约 116px，
      // 会让画面重心偏小、字幕反而抢戏。
      title: Math.round(minSide * 0.09),
      hero: Math.round(minSide * 0.145),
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
      baseFontSize: baseCaptionFont,
      minFontSize: minCaptionFont,
      maxUnitsPerPage: captionMaxUnits,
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
