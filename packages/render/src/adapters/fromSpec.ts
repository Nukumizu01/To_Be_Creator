/**
 * Spec → 物理 props 的边界适配器。
 *
 * 这是唯一允许「知道 fromWord / startSample」的地方；跨过这条线之后，
 * 组件只看到帧。毫秒 → 帧的换算全部走 @video/spec 的整数实现（sampleToFrame）。
 *
 * 注意：渲染侧永远不回写 spec；本函数是单向、纯函数。
 */

import { sampleToFrame, type Chapter, type VideoSpec } from "@video/spec";
import { assertAssetResolver, resolveAsset, type AssetResolver } from "../assets";
import type {
  CaptionHighlightMode,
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
  /**
   * `assetId → { src, file? }`。必需：渲染层不实现存储，也不回退到
   * `public/assets` 猜测路径。缺失或解析失败会抛 AssetResolverError。
   */
  assets?: AssetResolver;
  size?: SizeProps;
}

/** M1 只实现两套模板；data-viz / code-demo 明确失败，等 M2。 */
export const M1_RECIPES = ["talking-card", "keyword"] as const satisfies readonly RenderRecipe[];

export class RecipeNotImplementedError extends Error {
  override name = "RecipeNotImplementedError";
  readonly code = "RECIPE_NOT_IMPLEMENTED";
  readonly shotId: string;
  readonly recipe: string;

  constructor(shotId: string, recipe: string) {
    super(
      `RECIPE_NOT_IMPLEMENTED: 镜头 ${shotId} 使用 recipe "${recipe}"；M1 只实现 ${M1_RECIPES.join(" / ")}`,
    );
    this.shotId = shotId;
    this.recipe = recipe;
  }
}

/** 严格映射；没有默认分支，未实现就是失败，不做静默降级。 */
function toRenderRecipe(shot: { id: string; recipe: string }): RenderRecipe {
  switch (shot.recipe) {
    case "talking-card":
      return "talking-card";
    case "keyword":
      return "keyword";
    default:
      throw new RecipeNotImplementedError(shot.id, shot.recipe);
  }
}

export function specToProps(
  spec: VideoSpec,
  chapter: Chapter,
  options: SpecToPropsOptions,
): Props {
  const resolver = assertAssetResolver(options.assets);
  const { fps } = spec.size;
  const { sampleRate, durationSamples } = chapter.measurement.asset;
  const chapterFrames = sampleToFrame(durationSamples, sampleRate, fps);
  const limit = Math.max(1, Math.min(options.maxFrames ?? chapterFrames, chapterFrames));

  const voice = resolveAsset(resolver, chapter.measurement.asset.id, "人声");
  const bgmAsset = spec.audio.bgm
    ? resolveAsset(resolver, spec.audio.bgm.assetId, "BGM")
    : null;
  const logoAsset = spec.theme.logo
    ? resolveAsset(resolver, spec.theme.logo.assetId, "Logo")
    : null;

  /**
   * Spec 0.4 才会正式加 `theme.caption.highlight`；在 0.3 上先做可选读取，
   * 字段不存在时由 resolveTheme 回落 "char"，旧 Spec 行为不变。
   */
  const captionHighlight = (
    spec.theme.caption as { highlight?: CaptionHighlightMode }
  ).highlight;

  const shots: ShotProps[] = [];
  for (const shot of chapter.shots) {
    if (shot.startFrame >= limit) continue;
    const duration = Math.min(shot.startFrame + shot.durationInFrames, limit) - shot.startFrame;
    if (duration < 1) continue;

    const recipe = toRenderRecipe(shot);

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
      recipe,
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
      ...(logoAsset && spec.theme.logo
        ? {
            logo: {
              src: logoAsset.src,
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
        ...(captionHighlight ? { highlight: captionHighlight } : {}),
      },
      ...(spec.theme.motion ? { motion: spec.theme.motion } : {}),
    },
    audio: { src: voice.src, ...(voice.file ? { file: voice.file } : {}) },
    bgm:
      bgmAsset && spec.audio.bgm
        ? {
            src: bgmAsset.src,
            ...(bgmAsset.file ? { file: bgmAsset.file } : {}),
            gainDb: spec.audio.bgm.gainDb,
            loop: spec.audio.bgm.loop,
            duckingDb: spec.audio.bgm.duckingDb,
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
