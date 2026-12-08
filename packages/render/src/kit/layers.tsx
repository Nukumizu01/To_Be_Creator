import type { CSSProperties } from "react";
import { Img, staticFile } from "remotion";
import { fitText } from "../text/fit";
import { mixHex, withAlpha, type ThemeTokens } from "../theme";
import type { SizeProps } from "../types";
import { iconPath } from "./icons";
import { regionPx } from "./layout";
import { enterFrames, hash01, motionVisual, orbit, progressAt, visibleChars } from "./motion";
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
  // stage-* 是「舞台层」约定：slot 决定母题，kind/shape 只作为 schema 占位。
  // 这样不用先扩 Spec 枚举，就能把月亮/轨道/发光人物/光柱/星尘做成可复用原语。
  if (layer.slot.startsWith("stage-")) return <StageLayerView {...props} />;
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

const StageLayerView: React.FC<LayerViewProps> = ({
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
  const style: CSSProperties = {
    position: "absolute",
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    ...motionStyle(visual, layer.opacity ?? 1),
  };
  const stage = layer.slot.replace(/^stage-/, "");
  const accent = tokens.colors.accent;
  const ink = tokens.colors.fg;

  if (stage === "stars") {
    return (
      <div style={{ ...style, overflow: "hidden" }}>
        <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          {Array.from({ length: 13 }, (_, row) =>
            Array.from({ length: 7 }, (_, col) => {
              const a = hash01(`${layer.id}:star:${row}:${col}:x`);
              const b = hash01(`${layer.id}:star:${row}:${col}:y`);
              const c = hash01(`${layer.id}:star:${row}:${col}:r`);
              const twinkle = 0.35 + 0.65 * Math.sin(frame * (0.02 + a * 0.05) + b * 6.28);
              const index = row * 7 + col;
              return (
                <circle
                  key={index}
                  cx={((col + 0.15 + a * 0.7) / 7) * 100}
                  cy={((row + 0.15 + b * 0.7) / 13) * 100}
                  r={0.05 + c * 0.16}
                  fill={index % 11 === 0 ? accent : ink}
                  opacity={0.06 + twinkle * 0.34}
                />
              );
            }),
          )}
        </svg>
      </div>
    );
  }

  if (stage === "moon") {
    const float = Math.sin(frame * 0.012 + hash01(layer.id) * 6.28) * rect.height * 0.02;
    return (
      <div style={style}>
        <div
          style={{
            position: "absolute",
            inset: "-58%",
            borderRadius: "50%",
            background: `radial-gradient(circle, ${withAlpha(accent, 0.55)} 0%, ${withAlpha(
              accent,
              0.14,
            )} 38%, transparent 70%)`,
            filter: "blur(30px)",
            opacity: 0.95,
          }}
        />
        <div
          style={{
            position: "absolute",
            inset: 0,
            transform: `translateY(${float}px)`,
            borderRadius: "50%",
            background: `radial-gradient(circle at 38% 32%, ${ink} 0%, ${accent} 42%, ${withAlpha(
              accent,
              0.52,
            )} 100%)`,
            boxShadow: `inset -28px -38px 90px rgba(0,0,0,0.35), 0 0 110px ${withAlpha(
              accent,
              0.55,
            )}`,
          }}
        >
          {(
            [
              [0.31, 0.43, 0.16, 0.12],
              [0.59, 0.31, 0.1, 0.08],
              [0.68, 0.6, 0.17, 0.09],
              [0.43, 0.69, 0.09, 0.07],
              [0.5, 0.49, 0.06, 0.05],
            ] as Array<[number, number, number, number]>
          ).map(([x, y, w, h], index) => (
            <div
              key={index}
              style={{
                position: "absolute",
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                width: `${w * 100}%`,
                height: `${h * 100}%`,
                borderRadius: "50%",
                background: `radial-gradient(circle at 38% 34%, ${withAlpha(
                  accent,
                  0.22,
                )} 0%, transparent 76%)`,
                filter: "blur(3px)",
              }}
            />
          ))}
        </div>
      </div>
    );
  }

  if (stage === "orbit") {
    const angle = orbit(frame, 480, layer.id);
    return (
      <div style={style}>
        <svg
          width="100%"
          height="100%"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          style={{ overflow: "visible" }}
        >
          <ellipse
            cx="50"
            cy="50"
            rx="47"
            ry="42"
            fill="none"
            stroke={accent}
            strokeWidth="0.3"
            strokeDasharray="0.8 4.2"
            opacity="0.4"
          />
          {[0, 2.4, 4.4].map((offset, index) => {
            const rad = ((angle + offset * 8) * Math.PI) / 180;
            return (
              <circle
                key={index}
                cx={50 + Math.cos(rad) * 47}
                cy={50 + Math.sin(rad) * 42}
                r={index === 0 ? 0.9 : 0.6}
                fill={index === 0 ? accent : ink}
              />
            );
          })}
        </svg>
      </div>
    );
  }

  if (stage === "figure") {
    return (
      <div style={style}>
        <svg viewBox="0 0 100 220" width="100%" height="100%" style={{ overflow: "visible" }}>
          <defs>
            <linearGradient id={`figure-${layer.id}`} x1="0" y1="1" x2="0" y2="0">
              <stop offset="0%" stopColor={accent} stopOpacity="0.35" />
              <stop offset="45%" stopColor={accent} stopOpacity="0.95" />
              <stop offset="100%" stopColor={ink} />
            </linearGradient>
            <filter id={`figure-glow-${layer.id}`} x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="4" />
            </filter>
          </defs>
          <g filter={`url(#figure-glow-${layer.id})`} opacity="0.85">
            <circle cx="50" cy="24" r="13" fill={accent} />
            <path
              d="M50 40 C42 42 34 50 32 62 L30 98 L33 122 L34 200 L46 200 L47 152 L50 132 L53 152 L54 200 L66 200 L67 122 L70 98 L68 62 C66 50 58 42 50 40 Z"
              fill={accent}
            />
          </g>
          <circle cx="50" cy="24" r="13" fill={`url(#figure-${layer.id})`} />
          <path
            d="M50 40 C42 42 34 50 32 62 L30 98 L33 122 L34 200 L46 200 L47 152 L50 132 L53 152 L54 200 L66 200 L67 122 L70 98 L68 62 C66 50 58 42 50 40 Z"
            fill={`url(#figure-${layer.id})`}
          />
        </svg>
      </div>
    );
  }

  if (stage === "pillar") {
    // 参考片的聚光灯是「宽柔光 + 窄亮芯 + 光柱里缓慢下沉的尘埃」，
    // 单层高斯只会糊成一条褐色带，所以拆成三层叠。
    const motes = Array.from({ length: 16 }, (_, index) => {
      const x = 0.32 + hash01(`${layer.id}:mote:${index}:x`) * 0.36;
      const y0 = hash01(`${layer.id}:mote:${index}:y`) * 100;
      const speed = 0.1 + hash01(`${layer.id}:mote:${index}:s`) * 0.26;
      const r = 0.9 + hash01(`${layer.id}:mote:${index}:r`) * 1.8;
      const opacity = 0.12 + hash01(`${layer.id}:mote:${index}:o`) * 0.5;
      return { x, y: (y0 + frame * speed) % 100, r, opacity };
    });
    return (
      <div
        style={{
          ...style,
          maskImage: "linear-gradient(90deg, transparent 0%, #000 38%, #000 62%, transparent 100%)",
          WebkitMaskImage:
            "linear-gradient(90deg, transparent 0%, #000 38%, #000 62%, transparent 100%)",
          clipPath: "polygon(6% 0%, 94% 0%, 63% 100%, 37% 100%)",
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: `linear-gradient(180deg, transparent 0%, ${withAlpha(
              accent,
              0.55,
            )} 50%, transparent 100%)`,
            filter: "blur(26px)",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: "35%",
            right: "35%",
            top: "1%",
            bottom: "4%",
            background: `linear-gradient(180deg, transparent 0%, ${withAlpha(
              ink,
              0.16,
            )} 26%, ${withAlpha(accent, 0.4)} 62%, transparent 100%)`,
            filter: "blur(9px)",
            opacity: 0.9,
          }}
        />
        {motes.map((mote, index) => (
          <div
            key={index}
            style={{
              position: "absolute",
              left: `${mote.x * 100}%`,
              top: `${mote.y}%`,
              width: mote.r * 2,
              height: mote.r * 2,
              borderRadius: "50%",
              background: accent,
              opacity: mote.opacity,
              filter: "blur(0.6px)",
            }}
          />
        ))}
      </div>
    );
  }

  if (stage === "dusk") {
    return (
      <div
        style={{
          ...style,
          background: `linear-gradient(180deg, ${tokens.colors.bg} 0%, ${withAlpha(
            accent,
            0.2,
          )} 58%, ${tokens.colors.bg} 100%)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            left: "20%",
            right: "20%",
            bottom: "-20%",
            height: "55%",
            borderRadius: "50%",
            background: `radial-gradient(circle, ${withAlpha(accent, 0.22)} 0%, transparent 70%)`,
            filter: "blur(24px)",
          }}
        />
      </div>
    );
  }

  if (stage === "paper") {
    const seed = Math.floor(hash01(layer.id) * 1000);
    return (
      <div style={{ ...style, background: tokens.colors.bg }}>
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: `radial-gradient(70% 50% at 24% 18%, ${withAlpha(
              ink,
              0.12,
            )} 0%, transparent 64%)`,
          }}
        />
        <svg width="100%" height="100%" style={{ position: "absolute", inset: 0 }}>
          <filter id={`paper-${layer.id}`}>
            <feTurbulence type="fractalNoise" baseFrequency="0.012 0.02" numOctaves={4} seed={seed} />
            <feColorMatrix type="saturate" values="0.15" />
          </filter>
          <rect width="100%" height="100%" filter={`url(#paper-${layer.id})`} opacity="0.22" />
        </svg>
      </div>
    );
  }

  if (stage === "seal") {
    return (
      <div
        style={{
          ...style,
          borderRadius: "6%",
          border: `4px solid ${withAlpha(accent, 0.78)}`,
          background: withAlpha(accent, 0.08),
          transform: `${style.transform ?? ""} rotate(-6deg)`,
          boxShadow: `inset 0 0 0 6px ${withAlpha(accent, 0.09)}`,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: "18%",
            border: `1px solid ${withAlpha(accent, 0.55)}`,
            borderRadius: "12%",
          }}
        />
      </div>
    );
  }

  if (stage === "mountains") {
    return (
      <div style={style}>
        <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          {[0.82, 0.68, 0.52].map((base, index) => (
            <path
              key={index}
              d={`M0 ${base * 100} C 18 ${base * 100 - 12 - index * 4} 30 ${base * 100 + 6} 44 ${
                base * 100 - 8 - index * 3
              } S 74 ${base * 100 - 10} 100 ${base * 100 + 2} L100 100 L0 100 Z`}
              fill={withAlpha(index === 2 ? accent : ink, 0.12 + index * 0.08)}
            />
          ))}
        </svg>
      </div>
    );
  }

  if (stage === "fire") {
    const flicker = 0.82 + 0.18 * Math.sin(frame * 0.18 + hash01(layer.id) * 6.28);
    return (
      <div style={style}>
        <div
          style={{
            position: "absolute",
            inset: "-40%",
            borderRadius: "50%",
            background: `radial-gradient(circle, ${withAlpha(accent, 0.5 * flicker)} 0%, ${withAlpha(
              accent,
              0.08,
            )} 42%, transparent 72%)`,
            filter: "blur(18px)",
          }}
        />
        <svg
          width="100%"
          height="100%"
          viewBox="0 0 100 100"
          style={{ position: "absolute", inset: 0, filter: "drop-shadow(0 0 12px rgba(255,120,40,0.8))" }}
        >
          <path
            d="M50 92 C30 82 26 64 38 48 C42 42 46 34 46 26 C56 34 60 44 58 54 C66 46 68 38 66 30 C80 48 78 76 50 92 Z"
            fill={withAlpha(accent, 0.75 * flicker)}
          />
        </svg>
      </div>
    );
  }

  if (stage === "note") {
    // 参考片里是一张略微倾斜的白色便签卡。用主题前景色（米白）做纸面，
    // 深色字由 free-note 文字层负责，避免在深色舞台上贴一块黑方块。
    return (
      <div
        style={{
          ...style,
          transform: `${style.transform ?? ""} rotate(-1.6deg)`,
          borderRadius: Math.round(tokens.minSide * 0.008),
          background: tokens.colors.fg,
          boxShadow: `0 ${Math.round(tokens.minSide * 0.014)}px ${Math.round(
            tokens.minSide * 0.055,
          )}px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.65)`,
        }}
      />
    );
  }

  if (stage === "hud") {
    const progress = Math.min(1, Math.max(0, frame / Math.max(1, durationInFrames)));
    return (
      <div style={style}>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: "50%",
            height: 1,
            background: withAlpha(ink, 0.18),
          }}
        />
        {Array.from({ length: 7 }, (_, index) => (
          <div
            key={index}
            style={{
              position: "absolute",
              left: `${(index / 6) * 100}%`,
              top: "42%",
              width: 1,
              height: 10,
              background: withAlpha(ink, 0.28),
            }}
          />
        ))}
        <div
          style={{
            position: "absolute",
            left: `${progress * 100}%`,
            top: "46%",
            width: 10,
            height: 10,
            marginLeft: -5,
            borderRadius: "50%",
            background: ink,
            boxShadow: `0 0 16px ${accent}, 0 0 28px ${accent}`,
          }}
        />
      </div>
    );
  }

  // halo：大面积柔光，不做硬边
  return (
    <div
      style={{
        ...style,
        borderRadius: "50%",
        background: `radial-gradient(circle, ${withAlpha(accent, 0.42)} 0%, ${withAlpha(
          accent,
          0.08,
        )} 48%, transparent 72%)`,
        filter: "blur(18px)",
      }}
    />
  );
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
  const step = Math.max(1, Math.round(enter * 0.45));
  // 显式 \n 只用于分行；逐字/逐行动效的字符序列不能把换行符算进去。
  const flatText = fit.lines.join("");
  const chars = Array.from(flatText);
  const visible =
    motion.preset === "type-on" ? visibleChars(flatText, visual.reveal) : chars.length;
  let charCursor = 0;

  // free-note 是便签卡上的字：卡片用米白纸面，文字必须用深色才可读。
  const color =
    layer.slot === "free-note" ? tokens.colors.bg : colorOf(tokens, layer.color);
  const align = layer.align ?? "left";
  // 参考片的强调色是「金箔」质感：每个字自己有一条纵向渐变，
  // 而不是整行共用一条横向渐变。这里把渐变挂在每个 inline-block 字上，
  // 让高光/中间调/暗部跟着字走。
  const goldText =
    layer.color === "accent" && (layer.size === "hero" || layer.size === "title");
  const goldLight = mixHex(tokens.colors.accent, "#FFFFFF", 0.42);
  const goldDeep = mixHex(tokens.colors.accent, "#4A2400", 0.34);
  const goldFill: CSSProperties = {
    backgroundImage: `linear-gradient(176deg, ${goldLight} 0%, ${tokens.colors.accent} 46%, ${goldDeep} 100%)`,
    backgroundClip: "text",
    WebkitBackgroundClip: "text",
    color: "transparent",
    WebkitTextFillColor: "transparent",
  };
  const accentGlow =
    layer.color === "accent"
      ? `0 0 ${Math.round(tokens.minSide * 0.03)}px ${withAlpha(tokens.colors.accent, 0.32)}`
      : "none";

  const baseMotion = motionStyle(visual, layer.opacity);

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
        ...baseMotion,
        ...(layer.slot === "free-note"
          ? { transform: `${baseMotion.transform} rotate(-1.6deg)` }
          : null),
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
              color: goldText ? "transparent" : color,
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
                    : accentGlow,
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
                        ...(goldText ? goldFill : null),
                      }}
                    >
                      {char}
                    </span>
                  );
                })
              : goldText
                ? shown
                    .slice(0, remaining)
                    .map((char, charIndex) => (
                      <span
                        key={charIndex}
                        style={{
                          display: "inline-block",
                          ...goldFill,
                        }}
                      >
                        {char === " " ? "\u00A0" : char}
                      </span>
                    ))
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
  const fillBase =
    layer.fill === "accent"
      ? tokens.colors.accent
      : layer.fill === "fg"
        ? tokens.colors.fg
        : tokens.colors.surfaceStrong;
  const fillColor =
    layer.fill === "none" || layer.fill === undefined
      ? "transparent"
      : withAlpha(fillBase, alpha);
  // 平涂色块是「PPT 感」的主要来源。大色块用低对比渐变 + 柔光，
  // 让形状更像「光/材质」，而不是一张贴在画面上的纸。
  const fillBackground =
    layer.fill === "none" || layer.fill === undefined
      ? "transparent"
      : `linear-gradient(135deg, ${withAlpha(fillBase, alpha)} 0%, ${withAlpha(
          fillBase,
          Math.max(0, alpha * 0.28),
        )} 100%)`;
  const accentGlow =
    layer.fill === "accent" && layer.shape !== "line"
      ? `0 0 ${Math.round(tokens.minSide * 0.05)}px ${withAlpha(tokens.colors.accent, 0.16)}`
      : "none";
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
          background: layer.shape === "circle" ? fillBackground : "transparent",
          border:
            layer.shape === "ring" || (layer.stroke && layer.stroke !== "none")
              ? `${strokeWidth}px solid ${strokeColor}`
              : "none",
          boxShadow:
            layer.shape === "ring"
              ? `0 0 ${Math.round(tokens.minSide * 0.04)}px ${withAlpha(tokens.colors.accent, 0.12)}`
              : accentGlow,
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
            boxShadow:
              layer.fill === "accent"
                ? `0 0 ${Math.round(tokens.minSide * 0.03)}px ${withAlpha(tokens.colors.accent, 0.35)}`
                : "none",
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
        background: fillBackground,
        border:
          layer.stroke && layer.stroke !== "none"
            ? `${strokeWidth}px solid ${strokeColor}`
            : "none",
        boxShadow: accentGlow,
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
