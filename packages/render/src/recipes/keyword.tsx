import { AbsoluteFill, useCurrentFrame } from "remotion";
import { cueActive, cueEnter, shotEnter, shotProgress } from "../anim";
import { activeWordIndex } from "../text/caption";
import { Caption } from "../components/Caption";
import { Stage } from "../components/Stage";
import type { ShotProps, SizeProps } from "../types";
import type { ThemeTokens } from "../theme";
import { cueAction, fitTitle, kickerStyle, progressRail, revealFrame } from "./shared";

/**
 * keyword：大关键词卡。
 * 标题占据主视觉，bullet 变成 chip；强调仍由 cue 的**位置**决定。
 */
export const Keyword: React.FC<{
  shot: ShotProps;
  tokens: ThemeTokens;
  size: SizeProps;
  chapterDurationInFrames: number;
}> = ({ shot, tokens, size, chapterDurationInFrames }) => {
  const frame = useCurrentFrame();
  const enter = shotEnter(frame, shot.durationInFrames);
  const progress = shotProgress(frame, shot.durationInFrames);
  const active = activeWordIndex(shot.words, frame);
  const spoken = shot.words.length > 0 ? (active + 1) / shot.words.length : progress;

  const contentWidth = size.width - tokens.safe.x * 2;
  const title = fitTitle({
    text: shot.title,
    tokens,
    maxWidth: contentWidth,
    maxHeight: size.height * 0.4,
    base: tokens.type.hero,
    maxLines: 3,
    lineHeight: 1.12,
  });

  const bullets = shot.bullets ?? [];

  return (
    <AbsoluteFill>
      <Stage
        tokens={tokens}
        size={size}
        variant="keyword"
        durationInFrames={shot.durationInFrames}
        shotFrom={shot.from}
        chapterDurationInFrames={chapterDurationInFrames}
      >
        <div
          style={{
            height: "100%",
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: tokens.gap,
            opacity: enter,
            transform: `translateY(${(1 - enter) * Math.round(tokens.minSide * 0.025)}px)`,
          }}
        >
          {shot.kicker ? (
            <div style={{ display: "flex" }}>
              <span style={kickerStyle(tokens)}>
                <span
                  style={{
                    width: Math.round(tokens.type.kicker * 0.32),
                    height: Math.round(tokens.type.kicker * 0.32),
                    borderRadius: 2,
                    background: tokens.colors.accent,
                    display: "inline-block",
                    transform: "rotate(45deg)",
                  }}
                />
                {shot.kicker}
              </span>
            </div>
          ) : null}

          <div
            style={{
              fontFamily: tokens.fontFamily,
              fontWeight: 800,
              color: tokens.colors.fg,
              lineHeight: 1.12,
              letterSpacing: "-0.02em",
              fontSize: title.fontSize,
              maxWidth: contentWidth,
            }}
          >
            {title.lines.map((line, index) => (
              <div key={index} style={{ whiteSpace: "pre" }}>
                {line}
              </div>
            ))}
          </div>

          <div
            style={{
              height: Math.max(6, Math.round(tokens.minSide * 0.008)),
              width: `${Math.round(Math.max(0.1, Math.min(0.72, spoken * 0.72)) * 100)}%`,
              maxWidth: contentWidth,
              background: `linear-gradient(90deg, ${tokens.colors.accent} 0%, ${tokens.colors.accentSoft} 100%)`,
              borderRadius: 999,
            }}
          />

          {bullets.length > 0 ? (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: Math.round(tokens.gap * 0.55),
                marginTop: Math.round(tokens.gap * 0.4),
                maxWidth: contentWidth,
              }}
            >
              {bullets.map((bullet, index) => {
                const at = revealFrame(shot, index);
                const reveal = cueEnter(frame, at, shot.durationInFrames);
                if (reveal <= 0) return null;
                const action = cueAction(shot, index);
                const highlighted = action === "highlight" && cueActive(frame, at);

                return (
                  <div
                    key={index}
                    style={{
                      opacity: reveal,
                      transform: `translateY(${(1 - reveal) * Math.round(
                        tokens.minSide * 0.018,
                      )}px)`,
                      padding: `${Math.round(tokens.type.chip * 0.55)}px ${Math.round(
                        tokens.type.chip * 0.95,
                      )}px`,
                      borderRadius: 999,
                      border: `1.5px solid ${
                        highlighted ? tokens.colors.accent : tokens.colors.line
                      }`,
                      background: highlighted ? tokens.colors.accentSoft : tokens.colors.surface,
                      color: highlighted ? tokens.colors.accent : tokens.colors.fg,
                      fontFamily: tokens.fontFamily,
                      fontSize: tokens.type.chip,
                      fontWeight: 600,
                      lineHeight: 1.2,
                      maxWidth: contentWidth,
                      wordBreak: "break-word",
                    }}
                  >
                    {bullet}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </Stage>

      <div style={progressRail(tokens, progress)} />
      <Caption words={shot.words} tokens={tokens} durationInFrames={shot.durationInFrames} />
    </AbsoluteFill>
  );
};
