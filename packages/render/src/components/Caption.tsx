import { useMemo } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { beatFrames, ramp } from "../anim";
import { activeWordIndex, layoutCaption, pageForFrame } from "../text/caption";
import type { Word } from "../types";
import type { ThemeTokens } from "../theme";

/**
 * 强制字幕。
 *
 * 布局来自物理词流：分页只看每行字数上限与最大行数，
 * 高亮只看「当前帧落在哪个字的 [f, f+n)」。
 */
export const Caption: React.FC<{
  words: Word[];
  tokens: ThemeTokens;
  durationInFrames: number;
}> = ({ words, tokens, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { caption, colors } = tokens;

  const layout = useMemo(
    () =>
      layoutCaption(words, {
        maxCharsPerLine: caption.maxCharsPerLine,
        maxLines: caption.maxLines,
      }),
    [words, caption.maxCharsPerLine, caption.maxLines],
  );

  if (layout.pages.length === 0) return null;

  const pageIndex = pageForFrame(words, layout, frame);
  const page = layout.pages[pageIndex];
  if (!page) return null;

  const active = activeWordIndex(words, frame);
  const pageStart = words[page.firstWord]?.f ?? 0;
  const enter = pageIndex === 0 ? 1 : ramp(frame, pageStart, beatFrames(durationInFrames, 0.05));

  const boxed = caption.style !== "plain";
  const branded = caption.style === "brand";

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <div
        style={{
          position: "absolute",
          left: tokens.safe.x,
          right: tokens.safe.x,
          bottom: caption.bottom,
          display: "flex",
          justifyContent: "center",
          opacity: enter,
          transform: `translateY(${(1 - enter) * Math.round(caption.fontSize * 0.35)}px)`,
        }}
      >
        <div
          style={{
            maxWidth: caption.maxWidth,
            padding: boxed ? `${caption.paddingY}px ${caption.paddingX}px` : 0,
            borderRadius: caption.radius,
            background: boxed ? colors.surfaceStrong : "transparent",
            border: branded ? `1px solid ${colors.line}` : "none",
            boxShadow: boxed ? `0 ${Math.round(caption.fontSize * 0.12)}px ${Math.round(
              caption.fontSize * 0.6,
            )}px rgba(0,0,0,0.35)` : "none",
            backdropFilter: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: Math.round(caption.fontSize * 0.08),
          }}
        >
          {page.lines.map((line, li) => (
            <div
              key={li}
              style={{
                display: "flex",
                justifyContent: "center",
                alignItems: "baseline",
                whiteSpace: "pre",
                fontFamily: tokens.fontFamily,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
                fontWeight: 700,
                color: colors.fg,
                textShadow: boxed ? "none" : `0 2px 18px rgba(0,0,0,0.85)`,
                maxWidth: caption.maxWidth,
              }}
            >
              {line.segments.map((segment, si) => {
                const isActive = segment.wordIndex === active;
                return (
                  <span
                    key={si}
                    style={{
                      color: isActive ? colors.accent : colors.fg,
                      transform: isActive ? "translateY(-1px)" : "none",
                      display: "inline-block",
                    }}
                  >
                    {segment.text}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
};
