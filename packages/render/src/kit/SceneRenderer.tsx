import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Caption } from "../components/Caption";
import { withAlpha, type ThemeTokens } from "../theme";
import type { ShotProps, SizeProps } from "../types";
import { regionPx, resolveLayout } from "./layout";
import { LayerView } from "./layers";
import { hash01, orbit } from "./motion";
import { layerZ, type Scene, type SceneTransition } from "./types";

/**
 * Scene → 画面。
 *
 * 这里没有 recipe 分支，也没有语义判断：
 * 版式只决定槽位，图层只决定内容，运动预设只决定帧 → 样式的纯函数。
 */
export const SceneRenderer: React.FC<{
  shot: ShotProps;
  scene: Scene;
  tokens: ThemeTokens;
  size: SizeProps;
  /** 章总帧数；用于把进度条从「单镜」改成「章」进度。 */
  chapterDurationInFrames?: number;
}> = ({ shot, scene, tokens, size, chapterDurationInFrames }) => {
  const frame = useCurrentFrame();
  const freeform = scene.archetype === "freeform" || scene.layers.every((layer) => layer.region);
  const layout = freeform ? null : resolveLayout(scene.archetype, size);
  const entry = transitionEntry(scene.transitionIn, frame, shot.durationInFrames);
  const camera = cameraTransform(scene, frame, shot.durationInFrames, size);
  const backdrop = scene.backdrop?.variant ?? layout?.backdrop ?? "rings";
  const intensity = scene.backdrop?.intensity ?? 0.7;

  const layers = [...scene.layers].sort((a, b) => layerZ(a) - layerZ(b));
  const hasStageStars = scene.layers.some((layer) => layer.slot === "stage-stars");
  const hasStageMoon = scene.layers.some((layer) => layer.slot === "stage-moon");
  const chapterFrames = Math.max(1, chapterDurationInFrames ?? shot.durationInFrames);
  const chapterProgress = Math.min(1, Math.max(0, (shot.from + frame) / chapterFrames));

  return (
    <AbsoluteFill
      style={{
        backgroundColor: tokens.colors.bg,
        fontFamily: tokens.fontFamily,
      }}
    >
      <Backdrop
        variant={backdrop}
        tokens={tokens}
        size={size}
        frame={frame}
        durationInFrames={shot.durationInFrames}
        intensity={intensity}
        seed={shot.id}
        showGroundRing={!hasStageMoon}
      />
      <AtmosphereExtras
        variant={backdrop}
        tokens={tokens}
        size={size}
        frame={frame}
        intensity={intensity}
        seed={shot.id}
        showStars={!hasStageStars}
      />

      {scene.ghost ? (
        <Ghost text={scene.ghost} tokens={tokens} size={size} frame={frame} seed={shot.id} />
      ) : null}

      <AbsoluteFill
        style={{
          transform: `translate(${(camera.x + entry.x).toFixed(2)}px, ${(camera.y + entry.y).toFixed(
            2,
          )}px) scale(${(camera.scale * entry.scale).toFixed(4)})`,
          filter: entry.blur > 0.5 ? `blur(${entry.blur.toFixed(1)}px)` : "none",
          transformOrigin: "50% 45%",
        }}
      >
        {layers.map((layer) => {
          const slot = layout?.slots[layer.slot];
          const region = layer.region ?? slot?.region;
          if (!region) {
            throw new Error(`SCENE_REGION_MISSING: ${scene.archetype} 图层 ${layer.id} 没有 region 或槽位`);
          }
          return (
            <LayerView
              key={layer.id}
              layer={{ ...layer, region }}
              tokens={tokens}
              size={size}
              frame={frame}
              durationInFrames={shot.durationInFrames}
            />
          );
        })}
      </AbsoluteFill>

      <SceneLabel
        text={scene.label}
        tokens={tokens}
        frame={frame}
        durationInFrames={shot.durationInFrames}
      />
      <ProgressRail tokens={tokens} progress={chapterProgress} />

      {entry.overlayOpacity > 0.001 ? (
        <AbsoluteFill
          style={{
            backgroundColor: tokens.colors.bg,
            opacity: entry.overlayOpacity,
          }}
        />
      ) : null}
      {entry.flashOpacity > 0.001 ? (
        <AbsoluteFill
          style={{
            backgroundColor: tokens.colors.accent,
            opacity: entry.flashOpacity,
          }}
        />
      ) : null}

      <Caption words={shot.words} tokens={tokens} durationInFrames={shot.durationInFrames} />
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ *
 * 背景母题
 * ------------------------------------------------------------------ */

const AtmosphereExtras: React.FC<{
  variant: "rings" | "grid" | "bands" | "halo";
  tokens: ThemeTokens;
  size: SizeProps;
  frame: number;
  intensity: number;
  seed: string;
  showStars: boolean;
}> = ({ variant, tokens, size, frame, intensity, seed, showStars }) => {
  const motes = Array.from({ length: variant === "grid" ? 16 : 30 }, (_, index) => {
    const a = hash01(`${seed}:mote:${index}`);
    const b = hash01(`${seed}:mote-b:${index}`);
    const speed = 0.12 + a * 0.42;
    const radius = 1 + b * 2.6;
    const x = (a * 1.12 - 0.06) * size.width;
    const height = size.height + 80;
    const y = ((b * height - frame * speed) % height + height) % height - 40;
    return { x, y, radius, opacity: 0.12 + a * 0.32, phase: a * Math.PI * 2 };
  });

  return (
    <AbsoluteFill style={{ pointerEvents: "none", overflow: "hidden" }}>
      {showStars && (variant === "rings" || variant === "halo") ? (
        <svg width={size.width} height={size.height} style={{ position: "absolute", inset: 0 }}>
          {Array.from({ length: variant === "rings" ? 54 : 24 }, (_, index) => {
            const a = hash01(`${seed}:star:${index}`);
            const b = hash01(`${seed}:star-b:${index}`);
            const twinkle = 0.45 + 0.55 * Math.sin(frame * (0.02 + a * 0.05) + b * 6.28);
            return (
              <circle
                key={index}
                cx={a * size.width}
                cy={b * size.height * 0.72}
                r={0.6 + a * 1.5}
                fill={index % 9 === 0 ? tokens.colors.accent : tokens.colors.fg}
                opacity={0.08 + twinkle * 0.28}
              />
            );
          })}
        </svg>
      ) : null}

      {variant === "halo" ? (
        <svg width={size.width} height={size.height} style={{ position: "absolute", inset: 0 }}>
          <defs>
            <linearGradient id={`cone-${seed}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={tokens.colors.accent} stopOpacity={0.17 * intensity} />
              <stop offset="62%" stopColor={tokens.colors.accent} stopOpacity={0.055 * intensity} />
              <stop offset="100%" stopColor={tokens.colors.accent} stopOpacity={0} />
            </linearGradient>
            <filter id={`cone-blur-${seed}`} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation={Math.round(size.width * 0.018)} />
            </filter>
          </defs>
          <polygon
            points={`${size.width * 0.47},0 ${size.width * 0.53},0 ${size.width * 0.72},${size.height * 0.66} ${size.width * 0.28},${size.height * 0.66}`}
            fill={`url(#cone-${seed})`}
            filter={`url(#cone-blur-${seed})`}
          />
        </svg>
      ) : null}

      {motes.map((mote, index) => (
        <div
          key={index}
          style={{
            position: "absolute",
            left: mote.x + Math.sin(frame * 0.01 + mote.phase) * 8,
            top: mote.y,
            width: mote.radius * 2,
            height: mote.radius * 2,
            borderRadius: "50%",
            background: index % 5 === 0 ? tokens.colors.accent : tokens.colors.fg,
            opacity: mote.opacity,
            boxShadow:
              index % 5 === 0
                ? `0 0 ${Math.round(mote.radius * 5)}px ${withAlpha(tokens.colors.accent, 0.6)}`
                : "none",
          }}
        />
      ))}

      {variant === "bands" ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: `${((frame * 0.55) % 130) - 15}%`,
            height: Math.max(1, Math.round(tokens.minSide * 0.002)),
            background: `linear-gradient(90deg, transparent, ${withAlpha(tokens.colors.accent, 0.38)}, transparent)`,
          }}
        />
      ) : null}

      {variant === "rings" ? <Vignette strength={0.55} /> : null}
    </AbsoluteFill>
  );
};

const Backdrop: React.FC<{
  variant: "rings" | "grid" | "bands" | "halo";
  tokens: ThemeTokens;
  size: SizeProps;
  frame: number;
  durationInFrames: number;
  intensity: number;
  seed: string;
  /** 月亮镜头不要地面光圈；聚光灯镜头才需要。 */
  showGroundRing?: boolean;
}> = ({ variant, tokens, size, frame, durationInFrames, intensity, seed, showGroundRing = true }) => {
  const progress = frame / Math.max(1, durationInFrames);
  const angle = orbit(frame, 480, seed);
  const drift = Math.sin(progress * Math.PI * 2 + hash01(seed) * 6.28) * tokens.minSide * 0.012;

  const common: React.CSSProperties = {
    backgroundColor: tokens.colors.bg,
    overflow: "hidden",
  };

  if (variant === "rings") {
    return (
      <AbsoluteFill style={common}>
        <AbsoluteFill
          style={{
            backgroundImage: `radial-gradient(70% 50% at 76% 18%, ${withAlpha(
              tokens.colors.accent,
              0.22 * intensity,
            )} 0%, rgba(0,0,0,0) 64%), radial-gradient(60% 40% at 12% 86%, ${withAlpha(
              tokens.colors.accent,
              0.08,
            )} 0%, rgba(0,0,0,0) 70%)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: -size.width * 0.18,
            top: size.height * 0.04 + drift,
            width: size.width * 0.82,
            height: size.width * 0.82,
            borderRadius: "50%",
            border: `1.5px solid ${withAlpha(tokens.colors.fg, 0.14)}`,
            transform: `rotate(${angle * 0.15}deg)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: -size.width * 0.05,
            top: size.height * 0.13 - drift,
            width: size.width * 0.5,
            height: size.width * 0.5,
            borderRadius: "50%",
            border: `1.5px solid ${withAlpha(tokens.colors.accent, 0.55)}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: size.width * 0.12,
            top: size.height * 0.13 - drift,
            width: Math.round(tokens.minSide * 0.016),
            height: Math.round(tokens.minSide * 0.016),
            borderRadius: "50%",
            background: tokens.colors.accent,
            boxShadow: `0 0 ${Math.round(tokens.minSide * 0.03)}px ${tokens.colors.accent}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: "46%",
            backgroundImage: `repeating-linear-gradient(0deg, ${withAlpha(
              tokens.colors.fg,
              0.05,
            )} 0 1px, transparent 1px ${Math.round(tokens.minSide * 0.09)}px)`,
            maskImage: "linear-gradient(180deg, transparent 0%, black 100%)",
          }}
        />
        <Grain opacity={0.25} />
      </AbsoluteFill>
    );
  }

  if (variant === "halo") {
    return (
      <AbsoluteFill style={common}>
        <AbsoluteFill
          style={{
            backgroundImage: `radial-gradient(42% 34% at 32% 34%, ${withAlpha(
              tokens.colors.accent,
              0.32 * intensity,
            )} 0%, ${withAlpha(tokens.colors.accent, 0.06)} 45%, rgba(0,0,0,0) 72%)`,
            transform: `scale(${1 + Math.sin(progress * Math.PI) * 0.04})`,
          }}
        />
        {/* 参考片的聚光灯落点是一圈地面椭圆，不是包住人物的巨型圆环。 */}
        {showGroundRing ? (
          <div
            style={{
              position: "absolute",
              left: size.width * 0.2,
              top: size.height * 0.56,
              width: size.width * 0.6,
              height: Math.max(18, size.height * 0.065),
              borderRadius: "50%",
              border: `1px solid ${withAlpha(tokens.colors.accent, 0.22)}`,
              transform: `translateY(${drift * 0.4}px)`,
              boxShadow: `0 0 ${Math.round(tokens.minSide * 0.06)}px ${withAlpha(
                tokens.colors.accent,
                0.08,
              )}`,
            }}
          />
        ) : null}
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundImage: `repeating-linear-gradient(90deg, ${withAlpha(
              tokens.colors.fg,
              0.035,
            )} 0 1px, transparent 1px ${Math.round(tokens.minSide * 0.12)}px)`,
            maskImage: "linear-gradient(90deg, transparent, black 30%, black 70%, transparent)",
          }}
        />
        <Vignette strength={0.7} />
        <Grain opacity={0.3} />
      </AbsoluteFill>
    );
  }

  if (variant === "bands") {
    return (
      <AbsoluteFill style={common}>
        <AbsoluteFill
          style={{
            backgroundImage: `repeating-linear-gradient(115deg, ${withAlpha(
              tokens.colors.fg,
              0.05,
            )} 0 ${Math.round(tokens.minSide * 0.005)}px, transparent ${Math.round(
              tokens.minSide * 0.005,
            )}px ${Math.round(tokens.minSide * 0.1)}px)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: -size.width * 0.25,
            top: size.height * 0.12,
            width: size.width * 0.9,
            height: size.height * 0.18,
            background: `linear-gradient(90deg, ${withAlpha(
              tokens.colors.accent,
              0.02,
            )}, ${withAlpha(tokens.colors.accent, 0.22 * intensity)})`,
            transform: `rotate(-14deg) translateX(${drift}px)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: -size.width * 0.2,
            top: size.height * 0.58,
            width: size.width * 0.75,
            height: size.height * 0.06,
            background: withAlpha(tokens.colors.fg, 0.06),
            transform: `rotate(-14deg) translateX(${-drift}px)`,
          }}
        />
        <Vignette strength={0.6} />
        <Grain opacity={0.22} />
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill style={common}>
      <AbsoluteFill
        style={{
          backgroundImage: `linear-gradient(${withAlpha(
            tokens.colors.fg,
            0.05,
          )} 1px, transparent 1px), linear-gradient(90deg, ${withAlpha(
            tokens.colors.fg,
            0.05,
          )} 1px, transparent 1px)`,
          backgroundSize: `${Math.round(tokens.minSide * 0.12)}px ${Math.round(
            tokens.minSide * 0.12,
          )}px`,
          maskImage: "radial-gradient(70% 60% at 50% 45%, black 20%, transparent 100%)",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: size.width * 0.55,
          top: size.height * 0.1 + drift,
          width: size.width * 0.5,
          height: size.width * 0.5,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${withAlpha(
            tokens.colors.accent,
            0.2 * intensity,
          )} 0%, rgba(0,0,0,0) 68%)`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: `${(progress * 120).toFixed(1)}%`,
          height: Math.max(1, Math.round(tokens.minSide * 0.002)),
          background: `linear-gradient(90deg, transparent, ${withAlpha(
            tokens.colors.accent,
            0.35,
          )}, transparent)`,
        }}
      />
      <Vignette strength={0.65} />
      <Grain opacity={0.22} />
    </AbsoluteFill>
  );
};

const Grain: React.FC<{ opacity: number }> = ({ opacity }) => (
  <AbsoluteFill
    style={{
      opacity,
      backgroundImage:
        "repeating-linear-gradient(0deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 3px), radial-gradient(rgba(255,255,255,0.06) 0.5px, transparent 0.6px)",
      backgroundSize: "auto, 3px 3px",
      pointerEvents: "none",
    }}
  />
);

const Vignette: React.FC<{ strength: number }> = ({ strength }) => (
  <AbsoluteFill
    style={{
      backgroundImage: `radial-gradient(120% 90% at 50% 45%, rgba(0,0,0,0) 42%, rgba(0,0,0,${strength}) 100%)`,
    }}
  />
);

/* ------------------------------------------------------------------ *
 * 装饰：幽灵字 / 角标 / 进度条
 * ------------------------------------------------------------------ */

const Ghost: React.FC<{
  text: string;
  tokens: ThemeTokens;
  size: SizeProps;
  frame: number;
  seed: string;
}> = ({ text, tokens, size, frame, seed }) => {
  const phase = hash01(seed) * Math.PI * 2;
  const x = Math.sin(frame / 180 + phase) * tokens.minSide * 0.02;
  return (
    <div
      style={{
        position: "absolute",
        right: -size.width * 0.08 + x,
        top: size.height * 0.04,
        fontFamily: tokens.fontFamily,
        fontSize: Math.round(tokens.minSide * 0.72),
        fontWeight: 900,
        lineHeight: 0.9,
        letterSpacing: "-0.06em",
        color: withAlpha(tokens.colors.fg, 0.055),
        transform: "rotate(-8deg)",
        userSelect: "none",
        whiteSpace: "nowrap",
      }}
    >
      {text}
    </div>
  );
};

const SceneLabel: React.FC<{
  text: string | undefined;
  tokens: ThemeTokens;
  frame: number;
  durationInFrames: number;
}> = ({ text, tokens, frame, durationInFrames }) => {
  if (!text) return null;
  const opacity = Math.min(1, Math.max(0, frame / Math.max(1, durationInFrames * 0.08)));
  return (
    <div
      style={{
        position: "absolute",
        left: tokens.safe.x,
        top: Math.round(tokens.safe.top * 0.68),
        display: "flex",
        alignItems: "center",
        gap: Math.round(tokens.minSide * 0.012),
        opacity,
        padding: 0,
        borderRadius: 0,
        border: "none",
        background: "transparent",
      }}
    >
      <span
        style={{
          width: Math.round(tokens.minSide * 0.01),
          height: Math.round(tokens.minSide * 0.01),
          borderRadius: "50%",
          background: tokens.colors.accent,
        }}
      />
      <span
        style={{
          fontFamily: tokens.fontFamily,
          fontSize: Math.round(tokens.minSide * 0.024),
          fontWeight: 700,
          letterSpacing: "0.08em",
          color: withAlpha(tokens.colors.fg, 0.82),
        }}
      >
        {text}
      </span>
    </div>
  );
};

const ProgressRail: React.FC<{ tokens: ThemeTokens; progress: number }> = ({
  tokens,
  progress,
}) => (
  <div
    style={{
      position: "absolute",
      left: 0,
      bottom: 0,
      height: Math.max(3, Math.round(tokens.minSide * 0.004)),
      width: `${(Math.min(1, Math.max(0, progress)) * 100).toFixed(1)}%`,
      background: `linear-gradient(90deg, ${tokens.colors.accent}, ${withAlpha(
        tokens.colors.accent,
        0.4,
      )})`,
      borderTopRightRadius: 999,
      borderBottomRightRadius: 999,
    }}
  />
);

/* ------------------------------------------------------------------ *
 * 镜头运动 / 入镜转场
 * ------------------------------------------------------------------ */

function cameraTransform(
  scene: Scene,
  frame: number,
  durationInFrames: number,
  size: SizeProps,
): { x: number; y: number; scale: number } {
  const camera = scene.camera;
  if (!camera || camera.preset === "none") return { x: 0, y: 0, scale: 1 };
  const amp = camera.intensity === "strong" ? 1.8 : camera.intensity === "normal" ? 1.15 : 0.6;
  const p = frame / Math.max(1, durationInFrames);
  switch (camera.preset) {
    case "push-in":
      return { x: 0, y: -size.height * 0.01 * p * amp, scale: 1 + 0.05 * p * amp };
    case "pull-out":
      return { x: 0, y: 0, scale: 1.06 - 0.05 * p * amp };
    case "pan-left":
      return { x: -size.width * 0.03 * p * amp, y: 0, scale: 1.03 };
    case "pan-right":
      return { x: size.width * 0.03 * p * amp, y: 0, scale: 1.03 };
    default:
      return { x: 0, y: 0, scale: 1 };
  }
}

function transitionEntry(
  transition: SceneTransition | undefined,
  frame: number,
  durationInFrames: number,
): {
  overlayOpacity: number;
  flashOpacity: number;
  x: number;
  y: number;
  scale: number;
  blur: number;
} {
  const none = { overlayOpacity: 0, flashOpacity: 0, x: 0, y: 0, scale: 1, blur: 0 };
  if (!transition || transition.preset === "cut") return none;

  const length = Math.max(6, Math.round(durationInFrames * 0.08));
  const p = Math.min(1, Math.max(0, frame / length));
  const ease = 1 - Math.pow(1 - p, 2);

  switch (transition.preset) {
    case "fade":
      return { ...none, overlayOpacity: 1 - ease };
    case "flash":
      return { ...none, flashOpacity: Math.max(0, 1 - p * 2.4) };
    case "whip-pan":
      return {
        ...none,
        x: (1 - ease) * (transition.direction === "right" ? 1 : -1) * 220,
        blur: (1 - ease) * 14,
      };
    case "zoom-through":
      return { ...none, scale: 1 + (1 - ease) * 0.22, blur: (1 - ease) * 8 };
    case "mask-wipe":
      return {
        ...none,
        x: (1 - ease) * (transition.direction === "up" ? 0 : -160),
        y: (1 - ease) * (transition.direction === "up" ? 160 : 0),
      };
    default:
      return none;
  }
}
