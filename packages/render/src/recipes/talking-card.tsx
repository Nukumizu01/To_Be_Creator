import { AbsoluteFill, useCurrentFrame } from "remotion";
import { cueActive, cueEnter, shotEnter, shotProgress } from "../anim";
import { activeWordIndex } from "../text/caption";
import { Caption } from "../components/Caption";
import { Stage } from "../components/Stage";
import type { ShotProps, SizeProps } from "../types";
import type { ThemeTokens } from "../theme";
import { cueAction, fitTitle, kickerStyle, progressRail, revealFrame } from "./shared";

/**
 * talking-card：口播卡。
 * 左对齐标题 + bullet 卡；字幕独立渲染。
 */
export const TalkingCard: React.FC<{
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
    maxHeight: size.height * (shot.bullets?.length ? 0.26 : 0.42),
    base: tokens.type.title,
    maxLines: 3,
  });

  const bullets = shot.bullets ?? [];
  const bulletBoxWidth = contentWidth;

  return (
    <AbsoluteFill>
      <Stage
        tokens={tokens}
        size={size}
        variant="card"
        durationInFrames={shot.durationInFrames}
        shotFrom={shot.from}
        chapterDurationInFrames={chapterDurationInFrames}
      >
        <div
          style={{
            height: "100%",
            display: "flex",
            flexDirection: "column",
            opacity: enter,
            transform: `translateY(${(1 - enter) * Math.round(tokens.minSide * 0.02)}px)`,
          }}
        >
          {shot.kicker ? (
            <div style={{ display: "flex" }}>
              <span style={kickerStyle(tokens)}>
                <span
                  style={{
                    width: Math.round(tokens.type.kicker * 0.32),
                    height: Math.round(tokens.type.kicker * 0.32),
                    borderRadius: "50%",
                    background: tokens.colors.accent,
                    display: "inline-block",
                  }}
                />
                {shot.kicker}
              </span>
            </div>
          ) : null}

          <div
            style={{
              marginTop: shot.kicker ? tokens.gap : 0,
              fontFamily: tokens.fontFamily,
              fontWeight: 800,
              color: tokens.colors.fg,
              lineHeight: 1.16,
              letterSpacing: "-0.015em",
              fontSize: title.fontSize,
              maxWidth: contentWidth,
            }}
          >
            {title.lines.map((line, index) => (
              <div key={index} style={{ whiteSpace: "pre" }}>
                {line}
              </div>
            ))}
            <div
              style={{
                marginTop: Math.round(title.fontSize * 0.28),
                height: Math.max(4, Math.round(tokens.minSide * 0.005)),
                width: `${Math.round(Math.max(0.08, spoken) * 100)}%`,
                maxWidth: Math.round(contentWidth * 0.62),
                background: `linear-gradient(90deg, ${tokens.colors.accent}, ${tokens.colors.accentSoft})`,
                borderRadius: 999,
              }}
            />
          </div>

          <div style={{ flex: 1 }} />

          {bullets.length > 0 ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: Math.round(tokens.gap * 0.62),
                width: bulletBoxWidth,
              }}
            >
              {bullets.map((bullet, index) => {
                const at = revealFrame(shot, index);
                const reveal = cueEnter(frame, at, shot.durationInFrames);
                if (reveal <= 0) return null;
                const action = cueAction(shot, index);
                const highlighted = action === "highlight" && cueActive(frame, at);
                const zoomed = action === "zoom" ? 1 + reveal * 0.02 : 1;

                return (
                  <div
                    key={index}
                    style={{
                      opacity: reveal,
                      transform: `translateX(${(1 - reveal) * -Math.round(
                        tokens.minSide * 0.03,
                      )}px) scale(${zoomed})`,
                      transformOrigin: "left center",
                      display: "flex",
                      alignItems: "center",
                      gap: Math.round(tokens.gap * 0.5),
                      padding: `${Math.round(tokens.type.body * 0.72)}px ${Math.round(
                        tokens.type.body * 0.95,
                      )}px`,
                      borderRadius: tokens.radius,
                      background: highlighted ? tokens.colors.accentSoft : tokens.colors.surface,
                      border: `1px solid ${
                        highlighted ? tokens.colors.accent : tokens.colors.line
                      }`,
                    }}
                  >
                    <span
                      style={{
                        width: Math.round(tokens.type.body * 0.28),
                        height: Math.round(tokens.type.body * 0.9),
                        borderRadius: 999,
                        background: highlighted
                          ? tokens.colors.accent
                          : tokens.colors.surfaceStrong,
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontFamily: tokens.fontFamily,
                        fontSize: tokens.type.body,
                        fontWeight: 600,
                        lineHeight: 1.35,
                        color: highlighted ? tokens.colors.fg : tokens.colors.muted,
                        wordBreak: "break-word",
                      }}
                    >
                      {bullet}
                    </span>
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
