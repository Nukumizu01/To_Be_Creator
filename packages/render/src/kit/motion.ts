/**
 * Motion Kit 的运动原语。
 *
 * 全部是 `useCurrentFrame()` 的纯函数：同一帧 + 同一输入 → 同一像素。
 * 不读 Date.now / Math.random，不使用 CSS transition/animation。
 *
 * 预设的时长比例与上下限是**代码常量**，不进 Spec、不进 prompt。
 * 模型只说「用 rise，从第 3 个字开始」。
 */

import { Easing, interpolate } from "remotion";
import type { EmphasisSpec, LoopPreset, MotionPreset, MotionSpec } from "./types";

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** FNV-1a 32 位；用于给循环相位/装饰角度做确定性种子。 */
export function hash01(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0xffffffff;
}

interface PresetTiming {
  fraction: number;
  min: number;
  max: number;
}

const PRESET_TIMING: Record<MotionPreset, PresetTiming> = {
  fade: { fraction: 0.1, min: 4, max: 18 },
  rise: { fraction: 0.12, min: 6, max: 20 },
  drop: { fraction: 0.12, min: 6, max: 20 },
  "slide-left": { fraction: 0.12, min: 6, max: 22 },
  "slide-right": { fraction: 0.12, min: 6, max: 22 },
  "scale-in": { fraction: 0.1, min: 5, max: 18 },
  "mask-reveal": { fraction: 0.16, min: 8, max: 26 },
  "blur-in": { fraction: 0.14, min: 6, max: 22 },
  "type-on": { fraction: 0.3, min: 8, max: 48 },
  "count-up": { fraction: 0.35, min: 10, max: 54 },
  "draw-path": { fraction: 0.3, min: 8, max: 40 },
  pop: { fraction: 0.12, min: 5, max: 20 },
};

function speedFactor(speed: MotionSpec["speed"]): number {
  if (speed === "fast") return 0.65;
  if (speed === "slow") return 1.5;
  return 1;
}

export function enterFrames(
  durationInFrames: number,
  preset: MotionPreset,
  speed: MotionSpec["speed"] = "normal",
): number {
  const timing = PRESET_TIMING[preset];
  const raw = Math.round(durationInFrames * timing.fraction * speedFactor(speed));
  return Math.min(timing.max, Math.max(timing.min, raw));
}

function easeFor(preset: MotionPreset, value: number): number {
  const v = clamp01(value);
  if (preset === "pop" || preset === "scale-in") {
    return Easing.out(Easing.back(1.7))(v);
  }
  if (preset === "slide-left" || preset === "slide-right" || preset === "fade") {
    return Easing.inOut(Easing.quad)(v);
  }
  return Easing.out(Easing.cubic)(v);
}

export function progressAt(
  frame: number,
  atFrame: number,
  length: number,
  preset: MotionPreset = "fade",
): number {
  const span = Math.max(1, length);
  const raw = interpolate(frame, [atFrame, atFrame + span], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return easeFor(preset, raw);
}

export interface MotionVisual {
  opacity: number;
  /** 像素位移，已按 minSide 缩放。 */
  x: number;
  y: number;
  scale: number;
  rotate: number;
  blur: number;
  /** 0 = 完全遮住，100 = 完全露出（clip-path inset 右侧百分比）。 */
  clipRight: number;
  /** 0–1：type-on 的可见比例 / count-up 的数值进度 / draw-path 的描边进度。 */
  reveal: number;
  glow: number;
  underline: number;
  emphasisScale: number;
}

export interface MotionInput {
  frame: number;
  durationInFrames: number;
  motion: MotionSpec;
  minSide: number;
  /** 用于循环相位的确定性种子，通常是 layer.id。 */
  seed: string;
}

const ZERO: MotionVisual = {
  opacity: 1,
  x: 0,
  y: 0,
  scale: 1,
  rotate: 0,
  blur: 0,
  clipRight: 100,
  reveal: 1,
  glow: 0,
  underline: 0,
  emphasisScale: 1,
};

export function motionVisual(input: MotionInput): MotionVisual {
  const { frame, durationInFrames, motion, minSide } = input;
  const at = motion.atFrame ?? 0;
  const preset = motion.preset;
  const length = enterFrames(durationInFrames, preset, motion.speed);
  const p = progressAt(frame, at, length, preset);
  const out: MotionVisual = { ...ZERO };

  switch (preset) {
    case "fade":
      out.opacity = p;
      break;
    case "rise":
      out.opacity = p;
      out.y = (1 - p) * minSide * 0.035;
      break;
    case "drop":
      out.opacity = p;
      out.y = -(1 - p) * minSide * 0.035;
      break;
    case "slide-left":
      out.opacity = p;
      out.x = -(1 - p) * minSide * 0.09;
      break;
    case "slide-right":
      out.opacity = p;
      out.x = (1 - p) * minSide * 0.09;
      break;
    case "scale-in":
      out.opacity = clamp01(p * 1.4);
      out.scale = 0.86 + 0.14 * p;
      break;
    case "mask-reveal":
      out.clipRight = (1 - p) * 100;
      break;
    case "blur-in":
      out.opacity = p;
      out.blur = (1 - p) * 14;
      break;
    case "type-on":
      out.reveal = p;
      break;
    case "count-up":
      out.reveal = p;
      break;
    case "draw-path":
      out.reveal = p;
      out.opacity = p > 0 ? 1 : 0;
      break;
    case "pop":
      out.opacity = clamp01(p * 2);
      out.scale = 0.82 + 0.18 * p;
      break;
    default:
      break;
  }

  applyLoop(out, input);
  applyEmphasis(out, frame, durationInFrames, motion.emphasis);
  applyExit(out, input, p);

  return out;
}

function applyLoop(out: MotionVisual, input: MotionInput): void {
  const loop = input.motion.loop;
  if (!loop) return;
  const phase = hash01(`${input.seed}:${loop}`) * Math.PI * 2;
  const period = loop === "drift" ? 140 : 90;
  const wave = Math.sin((input.frame / period) * Math.PI * 2 + phase);
  applyLoopPreset(out, loop, wave, input.minSide);
}

function applyLoopPreset(
  out: MotionVisual,
  loop: LoopPreset,
  wave: number,
  minSide: number,
): void {
  if (loop === "float") {
    out.y += wave * minSide * 0.006;
  } else if (loop === "pulse") {
    out.scale *= 1 + wave * 0.012;
  } else {
    out.x += wave * minSide * 0.008;
  }
}

function applyEmphasis(
  out: MotionVisual,
  frame: number,
  durationInFrames: number,
  emphasis: EmphasisSpec | undefined,
): void {
  if (!emphasis) return;
  const at = emphasis.atFrame;
  if (frame < at) return;
  const elapsed = frame - at;
  const span = Math.max(6, Math.round(durationInFrames * 0.08));

  switch (emphasis.preset) {
    case "pop": {
      const local = clamp01(elapsed / span);
      out.emphasisScale *= 1 + Math.sin(local * Math.PI) * 0.08;
      break;
    }
    case "shake": {
      const local = clamp01(elapsed / span);
      out.x += Math.sin(elapsed * 1.7) * (1 - local) * 10;
      break;
    }
    case "glow": {
      out.glow = clamp01(1 - elapsed / (span * 2));
      break;
    }
    case "underline": {
      out.underline = clamp01(elapsed / span);
      break;
    }
    default:
      break;
  }
}

function applyExit(out: MotionVisual, input: MotionInput, enterProgress: number): void {
  const { motion } = input;
  if (motion.exitAtFrame === undefined) return;
  const preset = motion.exitPreset ?? "fade";
  const length = enterFrames(input.durationInFrames, preset, motion.speed);
  const e = progressAt(input.frame, motion.exitAtFrame, length, preset);
  if (e <= 0) return;

  out.opacity *= 1 - e;
  if (preset === "rise") out.y -= e * input.minSide * 0.03;
  if (preset === "drop") out.y += e * input.minSide * 0.03;
  if (preset === "slide-left") out.x -= e * input.minSide * 0.08;
  if (preset === "slide-right") out.x += e * input.minSide * 0.08;
  if (preset === "scale-in" || preset === "pop") out.scale *= 1 - e * 0.12;
  if (enterProgress < 1) out.opacity = 0;
}

/** stagger 的逐项入场帧：第 index 项在 base + index * step 开始。 */
export function staggerAtFrame(base: number, index: number, stepFrames: number): number {
  return base + index * stepFrames;
}

/** type-on：按「字」计算可见字符数；中文按码点切。 */
export function visibleChars(text: string, progress: number): number {
  const chars = Array.from(text);
  return Math.min(chars.length, Math.ceil(clamp01(progress) * chars.length));
}

/** 循环用的相位（给装饰图形做缓慢旋转）。 */
export function orbit(frame: number, period = 240, seed = "kit"): number {
  return ((frame / period) * 360 + hash01(seed) * 360) % 360;
}
