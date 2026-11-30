import type { CSSProperties } from "react";
import { fitText, type FitResult } from "../text/fit";
import type { Cue, ShotProps } from "../types";
import type { ThemeTokens } from "../theme";

/**
 * 模板共用的小工具：全部是布局/物理映射，不读文案含义。
 *
 * cue 与 bullet 的对应关系是**位置**：第 i 个 cue 控制第 i 条 bullet。
 * 这是排版约定，不是语义判断。
 */

export function cueAt(cues: Cue[], index: number): Cue | undefined {
  return cues[index];
}

/** bullet i 的出现帧：有 cue 用 cue，没有就均匀铺在镜头前 20%。 */
export function revealFrame(
  shot: Pick<ShotProps, "cues" | "bullets" | "durationInFrames">,
  index: number,
): number {
  const cue = cueAt(shot.cues, index);
  if (cue) return cue.atFrame;
  const count = Math.max(1, shot.bullets?.length ?? 1);
  return Math.round((shot.durationInFrames * 0.2 * index) / count);
}

export function cueAction(shot: Pick<ShotProps, "cues">, index: number): Cue["action"] | null {
  return cueAt(shot.cues, index)?.action ?? null;
}

/** 标题在给定盒子里找最大可放字号（整数像素阶梯）。 */
export function fitTitle(options: {
  text: string;
  tokens: ThemeTokens;
  maxWidth: number;
  maxHeight: number;
  base: number;
  maxLines: number;
  lineHeight?: number;
}): FitResult {
  return fitText({
    text: options.text,
    maxWidth: options.maxWidth,
    maxHeight: options.maxHeight,
    maxLines: options.maxLines,
    baseFontSize: options.base,
    minFontSize: Math.max(12, Math.round(options.base * 0.42)),
    lineHeight: options.lineHeight ?? 1.16,
  });
}

export const kickerStyle = (tokens: ThemeTokens): CSSProperties => ({
  display: "inline-flex",
  alignItems: "center",
  gap: Math.round(tokens.type.kicker * 0.5),
  padding: `${Math.round(tokens.type.kicker * 0.42)}px ${Math.round(
    tokens.type.kicker * 0.85,
  )}px`,
  borderRadius: 999,
  border: `1px solid ${tokens.colors.line}`,
  background: tokens.colors.surface,
  color: tokens.colors.accent,
  fontFamily: tokens.fontFamily,
  fontSize: tokens.type.kicker,
  fontWeight: 700,
  letterSpacing: "0.08em",
  lineHeight: 1,
});

export const progressRail = (tokens: ThemeTokens, progress: number): CSSProperties => ({
  position: "absolute",
  left: 0,
  bottom: 0,
  height: Math.max(3, Math.round(tokens.minSide * 0.004)),
  width: `${(progress * 100).toFixed(1)}%`,
  background: `linear-gradient(90deg, ${tokens.colors.accent}, ${tokens.colors.accentSoft})`,
  borderTopRightRadius: 999,
  borderBottomRightRadius: 999,
});
