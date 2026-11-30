/**
 * 帧驱动的动画原语。
 *
 * 禁止 CSS 动画 / Date.now / Math.random：所有进度都必须是
 * 「当前帧 / 镜头帧数」的纯函数，这样同一帧永远得到同一像素。
 */

import { Easing, interpolate } from "remotion";

export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** 入场时长：镜头帧数的一个比例，永远不写死秒数。 */
export function beatFrames(durationInFrames: number, fraction = 0.1): number {
  return Math.max(1, Math.round(durationInFrames * fraction));
}

export function easeOut(value: number): number {
  return Easing.out(Easing.cubic)(clamp01(value));
}

export function ramp(frame: number, start: number, length: number): number {
  const span = Math.max(1, length);
  return easeOut(interpolate(frame, [start, start + span], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  }));
}

/** 镜内整体入场：0 → 1。 */
export function shotEnter(frame: number, durationInFrames: number, fraction = 0.12): number {
  return ramp(frame, 0, beatFrames(durationInFrames, fraction));
}

/** 元素在 atFrame 处入场；atFrame 为镜内相对帧。 */
export function cueEnter(
  frame: number,
  atFrame: number,
  durationInFrames: number,
  fraction = 0.08,
): number {
  return ramp(frame, atFrame, beatFrames(durationInFrames, fraction));
}

/** cue 是否已经触发。 */
export function cueActive(frame: number, atFrame: number): boolean {
  return frame >= atFrame;
}

/** 0 → 1 的镜头进度。 */
export function shotProgress(frame: number, durationInFrames: number): number {
  return clamp01(frame / Math.max(1, durationInFrames));
}
