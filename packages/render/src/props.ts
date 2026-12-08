/**
 * 物理 props 的闸门。
 *
 * 为什么要有这一层：渲染器一旦拿到 `startMs` / `fromWord` / `script`，
 * 就会有人开始在组件里做语义判断，最后不可复现。
 * 所以 Props 用 zod strictObject 校验（多余字段直接拒绝），
 * 再加一条时间轴闭合校验（镜头首尾相接、字落在镜头内、cue 不越界）。
 */

import { z } from "zod";
import { M1_SCENE_ARCHETYPES } from "@video/spec";
import { validatePhysicalScene } from "./kit/sceneTime";
import type { Scene } from "./kit/types";
import {
  CAPTION_HIGHLIGHT_MODES,
  CUE_ACTIONS,
  RECIPES,
  type Props,
  type ShotProps,
} from "./types";

export const WordSchema = z.strictObject({
  t: z.string().min(1),
  f: z.number().int().min(0),
  n: z.number().int().min(1),
});

export const CueSchema = z.strictObject({
  atFrame: z.number().int().min(0),
  action: z.enum(CUE_ACTIONS),
});

export const ShotPropsSchema = z.strictObject({
  id: z.string().regex(/^sh\d{2,3}$/),
  from: z.number().int().min(0),
  durationInFrames: z.number().int().min(1),
  recipe: z.enum(RECIPES),
  title: z.string().min(1),
  kicker: z.string().min(1).optional(),
  bullets: z.array(z.string().min(1)).max(6).optional(),
  words: z.array(WordSchema),
  cues: z.array(CueSchema).max(24),
  /** 物理 Scene（atFrame）；具体 schema 由 @video/spec 的 SceneSchema 校验。 */
  scene: z.unknown().optional(),
});

export const ThemePropsSchema = z.strictObject({
  palette: z
    .array(z.string().regex(/^#[0-9A-Fa-f]{6}$/))
    .min(2)
    .max(3),
  font: z.string().min(1),
  logo: z
    .strictObject({
      src: z.string().min(1),
      placement: z.enum(["intro", "outro", "watermark"]),
      opacity: z.number().min(0).max(1),
    })
    .optional(),
  caption: z.strictObject({
    maxCharsPerLine: z.number().int().min(1).max(40),
    maxLines: z.number().int().min(1).max(4),
    safeBottomPx: z.number().int().min(0).max(2000),
    style: z.enum(["brand", "plain", "boxed"]),
    highlight: z.enum(CAPTION_HIGHLIGHT_MODES).optional(),
  }),
  motion: z.string().min(1).optional(),
});

export const PropsSchema = z.strictObject({
  fps: z.number().int().min(1).max(120),
  durationInFrames: z.number().int().min(1),
  size: z.strictObject({
    width: z.number().int().min(360).max(2160),
    height: z.number().int().min(360).max(2160),
  }),
  theme: ThemePropsSchema,
  audio: z.strictObject({ src: z.string().min(1), file: z.string().min(1).optional() }).nullable(),
  bgm: z
    .strictObject({
      src: z.string().min(1),
      file: z.string().min(1).optional(),
      gainDb: z.number().min(-60).max(0),
      loop: z.boolean(),
      duckingDb: z.number().min(-60).max(0),
    })
    .nullable(),
  targetLufs: z.number().min(-40).max(-5),
  shots: z.array(ShotPropsSchema).min(1),
});

export class PropsError extends Error {
  override name = "PropsError";
  readonly path: string;
  constructor(message: string, path = "$") {
    super(`${message} @ ${path}`);
    this.path = path;
  }
}

/** 校验并断言时间轴闭合（纯整数帧，没有任何浮点秒）。 */
export function validateProps(input: unknown): Props {
  const parsed = PropsSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue ? `$.${issue.path.join(".")}` : "$";
    throw new PropsError(issue?.message ?? "props 不合法", path);
  }
  const props = parsed.data as Props;

  let cursor = 0;
  props.shots.forEach((shot, index) => {
    const at = `$.shots[${index}]`;
    if (shot.from !== cursor) {
      throw new PropsError(
        `镜头 ${shot.id} 起点 ${shot.from} ≠ 上一镜结束 ${cursor}（有空档或重叠）`,
        `${at}.from`,
      );
    }
    cursor += shot.durationInFrames;

    shot.words.forEach((word, wi) => {
      if (word.f + word.n > shot.durationInFrames) {
        throw new PropsError(
          `字「${word.t}」越过镜头结尾（${word.f}+${word.n} > ${shot.durationInFrames}）`,
          `${at}.words[${wi}]`,
        );
      }
      const previous = shot.words[wi - 1];
      if (previous && word.f < previous.f + previous.n) {
        throw new PropsError(`字「${word.t}」与前一个字重叠`, `${at}.words[${wi}]`);
      }
    });

    shot.cues.forEach((cue, ci) => {
      if (cue.atFrame >= shot.durationInFrames) {
        throw new PropsError(
          `cue 越界：${cue.atFrame} ≥ ${shot.durationInFrames}`,
          `${at}.cues[${ci}]`,
        );
      }
    });

    if (shot.scene !== undefined) {
      const scene = shot.scene as Scene;
      if (
        scene.archetype !== "freeform" &&
        !(M1_SCENE_ARCHETYPES as readonly string[]).includes(scene.archetype)
      ) {
        throw new PropsError(
          `M1 不渲染 block ${scene.archetype}；M1 只有 ${M1_SCENE_ARCHETYPES.join(" / ")} 或 freeform`,
          `${at}.scene.archetype`,
        );
      }
      const parsedScene = validatePhysicalScene(scene, shot.words);
      if (!parsedScene.ok) {
        const issue = parsedScene.errors[0];
        throw new PropsError(
          `scene 不合法：${issue?.message ?? "未知错误"}`,
          `${at}.${issue?.path ?? "scene"}`,
        );
      }
    }
  });

  if (cursor !== props.durationInFrames) {
    throw new PropsError(
      `Σ镜头帧 ${cursor} ≠ durationInFrames ${props.durationInFrames}（帧级不闭合）`,
      "$.shots",
    );
  }

  return props;
}

/**
 * 逐键拒绝语义层字段。
 *
 * zod strict 已经会拒绝未知键，这里额外拦一组「看着像时间/语义」的键名，
 * 错误信息能直接告诉调用方：该在 resolve 阶段派生，不要塞进 props。
 */
const FORBIDDEN_KEY =
  /(Ms$|Millis|Sample|Seconds|^script$|^segments?$|^fromWord$|^toWord$|^atWord$|^assetId$|^anchor$|^chars$|^score$)/;

export function findForbiddenKeys(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findForbiddenKeys(item, `${path}[${index}]`));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
      const here = `${path}.${key}`;
      const own = FORBIDDEN_KEY.test(key) ? [here] : [];
      return [...own, ...findForbiddenKeys(child, here)];
    });
  }
  return [];
}

/** 断言输入里没有语义/毫秒字段，然后做完整校验。 */
export function assertPhysicalProps(input: unknown): Props {
  const forbidden = findForbiddenKeys(input);
  if (forbidden.length > 0) {
    throw new PropsError(`props 里出现非物理字段：${forbidden.join(", ")}`, forbidden[0]);
  }
  return validateProps(input);
}

/** 单个镜头的物理 props 视图（单镜头 Composition 的入参）。 */
export function toShotSceneProps(props: Props, shot: ShotProps) {
  return {
    fps: props.fps,
    size: props.size,
    theme: props.theme,
    chapterDurationInFrames: props.durationInFrames,
    shot,
  };
}
