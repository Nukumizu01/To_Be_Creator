/**
 * Spec → 物理 props 的边界适配器。
 *
 * 这是唯一允许「知道 fromWord / startSample」的地方；跨过这条线之后，
 * 组件只看到帧。毫秒 → 帧的换算全部走 @video/spec 的整数实现（sampleToFrame）。
 *
 * 注意：渲染侧永远不回写 spec；本函数是单向、纯函数。
 */

import { sampleToFrame, type Chapter, type VideoSpec } from "@video/spec";
import type {
  Cue,
  Props,
  Recipe as RenderRecipe,
  SizeProps,
  ShotProps,
  Word,
} from "../types";

export interface SpecToPropsOptions {
  /** 只渲切片的前 N 帧（demo 用 15s = 450 帧）；不传则整章。 */
  maxFrames?: number;
  /** 人声轨：public 相对路径 + 可选绝对路径。 */
  audio: { src: string; file?: string };
  bgm?: { src: string; file?: string } | null;
  logo?: { src: string } | null;
  size?: SizeProps;
}

/**
 * 数据 / 代码两个 recipe 尚未实现（数据/代码可后补），
 * 先用两个已实现 recipe 承载，映射是固定表，不做内容判断。
 */
const RECIPE_FALLBACK: Record<string, RenderRecipe> = {
  "talking-card": "talking-card",
  keyword: "keyword",
  "data-viz": "keyword",
  "code-demo": "talking-card",
};

export function specToProps(
  spec: VideoSpec,
  chapter: Chapter,
  options: SpecToPropsOptions,
): Props {
  const { fps } = spec.size;
  const { sampleRate, durationSamples } = chapter.measurement.asset;
  const chapterFrames = sampleToFrame(durationSamples, sampleRate, fps);
  const limit = Math.max(1, Math.min(options.maxFrames ?? chapterFrames, chapterFrames));

  const shots: ShotProps[] = [];
  for (const shot of chapter.shots) {
    if (shot.startFrame >= limit) continue;
    const duration = Math.min(shot.startFrame + shot.durationInFrames, limit) - shot.startFrame;
    if (duration < 1) continue;

    const words: Word[] = [];
    for (let index = shot.fromWord; index <= shot.toWord; index += 1) {
      const word = chapter.measurement.words[index];
      if (!word) continue;
      const startFrame = sampleToFrame(word.startSample, sampleRate, fps);
      const endFrame = sampleToFrame(word.endSample, sampleRate, fps);
      const f = startFrame - shot.startFrame;
      if (f < 0 || f >= duration) continue;
      const n = Math.max(1, Math.min(endFrame, shot.startFrame + duration) - startFrame);
      words.push({ t: word.t, f, n: Math.max(1, Math.min(n, duration - f)) });
    }

    const cues: Cue[] = [];
    for (const cue of shot.cues ?? []) {
      const word = chapter.measurement.words[cue.atWord];
      if (!word) continue;
      const atFrame = sampleToFrame(word.startSample, sampleRate, fps) - shot.startFrame;
      if (atFrame < 0 || atFrame >= duration) continue;
      cues.push({ atFrame, action: cue.action });
    }

    shots.push({
      id: shot.id,
      from: shot.startFrame,
      durationInFrames: duration,
      recipe: RECIPE_FALLBACK[shot.recipe] ?? "talking-card",
      title: shot.title ?? chapter.title,
      ...(shot.kicker ? { kicker: shot.kicker } : {}),
      ...(shot.bullets ? { bullets: shot.bullets } : {}),
      words,
      cues,
    });
  }

  return {
    fps,
    durationInFrames: limit,
    size: options.size ?? { width: spec.size.width, height: spec.size.height },
    theme: {
      palette: spec.theme.palette,
      font: spec.theme.font,
      ...(options.logo && spec.theme.logo
        ? {
            logo: {
              src: options.logo.src,
              placement: spec.theme.logo.placement,
              opacity: spec.theme.logo.opacity,
            },
          }
        : {}),
      caption: {
        maxCharsPerLine: spec.theme.caption.maxCharsPerLine,
        maxLines: spec.theme.caption.maxLines,
        safeBottomPx: spec.theme.caption.safeBottomPx,
        style: spec.theme.caption.style,
      },
      ...(spec.theme.motion ? { motion: spec.theme.motion } : {}),
    },
    audio: options.audio,
    bgm: options.bgm
      ? {
          src: options.bgm.src,
          ...(options.bgm.file ? { file: options.bgm.file } : {}),
          gainDb: spec.audio.bgm?.gainDb ?? -18,
          loop: spec.audio.bgm?.loop ?? true,
          duckingDb: spec.audio.bgm?.duckingDb ?? -8,
        }
      : null,
    targetLufs: spec.audio.targetLufs,
    shots,
  };
}

/** 同一条时间轴换画幅：只改像素，不动任何帧号。 */
export function withSize(props: Props, size: SizeProps): Props {
  return { ...props, size };
}
