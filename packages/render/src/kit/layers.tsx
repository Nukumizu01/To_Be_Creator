import type { CSSProperties } from "react";
import { Img, staticFile } from "remotion";
import { fitText } from "../text/fit";
import { withAlpha, type ThemeTokens } from "../theme";
import type { SizeProps } from "../types";
import { iconPath } from "./icons";
import { regionPx } from "./layout";
import { enterFrames, motionVisual, progressAt, visibleChars } from "./motion";
import type { ChartLayer, IconLayer, ImageLayer, Layer, ShapeLayer, TextLayer } from "./types";

/**
 * 图层渲染器：只吃物理参数（region / 帧 / token），不做语义判断。
 * 每个 kind 一个组件；未知 kind 在 zod 层就被拒绝。
 */

export interface LayerViewProps {
  layer: Layer;
  tokens: ThemeTokens;
  size: SizeProps;
  frame: number;
  durationInFrames: number;
}

const TEXT_BASE: Record<TextLayer["size"], (tokens: ThemeTokens) => number> = {
  hero: (tokens) => tokens.type.hero,
  stat: (tokens) => Math.round(tokens.minSide * 0.185),
  title: (tokens) => tokens.type.title,
  body: (tokens) => tokens.type.body,
  label: (tokens) => Math.round(tokens.minSide * 0.034),
};

const TEXT_WEIGHT: Record<NonNullable<TextLayer["weight"]>, number> = {
  regular: 500,
  bold: 700,
  black: 900,
};

function colorOf(tokens: ThemeTokens, color: TextLayer["color"]): string {
  if (color === "accent") return tokens.colors.accent;
  if (color === "muted") return tokens.colors.muted;
  return tokens.colors.fg;
}

function motionStyle(
  visual: ReturnType<typeof motionVisual>,
  opacity = 1,
): CSSProperties {
  return {
    opacity: visual.opacity * opacity,
    transform: `translate(${visual.x}px, ${visual.y}px) scale(${visual.scale * visual.emphasisScale}) rotate(${visual.rotate}deg)`,
    filter: visual.blur > 0.5 ? `blur(${visual.blur.toFixed(1)}px)` : "none",
    clipPath:
      visual.clipRight < 99.5
        ? `inset(0 ${Math.max(0, visual.clipRight).toFixed(1)}% 0 0)`
        : undefined,
  };
}

export const LayerView: React.FC<LayerViewProps> = (props) => {
  const layer = props.layer;
  switch (layer.kind) {
    case "text":
      return <TextLayerView {...props} layer={layer} />;
    case "shape":
      return <ShapeLayerView {...props} layer={layer} />;
    case "icon":
      return <IconLayerView {...props} layer={layer} />;
    case "chart":
      return <ChartLayerView {...props} layer={layer} />;
    case "image":
      return <ImageLayerView {...props} layer={layer} />;
    default:
      return null;
  }
};

const TextLayerView: React.FC<LayerViewProps & { layer: TextLayer }> = ({
  layer,
  tokens,
  size,
  frame,
  durationInFrames,
}) => {
  const rect = regionPx(layer.region ?? [0, 0, 1, 1], size);
  const base = TEXT_BASE[layer.size](tokens);
  const fit = fitText({
    text: layer.text,
    maxWidth: rect.width,
    maxHeight: rect.height,
    maxLines: layer.maxLines ?? (layer.size === "hero" ? 3 : layer.size === "stat" ? 1 : 2),
    baseFontSize: base,
    minFontSize: Math.max(14, Math.round(base * 0.38)),
    lineHeight: 1.16,
  });

  const motion = layer.motion;
  const at = motion.atFrame ?? 0;
  const enter = enterFrames(durationInFrames, motion.preset, motion.speed);
  const visual = motionVisual({
    frame,
    durationInFrames,
    motion,
    minSide: tokens.minSide,
    seed: layer.id,
  });

  const stagger = motion.stagger;
  const step = stagger?.stepFrames ?? Math.max(1, Math.round(enter * 0.45));
  const chars = Array.from(layer.text);
  const visible = motion.preset === "type-on" ? visibleChars(layer.text, visual.reveal) : chars.length;
  let charCursor = 0;

  const color = colorOf(tokens, layer.color);
  const align = layer.align ?? "left";

  return (
    <div
      style={{
        position: "absolute",
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        display: "flex",
        flexDirection: "column",
        justifyContent: layer.size === "stat" ? "flex-end" : "center",
        alignItems:
          align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start",
        textAlign: align,
        ...motionStyle(visual, layer.opacity),
      }}
    >
      {fit.lines.map((line, lineIndex) => {
        const lineAt = stagger ? at + lineIndex * step : at;
        const lineP =
          stagger?.unit === "line" ? progressAt(frame, lineAt, enter, motion.preset) : 1;
        const lineStart = charCursor;
        const shown = chars.slice(lineStart, lineStart + line.length);
        charCursor += line.length;
        const remaining = Math.max(0, visible - lineStart);

        return (
          <div
            key={lineIndex}
            style={{
              fontFamily: tokens.fontFamily,
              fontSize: fit.fontSize,
              fontWeight:
                TEXT_WEIGHT[layer.weight ?? (layer.size === "body" ? "regular" : "black")],
              lineHeight: 1.16,
              letterSpacing: layer.size === "hero" ? "-0.02em" : "0em",
              color,
              whiteSpace: "pre",
              opacity: lineP,
              transform: `translateY(${(1 - lineP) * tokens.minSide * 0.02}px)`,
              textShadow:
                visual.glow > 0
                  ? `0 0 ${Math.round(tokens.minSide * 0.05 * visual.glow)}px ${withAlpha(
                      tokens.colors.accent,
                      0.85,
                    )}`
                  : layer.size === "stat"
                    ? `0 ${Math.round(tokens.minSide * 0.01)}px ${Math.round(
                        tokens.minSide * 0.04,
                      )}px rgba(0,0,0,0.55)`
                    : "none",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {stagger?.unit === "char"
              ? shown.map((char, charIndex) => {
                  if (charIndex >= remaining) return null;
                  const p = progressAt(
                    frame,
                    at + (lineStart + charIndex) * step,
                    enter,
                    motion.preset,
                  );
                  return (
                    <span
                      key={charIndex}
                      style={{
                        display: "inline-block",
                        opacity: p,
                        transform: `translateY(${(1 - p) * tokens.minSide * 0.015}px)`,
                      }}
                    >
                      {char}
                    </span>
                  );
                })
              : shown.slice(0, remaining).join("")}
          </div>
        );
      })}

      {layer.motion.emphasis?.preset === "underline" ? (
        <div
          style={{
            marginTop: Math.round(fit.fontSize * 0.22),
            height: Math.max(4, Math.round(tokens.minSide * 0.006)),
            width: `${Math.round(Math.max(0, Math.min(1, visual.underline)) * 100)}%`,
            background: `linear-gradient(90deg, ${tokens.colors.accent}, ${tokens.colors.accentSoft})`,
            borderRadius: 999,
          }}
        />
      ) : null}
    </div>
  );
};

const SHAPE_RADIUS: Record<NonNullable<ShapeLayer["radius"]>, string | number> = {
  none: 0,
  sm: 8,
  md: 20,
  full: 999,
};

const ShapeLayerView: React.FC<LayerViewProps & { layer: ShapeLayer }> = ({
  layer,
  tokens,
  size,
  frame,
  durationInFrames,
}) => {
  const rect = regionPx(layer.region ?? [0, 0, 1, 1], size);
  const visual = motionVisual({
    frame,
    durationInFrames,
    motion: layer.motion,
    minSide: tokens.minSide,
    seed: layer.id,
  });
  const alpha = layer.alpha ?? 1;
  const fillColor =
    layer.fill === "none" || layer.fill === undefined
      ? "transparent"
      : withAlpha(
          layer.fill === "accent"
            ? tokens.colors.accent
            : layer.fill === "fg"
              ? tokens.colors.fg
              : tokens.colors.surfaceStrong,
          alpha,
        );
  const strokeColor = withAlpha(
    layer.stroke === "accent" ? tokens.colors.accent : tokens.colors.line,
    0.9,
  );
  const strokeWidth = Math.max(1.5, Math.round(tokens.minSide * 0.0022));

  const common: CSSProperties = {
    position: "absolute",
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    opacity: layer.opacity,
    transform: `translate(${visual.x}px, ${visual.y}px) scale(${visual.scale * visual.emphasisScale}) rotate(${visual.rotate}deg)`,
  };

  if (layer.shape === "ring" || layer.shape === "circle") {
    return (
      <div
        style={{
          ...common,
          borderRadius: "50%",
          background: layer.shape === "circle" ? fillColor : "transparent",
          border:
            layer.shape === "ring" || (layer.stroke && layer.stroke !== "none")
              ? `${strokeWidth}px solid ${strokeColor}`
              : "none",
          boxSizing: "border-box",
        }}
      />
    );
  }

  if (layer.shape === "line") {
    return (
      <div style={common}>
        <div
          style={{
            height: "100%",
            width: `${Math.max(0, Math.min(1, visual.reveal)) * 100}%`,
            background: layer.fill === "accent" ? tokens.colors.accent : tokens.colors.fg,
            borderRadius: SHAPE_RADIUS[layer.radius ?? "full"],
            opacity: alpha,
          }}
        />
      </div>
    );
  }

  if (layer.shape === "triangle") {
    return (
      <div
        style={{
          ...common,
          width: 0,
          height: 0,
          borderLeft: `${rect.width / 2}px solid transparent`,
          borderRight: `${rect.width / 2}px solid transparent`,
          borderBottom: `${rect.height}px solid ${fillColor}`,
        }}
      />
    );
  }

  return (
    <div
      style={{
        ...common,
        background: fillColor,
        border:
          layer.stroke && layer.stroke !== "none"
            ? `${strokeWidth}px solid ${strokeColor}`
            : "none",
        borderRadius:
          layer.shape === "blob"
            ? "42% 58% 55% 45% / 45% 40% 60% 55%"
            : SHAPE_RADIUS[layer.radius ?? "md"],
        boxSizing: "border-box",
      }}
    />
  );
};

const IconLayerView: React.FC<LayerViewProps & { layer: IconLayer }> = ({
  layer,
  tokens,
  size,
  frame,
  durationInFrames,
}) => {
  const rect = regionPx(layer.region ?? [0, 0, 1, 1], size);
  const visual = motionVisual({
    frame,
    durationInFrames,
    motion: layer.motion,
    minSide: tokens.minSide,
    seed: layer.id,
  });
  const side = Math.min(rect.width, rect.height);
  const solid = layer.style === "solid";

  return (
    <div
      style={{
        position: "absolute",
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        opacity: layer.opacity,
        transform: `translate(${visual.x}px, ${visual.y}px) scale(${visual.scale * visual.emphasisScale}) rotate(${visual.rotate}deg)`,
      }}
    >
      <svg
        width={side}
        height={side}
        viewBox="0 0 24 24"
        fill={solid ? tokens.colors.accent : "none"}
        stroke={tokens.colors.accent}
        strokeWidth={layer.strokeWidth ?? 1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d={iconPath(layer.name)}
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1 - Math.max(0, Math.min(1, visual.reveal))}
        />
      </svg>
    </div>
  );
};

const ChartLayerView: React.FC<LayerViewProps & { layer: ChartLayer }> = ({
  layer,
  tokens,
  size,
  frame,
  durationInFrames,
}) => {
  const rect = regionPx(layer.region ?? [0, 0, 1, 1], size);
  const visual = motionVisual({
    frame,
    durationInFrames,
    motion: layer.motion,
    minSide: tokens.minSide,
    seed: layer.id,
  });
  const chart = layer.chart;
  const max = Math.max(...chart.series.map((item) => item.value), 1);
  const first = chart.series[0]!;

  const wrapper: CSSProperties = {
    position: "absolute",
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    opacity: visual.opacity * (layer.opacity ?? 1),
    transform: `translate(${visual.x}px, ${visual.y}px) scale(${visual.scale * visual.emphasisScale})`,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
  };

  if (chart.type === "counter") {
    const current = first.value * Math.max(0, Math.min(1, visual.reveal));
    const text = `${Number.isInteger(first.value) ? Math.round(current) : current.toFixed(1)}${chart.unit ?? ""}`;
    return (
      <div style={wrapper}>
        <div
          style={{
            fontFamily: tokens.fontFamily,
            fontWeight: 900,
            fontSize: Math.round(tokens.minSide * 0.185),
            lineHeight: 1,
            letterSpacing: "-0.03em",
            color: tokens.colors.accent,
            fontVariantNumeric: "tabular-nums",
            textShadow: `0 ${Math.round(tokens.minSide * 0.012)}px ${Math.round(
              tokens.minSide * 0.05,
            )}px rgba(0,0,0,0.45)`,
          }}
        >
          {text}
        </div>
        <div
          style={{
            marginTop: Math.round(tokens.minSide * 0.014),
            fontFamily: tokens.fontFamily,
            fontSize: Math.round(tokens.minSide * 0.032),
            fontWeight: 700,
            color: tokens.colors.muted,
          }}
        >
          {first.label}
        </div>
      </div>
    );
  }

  if (chart.type === "pie") {
    const total = chart.series.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1;
    const sweep = Math.max(0, Math.min(1, visual.reveal)) * 360;
    let cursor = 0;
    const stops = chart.series.map((item) => {
      const start = (cursor / total) * sweep;
      cursor += Math.max(0, item.value);
      const end = (cursor / total) * sweep;
      const color =
        item === first
          ? tokens.colors.accent
          : withAlpha(tokens.colors.fg, 0.72 - chart.series.indexOf(item) * 0.12);
      return `${color} ${start.toFixed(2)}deg ${end.toFixed(2)}deg`;
    });
    const side = Math.min(rect.width, rect.height) * 0.78;
    return (
      <div style={{ ...wrapper, alignItems: "center", gap: Math.round(tokens.minSide * 0.02) }}>
        <div
          style={{
            width: side,
            height: side,
            borderRadius: "50%",
            background: `conic-gradient(${stops.join(", ")}, ${tokens.colors.surfaceStrong} ${sweep.toFixed(2)}deg 360deg)`,
            boxShadow: `inset 0 0 0 ${Math.max(1, Math.round(tokens.minSide * 0.003))}px ${tokens.colors.line}`,
          }}
        />
        <ChartLabels chart={chart} tokens={tokens} />
      </div>
    );
  }

  if (chart.type === "line") {
    const points = chart.series
      .map((item, index) => {
        const x = (index / Math.max(1, chart.series.length - 1)) * 100;
        const y = 100 - (item.value / max) * 100;
        return `${x},${y}`;
      })
      .join(" ");
    return (
      <div style={wrapper}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ width: "100%", height: "72%" }}>
          <polyline
            points={points}
            fill="none"
            stroke={tokens.colors.accent}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - Math.max(0, Math.min(1, visual.reveal))}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <ChartLabels chart={chart} tokens={tokens} />
      </div>
    );
  }

  return (
    <div style={{ ...wrapper, gap: Math.round(tokens.minSide * 0.012) }}>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "flex-end",
          gap: Math.round(tokens.minSide * 0.02),
        }}
      >
        {chart.series.map((item, index) => {
          const p = Math.max(
            0,
            Math.min(1, (visual.reveal - index * 0.08) / Math.max(0.2, 1 - index * 0.08)),
          );
          return (
            <div
              key={item.label}
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                justifyContent: "flex-end",
                alignItems: "center",
                gap: Math.round(tokens.minSide * 0.008),
                height: "100%",
              }}
            >
              <div
                style={{
                  width: "100%",
                  height: `${(item.value / max) * 100 * p}%`,
                  minHeight: p > 0 ? 2 : 0,
                  borderRadius: `${Math.round(tokens.minSide * 0.008)}px ${Math.round(
                    tokens.minSide * 0.008,
                  )}px 0 0`,
                  background: `linear-gradient(180deg, ${tokens.colors.accent}, ${withAlpha(
                    tokens.colors.accent,
                    0.35,
                  )})`,
                }}
              />
            </div>
          );
        })}
      </div>
      <ChartLabels chart={chart} tokens={tokens} />
    </div>
  );
};

const ChartLabels: React.FC<{
  chart: ChartLayer["chart"];
  tokens: ThemeTokens;
}> = ({ chart, tokens }) => (
  <div
    style={{
      display: "flex",
      gap: Math.round(tokens.minSide * 0.02),
      fontFamily: tokens.fontFamily,
      fontSize: Math.round(tokens.minSide * 0.022),
      color: tokens.colors.muted,
    }}
  >
    {chart.series.map((item) => (
      <span key={item.label} style={{ flex: 1, textAlign: "center" }}>
        {item.label}
      </span>
    ))}
  </div>
);

const ImageLayerView: React.FC<LayerViewProps & { layer: ImageLayer }> = ({
  layer,
  tokens,
  size,
  frame,
  durationInFrames,
}) => {
  const rect = regionPx(layer.region ?? [0, 0, 1, 1], size);
  const visual = motionVisual({
    frame,
    durationInFrames,
    motion: layer.motion,
    minSide: tokens.minSide,
    seed: layer.id,
  });
  const focus = layer.focalPoint ?? { x: 0.5, y: 0.5 };

  return (
    <div
      style={{
        position: "absolute",
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        overflow: "hidden",
        opacity: visual.opacity * (layer.opacity ?? 1),
        transform: `translate(${visual.x}px, ${visual.y}px) scale(${visual.scale * visual.emphasisScale})`,
        clipPath:
          visual.clipRight < 99.5
            ? `inset(0 ${Math.max(0, visual.clipRight).toFixed(1)}% 0 0)`
            : undefined,
      }}
    >
      <Img
        src={staticFile(layer.src)}
        style={{
          width: "100%",
          height: "100%",
          objectFit: layer.fit ?? "cover",
          objectPosition: `${focus.x * 100}% ${focus.y * 100}%`,
        }}
      />
    </div>
  );
};
