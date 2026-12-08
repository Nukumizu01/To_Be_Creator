/**
 * Spec → 物理 props 的边界适配器。
 *
 * 这是唯一允许「知道 fromWord / startSample」的地方；跨过这条线之后，
 * 组件只看到帧。毫秒 → 帧的换算全部走 @video/spec 的整数实现（sampleToFrame）。
 *
 * 注意：渲染侧永远不回写 spec；本函数是单向、纯函数。
 */

import {
  M1_SCENE_ARCHETYPES,
  sampleToFrame,
  type Chapter,
  type Motion as SpecMotion,
  type Scene as SpecScene,
  type Shot,
  type VideoSpec,
} from "@video/spec";
import { assertAssetResolver, resolveAsset, type AssetResolver } from "../assets";
import type { Layer, Scene } from "../kit/types";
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

export class SceneBlockNotImplementedError extends Error {
  override name = "SceneBlockNotImplementedError";
  readonly code = "BLOCK_NOT_IMPLEMENTED";
  readonly shotId: string;
  readonly archetype: string;

  constructor(shotId: string, archetype: string) {
    super(
      `BLOCK_NOT_IMPLEMENTED: 镜头 ${shotId} 使用 block "${archetype}"；M1 只实现 ${M1_SCENE_ARCHETYPES.join(" / ")}`,
    );
    this.shotId = shotId;
    this.archetype = archetype;
  }
}

export class SceneAnchorError extends Error {
  override name = "SceneAnchorError";
  readonly code = "SCENE_ANCHOR_OUT_OF_SHOT";
  readonly shotId: string;
  readonly atWord: number;

  constructor(shotId: string, atWord: number, fromWord: number, toWord: number) {
    super(
      `SCENE_ANCHOR_OUT_OF_SHOT: 镜头 ${shotId} 的 motion.atWord ${atWord} 不在 [${fromWord}, ${toWord}] 内`,
    );
    this.shotId = shotId;
    this.atWord = atWord;
  }
}

/**
 * Spec Scene → 物理 Scene。
 *
 * 这是**唯一**允许把 `atWord` 换算成 `atFrame` 的地方：
 * - atWord 必须落在本镜 [fromWord, toWord]；
 * - image 的 assetId 必须经 AssetResolver 解析成 src；
 * - 未注册的 block 直接失败，不静默降级成 recipe。
 */
export function sceneToProps(
  shot: Shot,
  scene: SpecScene,
  words: Chapter["measurement"]["words"],
  options: { fps: number; sampleRate: number; assets: AssetResolver },
): Scene {
  if (
    scene.archetype !== "freeform" &&
    !(M1_SCENE_ARCHETYPES as readonly string[]).includes(scene.archetype)
  ) {
    throw new SceneBlockNotImplementedError(shot.id, scene.archetype);
  }

  const { fps, sampleRate, assets } = options;
  const toFrame = (atWord: number): number => {
    if (atWord < shot.fromWord || atWord > shot.toWord) {
      throw new SceneAnchorError(shot.id, atWord, shot.fromWord, shot.toWord);
    }
    const word = words[atWord];
    if (!word) {
      throw new Error(`镜头 ${shot.id} 的 atWord ${atWord} 在词流里不存在`);
    }
    return sampleToFrame(word.startSample, sampleRate, fps) - shot.startFrame;
  };

  const layers: Layer[] = scene.layers.map((layer) => {
    const motion = layer.motion as SpecMotion;
    const { atWord, emphasis, ...rest } = motion;
    const physicalMotion = {
      ...rest,
      ...(atWord === undefined ? {} : { atFrame: toFrame(atWord) }),
      ...(emphasis === undefined
        ? {}
        : { emphasis: { preset: emphasis.preset, atFrame: toFrame(emphasis.atWord) } }),
    };

    if (layer.kind === "image") {
      const asset = resolveAsset(assets, layer.assetId, "图片");
      const { assetId: _assetId, ...restLayer } = layer;
      return { ...restLayer, src: asset.src, motion: physicalMotion };
    }
    return { ...layer, motion: physicalMotion };
  });

  return { ...scene, layers };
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

    // scene 存在时是唯一视觉真相源；recipe 仅 legacy 标签，渲染器忽略。
    const scene = shot.scene
      ? sceneToProps(shot, shot.scene, chapter.measurement.words, {
          fps,
          sampleRate,
          assets: resolver,
        })
      : undefined;
    const recipe = scene ? "talking-card" : toRenderRecipe(shot);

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
      ...(shot.block ? { block: shot.block } : {}),
      words,
      cues,
      ...(scene ? { scene } : {}),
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
