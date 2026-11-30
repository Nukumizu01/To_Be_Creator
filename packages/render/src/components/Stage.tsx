import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from "remotion";
import { ramp, shotProgress } from "../anim";
import type { SizeProps, ThemeLogo } from "../types";
import type { ThemeTokens } from "../theme";

/**
 * 画面底座：背景、网格、暗角、logo。
 * 只吃物理参数（像素、颜色、帧号），不做任何语义判断。
 */
export const Stage: React.FC<{
  tokens: ThemeTokens;
  size: SizeProps;
  variant: "card" | "keyword";
  durationInFrames: number;
  shotFrom: number;
  chapterDurationInFrames: number;
  children: ReactNode;
}> = ({ tokens, size, variant, durationInFrames, shotFrom, chapterDurationInFrames, children }) => {
  const frame = useCurrentFrame();
  const progress = shotProgress(frame, durationInFrames);
  const { colors, safe, caption } = tokens;

  const captionReserve =
    caption.fontSize * caption.lineHeight * caption.maxLines +
    caption.paddingY * 2 +
    safe.captionBottom;

  const glowX = variant === "keyword" ? 72 : 18;
  const glowY = variant === "keyword" ? 12 : 4;

  const background: CSSProperties = {
    backgroundColor: colors.bg,
    backgroundImage: [
      `radial-gradient(90% 60% at ${glowX}% ${glowY}%, ${colors.accentSoft} 0%, rgba(0,0,0,0) 62%)`,
      `radial-gradient(70% 50% at ${100 - glowX}% ${90 - glowY}%, ${colors.surfaceStrong} 0%, rgba(0,0,0,0) 70%)`,
      variant === "keyword"
        ? `repeating-linear-gradient(115deg, ${colors.line} 0px, ${colors.line} 1px, transparent 1px, transparent ${Math.round(
            tokens.minSide * 0.11,
          )}px)`
        : `repeating-linear-gradient(0deg, ${colors.line} 0px, ${colors.line} 1px, transparent 1px, transparent ${Math.round(
            tokens.minSide * 0.12,
          )}px)`,
    ].join(", "),
  };

  return (
    <AbsoluteFill style={background}>
      <AbsoluteFill
        style={{
          backgroundImage: `radial-gradient(120% 90% at 50% 45%, rgba(0,0,0,0) 40%, rgba(0,0,0,0.55) 100%)`,
        }}
      />

      {/* 缓慢推近：进度来自帧号，不用 CSS 动画 */}
      <AbsoluteFill
        style={{
          transform: `scale(${1 + progress * 0.035})`,
          transformOrigin: variant === "keyword" ? "72% 20%" : "20% 10%",
        }}
      >
        <div
          style={{
            position: "absolute",
            right: -Math.round(size.width * 0.18),
            top: Math.round(size.height * (variant === "keyword" ? 0.04 : 0.3)),
            width: Math.round(size.width * 0.62),
            height: Math.round(size.width * 0.62),
            borderRadius: "50%",
            border: `1.5px solid ${colors.line}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: -Math.round(size.width * 0.06),
            top: Math.round(size.height * (variant === "keyword" ? 0.12 : 0.38)),
            width: Math.round(size.width * 0.38),
            height: Math.round(size.width * 0.38),
            borderRadius: "50%",
            border: `1.5px solid ${colors.accentSoft}`,
          }}
        />
      </AbsoluteFill>

      <Logo
        logo={tokens.logo ?? null}
        tokens={tokens}
        frame={frame}
        durationInFrames={durationInFrames}
        shotFrom={shotFrom}
        chapterDurationInFrames={chapterDurationInFrames}
      />

      <AbsoluteFill
        style={{
          paddingTop: safe.top,
          paddingLeft: safe.x,
          paddingRight: safe.x,
          paddingBottom: Math.max(captionReserve, Math.round(size.height * 0.08)),
        }}
      >
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/** logo 的时间位置来自 theme.logo.placement；空间位置固定右上/右下，避免遮挡主体。 */
const Logo: React.FC<{
  logo: ThemeTokens["logo"] | null;
  tokens: ThemeTokens;
  frame: number;
  durationInFrames: number;
  shotFrom: number;
  chapterDurationInFrames: number;
}> = ({ logo, tokens, frame, durationInFrames, shotFrom, chapterDurationInFrames }) => {
  if (!logo) return null;
  const isIntro = logo.placement === "intro" && shotFrom === 0;
  const isOutro =
    logo.placement === "outro" && shotFrom + durationInFrames === chapterDurationInFrames;
  const isWatermark = logo.placement === "watermark";
  if (!isIntro && !isOutro && !isWatermark) return null;

  const fade = ramp(frame, 0, Math.max(1, Math.round(durationInFrames * 0.15)));
  const opacity = logo.opacity * (isWatermark ? 1 : fade);
  // outro 放在字幕区上方，避免压住字幕（9:16 尤其明显）。
  const captionBlock =
    tokens.caption.fontSize * tokens.caption.lineHeight * tokens.caption.maxLines +
    tokens.caption.paddingY * 2;
  const bottom = isOutro
    ? tokens.caption.bottom + captionBlock + Math.round(tokens.gap * 0.4)
    : undefined;

  return (
    <div
      style={{
        position: "absolute",
        right: tokens.safe.x,
        top: isOutro ? undefined : tokens.safe.top,
        bottom,
        opacity,
        display: "flex",
        alignItems: "center",
        gap: Math.round(tokens.minSide * 0.012),
      }}
    >
      <Img
        src={staticFile(logo.src)}
        style={{ height: tokens.logoHeight, width: "auto", display: "block" }}
      />
    </div>
  );
};

export type { ThemeLogo };
