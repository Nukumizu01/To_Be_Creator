/**
 * 预览适配：Web 的只读 Spec 投影 → 渲染层物理 props。
 *
 * 边界（design §9.1 / §9.2）：
 * - 预览与出片必须吃同一份物理 props（`ShotProps.scene` + `motion.atFrame` + `words.f/n`）；
 * - `atWord → atFrame` 只能发生一次，这里是前端唯一的换算点；
 * - 采样点 → 帧号复用 `@video/spec` 的整数实现（`sampleToFrame`），不写第二套四舍五入。
 *
 * 为什么没有直接 import `@video/render` 的 `specToProps`：
 * `packages/render/src/adapters/fromSpec.ts` 运行时 import `@video/spec` 的包入口，
 * 而入口会带出 `node:crypto`（canonical），浏览器构建无法使用。已写 ISSUE 请求
 * render 提供浏览器安全的 preview 子路径；在它就绪前，本文件与 `sceneToProps`
 * 逐行对齐，并由 `test/render-parity.test.ts` 对同一份 Spec 做深度相等断言。
 */

import type {
  ChapterSceneProps,
  Props as RenderProps,
  ShotProps,
  SizeProps,
  ThemeProps,
  Word,
} from "../../../../packages/render/src/types.ts";
import type { Layer, Scene as RenderScene } from "../../../../packages/render/src/kit/types.ts";
import { sampleToFrame } from "../../../../packages/spec/src/timing.ts";
import type { Scene, SpecChapter, SpecShot, SpecWord, VideoSpecView } from "./contracts";

/** 预览只处理 M1 的 9:16 × 1080p；其它画幅由调用方回退旧路径。 */
export const PREVIEW_ASPECT = "9:16";

export function isScenePreviewSupported(spec: Pick<VideoSpecView, "size">): boolean {
  return spec.size.height > spec.size.width;
}

/** Spec Scene 的 `atWord` 必须落在本镜词区间内；越界直接失败，不猜。 */
export class PreviewAnchorError extends Error {
  override name = "PreviewAnchorError";
  readonly code = "PREVIEW_ANCHOR_OUT_OF_SHOT";

  constructor(shotId: string, atWord: number, fromWord: number, toWord: number) {
    super(`PREVIEW_ANCHOR_OUT_OF_SHOT: ${shotId} 的 atWord ${atWord} 不在 [${fromWord}, ${toWord}]`);
  }
}

function toFrameOfWord(
  shot: SpecShot,
  words: readonly SpecWord[],
  atWord: number,
  fps: number,
  sampleRate: number,
): number {
  if (atWord < shot.fromWord || atWord > shot.toWord) {
    throw new PreviewAnchorError(shot.id, atWord, shot.fromWord, shot.toWord);
  }
  const word = words[atWord];
  if (!word) throw new Error(`PREVIEW_WORD_MISSING: ${shot.id} 的 atWord ${atWord} 不在词流里`);
  return sampleToFrame(word.startSample, sampleRate, fps) - shot.startFrame;
}

/** Spec Scene → 物理 Scene（唯一换算点，与 render 的 sceneToProps 等价）。 */
export function sceneToPhysical(
  shot: SpecShot,
  scene: Scene,
  words: readonly SpecWord[],
  options: { fps: number; sampleRate: number },
): RenderScene {
  const { fps, sampleRate } = options;
  const toFrame = (atWord: number) => toFrameOfWord(shot, words, atWord, fps, sampleRate);

  const layers: Layer[] = scene.layers.map((layer) => {
    const { atWord, emphasis, ...rest } = layer.motion;
    const physicalMotion = {
      ...rest,
      ...(atWord === undefined ? {} : { atFrame: toFrame(atWord) }),
      ...(emphasis === undefined
        ? {}
        : { emphasis: { preset: emphasis.preset, atFrame: toFrame(emphasis.atWord) } }),
    };

    if (layer.kind === "image") {
      // M1 的 6 个 block 不含图片层；不实现存储解析，也不伪造 src。
      throw new Error(
        `PREVIEW_IMAGE_LAYER_UNSUPPORTED: ${shot.id} 的 ${layer.id} 需要 AssetResolver；M1 预览不处理图片层`,
      );
    }
    return { ...layer, motion: physicalMotion };
  });

  return { ...scene, layers };
}

function shotWords(
  shot: SpecShot,
  words: readonly SpecWord[],
  options: { fps: number; sampleRate: number },
): Word[] {
  const { fps, sampleRate } = options;
  const out: Word[] = [];
  for (let index = shot.fromWord; index <= shot.toWord; index += 1) {
    const word = words[index];
    if (!word) continue;
    const startFrame = sampleToFrame(word.startSample, sampleRate, fps);
    const endFrame = sampleToFrame(word.endSample, sampleRate, fps);
    const f = startFrame - shot.startFrame;
    if (f < 0 || f >= shot.durationInFrames) continue;
    const n = Math.max(1, Math.min(endFrame, shot.startFrame + shot.durationInFrames) - startFrame);
    out.push({ t: word.t, f, n: Math.max(1, Math.min(n, shot.durationInFrames - f)) });
  }
  return out;
}

function themeToProps(spec: VideoSpecView): ThemeProps {
  return {
    palette: [...spec.theme.palette],
    font: spec.theme.font,
    // mock / 预览没有 logo 的文件地址；渲染层的 Logo 需要真实 src，不能猜。
    caption: {
      maxCharsPerLine: spec.theme.caption.maxCharsPerLine,
      maxLines: spec.theme.caption.maxLines,
      safeBottomPx: spec.theme.caption.safeBottomPx,
      style: spec.theme.caption.style,
    },
  };
}

export interface ChapterPreviewProps {
  props: RenderProps;
  /** ChapterScene 的 inputProps（与出片的物理 props 同源）。 */
  chapter: ChapterSceneProps;
}

/**
 * 一章的预览物理 props。
 *
 * 时间只来自 Spec 的 startFrame / durationInFrames 与整数采样点；
 * `scene` 走同一条 `atWord → atFrame`；缺 scene 时保留 legacy recipe。
 */
export function buildChapterPreview(spec: VideoSpecView, chapter: SpecChapter): ChapterPreviewProps {
  const fps = spec.size.fps;
  const sampleRate = spec.sampleRate;
  const size: SizeProps = { width: spec.size.width, height: spec.size.height };

  const shots: ShotProps[] = chapter.shots.map((shot) => {
    const scene = shot.scene
      ? sceneToPhysical(shot, shot.scene, chapter.words, { fps, sampleRate })
      : undefined;
    return {
      id: shot.id,
      from: shot.startFrame,
      durationInFrames: shot.durationInFrames,
      // scene 存在时渲染器忽略 recipe（与 render 的 specToProps 完全一致）；
      // 缺 scene 时只用 M1 已实现的 2 个模板。
      recipe: scene ? "talking-card" : shot.renderRecipe,
      title: shot.title,
      ...(shot.kicker ? { kicker: shot.kicker } : {}),
      ...(shot.bullets ? { bullets: shot.bullets } : {}),
      words: shotWords(shot, chapter.words, { fps, sampleRate }),
      cues: [],
      ...(scene ? { scene } : {}),
    };
  });

  const durationInFrames = shots.reduce(
    (max, shot) => Math.max(max, shot.from + shot.durationInFrames),
    0,
  );

  const props: RenderProps = {
    fps,
    durationInFrames,
    size,
    theme: themeToProps(spec),
    audio: null,
    bgm: null,
    targetLufs: -14,
    shots,
  };

  return {
    props,
    chapter: {
      fps,
      size,
      theme: props.theme,
      audio: null,
      durationInFrames,
      shots,
    },
  };
}

/** 只取一个镜头的物理 props（storyboard still 用）。 */
export function shotPropsOf(
  preview: ChapterPreviewProps,
  shotId: string,
): ShotProps | null {
  return preview.props.shots.find((shot) => shot.id === shotId) ?? null;
}
