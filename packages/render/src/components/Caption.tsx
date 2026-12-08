import { useMemo } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { beatFrames, ramp } from "../anim";
import { activeWordIndex, fitCaptionFont, layoutCaption, pageForFrame } from "../text/caption";
import { buildPhraseGroups, inGroup, phraseGroupAt } from "../text/highlight";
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
        maxUnitsPerPage: caption.maxUnitsPerPage,
      }),
    [words, caption.maxCharsPerLine, caption.maxLines, caption.maxUnitsPerPage],
  );

  const pageIndex = layout.pages.length > 0 ? pageForFrame(words, layout, frame) : -1;
  const page = pageIndex >= 0 ? layout.pages[pageIndex] : undefined;
  const pageFontSize = page
    ? fitCaptionFont(
        Math.max(...page.lines.map((line) => line.units)),
        caption.maxWidth,
        caption.baseFontSize,
        caption.minFontSize,
      )
    : caption.fontSize;
  const active = activeWordIndex(words, frame);
  const mode = caption.highlight;

  const phraseGroups = useMemo(() => buildPhraseGroups(words), [words]);
  const activeGroup = useMemo(
    () => (mode === "phrase" ? phraseGroupAt(phraseGroups, active) : undefined),
    [mode, phraseGroups, active],
  );
  const activeLine = useMemo(() => {
    if (mode !== "line" || !page) return -1;
    return page.lines.findIndex((line) =>
      line.segments.some((segment) => segment.wordIndex === active),
    );
  }, [mode, page, active]);

  if (!page) return null;

  const pageStart = words[page.firstWord]?.f ?? 0;
  const enter = pageIndex === 0 ? 1 : ramp(frame, pageStart, beatFrames(durationInFrames, 0.05));

  // brand 不再等于「带底板卡片」：参考片的品牌感来自字体、字距和一层暗角，
  // 不是一块半透明色块。只有显式 boxed 才画底板。
  const boxed = caption.style === "boxed";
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
            border: boxed ? `1px solid ${colors.line}` : "none",
            boxShadow: boxed ? `0 ${Math.round(caption.fontSize * 0.12)}px ${Math.round(
              caption.fontSize * 0.6,
            )}px rgba(0,0,0,0.35)` : "none",
            backdropFilter: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: Math.round(pageFontSize * 0.08),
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
                fontSize: pageFontSize,
                lineHeight: caption.lineHeight,
                fontWeight: branded ? 600 : 500,
                letterSpacing: branded ? "0.02em" : "0em",
                color: colors.fg,
                textShadow: boxed ? "none" : `0 2px 22px rgba(0,0,0,0.92)`,
                maxWidth: caption.maxWidth,
              }}
            >
              {line.segments.map((segment, si) => {
                const isActive =
                  mode === "none"
                    ? false
                    : mode === "line"
                      ? li === activeLine
                      : mode === "phrase"
                        ? inGroup(activeGroup, segment.wordIndex)
                        : segment.wordIndex === active;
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
