/**
 * 分镜故事板 manifest（design §9.5 / visual-system §5）。
 *
 * `kit -- storyboard` 渲每镜 3 张 still 并写这份 manifest；
 * `kit -- video` 只读 manifest，只有全部镜头 pass 且 props 未变化才允许出片。
 * 这是纯函数，渲染与判定分开，便于单测。
 */

import { contentHash } from "../canonical";
import { validateScene, KIT_MANIFEST_VERSION, type SceneIssue } from "../kit/registry";
import type { Props, ShotProps } from "../types";
import { abortErrorFromSignal, isRenderAbortError, throwIfAborted } from "./abort";

export const STORYBOARD_SCHEMA_VERSION = "storyboard@1";
export const STORYBOARD_FRACTIONS = [0.1, 0.5, 0.85] as const;

export interface StoryboardStill {
  fraction: number;
  frame: number;
  file: string;
}

export interface StoryboardShot {
  shotId: string;
  block: string;
  durationInFrames: number;
  stills: StoryboardStill[];
  anchorPct: number | null;
  anchorPath: string | null;
  anchorLayers: string[];
  errors: SceneIssue[];
  warnings: string[];
  pass: boolean;
}

export interface StoryboardManifest {
  schemaVersion: typeof STORYBOARD_SCHEMA_VERSION;
  blockManifestVersion: string;
  chapterId: string;
  fps: number;
  size: { width: number; height: number };
  durationInFrames: number;
  propsHash: string;
  shots: StoryboardShot[];
  pass: boolean;
  acceptedWithWarnings: string[];
}

export function stillFrame(durationInFrames: number, fraction: number): number {
  return Math.max(
    0,
    Math.min(durationInFrames - 1, Math.round(durationInFrames * fraction)),
  );
}

export function stillFileName(shotId: string, frame: number): string {
  return `${shotId}-f${String(frame).padStart(4, "0")}.png`;
}

export function buildStoryboardManifest(
  props: Props,
  options: {
    chapterId?: string;
    /** still 相对 package root 的路径；默认 out/kit/storyboard/stills/<name>。 */
    stillPath?: (shot: ShotProps, still: { fraction: number; frame: number }) => string;
  } = {},
): StoryboardManifest {
  const chapterId = options.chapterId ?? "ch-m1";
  const shots: StoryboardShot[] = props.shots.map((shot) => {
    const result = shot.scene
      ? validateScene(shot.scene, { durationInFrames: shot.durationInFrames, words: shot.words })
      : {
          ok: false,
          errors: [
            {
              code: "SCENE_MISSING",
              path: "shot.scene",
              message: `${shot.id} 缺少 scene，不能进入 M1 故事板`,
            },
          ],
          warnings: [],
          anchor: null,
        };
    const stills = STORYBOARD_FRACTIONS.map((fraction) => {
      const frame = stillFrame(shot.durationInFrames, fraction);
      return {
        fraction,
        frame,
        file: options.stillPath
          ? options.stillPath(shot, { fraction, frame })
          : `out/kit/storyboard/stills/${stillFileName(shot.id, frame)}`,
      };
    });
    return {
      shotId: shot.id,
      block: shot.block ?? shot.scene?.archetype ?? "missing",
      durationInFrames: shot.durationInFrames,
      stills,
      anchorPct: result.anchor ? Number(result.anchor.areaPct.toFixed(2)) : null,
      anchorPath: result.anchor?.path ?? null,
      anchorLayers: result.anchor?.anchors ?? [],
      errors: result.errors,
      warnings: result.warnings,
      pass: result.errors.length === 0,
    };
  });

  return {
    schemaVersion: STORYBOARD_SCHEMA_VERSION,
    blockManifestVersion: KIT_MANIFEST_VERSION,
    chapterId,
    fps: props.fps,
    size: { width: props.size.width, height: props.size.height },
    durationInFrames: props.durationInFrames,
    propsHash: contentHash(props),
    shots,
    pass: shots.every((shot) => shot.pass),
    acceptedWithWarnings: shots.flatMap((shot) =>
      shot.warnings.map((warning) => `${shot.shotId}: ${warning}`),
    ),
  };
}

export interface StoryboardVerifyResult {
  ok: boolean;
  errors: string[];
}

/**
 * `kit -- video` 的硬门：
 * - manifest 必须存在且 schema 版本匹配；
 * - propsHash 必须一致（stills 与当前 props 是同一份）；
 * - 所有镜头 pass，且每镜恰好 3 张 still；
 * - 传入 fileExists 时还检查 still 文件真实存在。
 */
export function verifyStoryboard(
  manifest: StoryboardManifest | null,
  props: Props,
  options: { fileExists?: (file: string) => boolean } = {},
): StoryboardVerifyResult {
  const errors: string[] = [];
  if (!manifest) {
    return { ok: false, errors: ["没有 storyboard manifest；先跑 kit -- storyboard"] };
  }
  if (manifest.schemaVersion !== STORYBOARD_SCHEMA_VERSION) {
    errors.push(`manifest schemaVersion ${manifest.schemaVersion} ≠ ${STORYBOARD_SCHEMA_VERSION}`);
  }
  if (manifest.propsHash !== contentHash(props)) {
    errors.push("storyboard 与当前 props 不一致（propsHash 不同）；请重跑 kit -- storyboard");
  }
  if (manifest.fps !== props.fps) errors.push(`fps ${manifest.fps} ≠ ${props.fps}`);
  if (manifest.size.width !== props.size.width || manifest.size.height !== props.size.height) {
    errors.push(`画幅 ${manifest.size.width}×${manifest.size.height} 与当前 props 不一致`);
  }
  if (!manifest.pass) errors.push("storyboard 未全部通过");

  for (const shot of props.shots) {
    const entry = manifest.shots.find((item) => item.shotId === shot.id);
    if (!entry) {
      errors.push(`manifest 缺少镜头 ${shot.id}`);
      continue;
    }
    if (!entry.pass) errors.push(`${shot.id} 未通过 still 校验`);
    if (entry.stills.length !== 3) {
      errors.push(`${shot.id} still 数 ${entry.stills.length} ≠ 3`);
    }
    for (const still of entry.stills) {
      if (options.fileExists && !options.fileExists(still.file)) {
        errors.push(`${shot.id} still 文件不存在：${still.file}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 真正执行故事板渲染：调用方注入 I/O（renderStill / writeManifest / removeFile）。
 *
 * 中止 / 超时 / 任一 still 失败时：
 * - 不再调用后续 renderStill；
 * - 删除本轮已写出的 still；
 * - 删除旧 manifest（开跑前就删），且只在全部成功后才写新 manifest。
 */
export interface StoryboardRenderHooks {
  signal?: AbortSignal;
  renderStill: (shot: ShotProps, still: StoryboardStill) => Promise<void>;
  writeManifest: (manifest: StoryboardManifest) => void;
  removeManifest?: () => void;
  removeFile?: (file: string) => void;
  log?: (message: string) => void;
}

export interface StoryboardRenderResult {
  rendered: number;
  files: string[];
}

export async function renderStoryboard(
  manifest: StoryboardManifest,
  props: Props,
  hooks: StoryboardRenderHooks,
): Promise<StoryboardRenderResult> {
  if (!manifest.pass) {
    throw new Error("storyboard manifest 未通过校验，不能渲染 still");
  }

  // 旧 manifest 先删：中止时不能留下上一轮的 pass=true。
  hooks.removeManifest?.();

  const written: string[] = [];
  let current: string | undefined;
  let currentShotId: string | undefined;

  try {
    for (const entry of manifest.shots) {
      const shot = props.shots.find((item) => item.id === entry.shotId);
      if (!shot) throw new Error(`props 缺少镜头 ${entry.shotId}`);

      for (const still of entry.stills) {
        throwIfAborted(hooks.signal, {
          stage: "storyboard:still",
          shotId: entry.shotId,
          output: still.file,
        });
        current = still.file;
        currentShotId = entry.shotId;
        await hooks.renderStill(shot, still);
        written.push(still.file);
        current = undefined;
        hooks.log?.(
          `still ${still.file}  (anchor ${entry.anchorPct ?? "?"}% · ${entry.anchorPath})`,
        );
      }
    }

    throwIfAborted(hooks.signal, { stage: "storyboard:done" });
    hooks.writeManifest(manifest);
    return { rendered: written.length, files: written };
  } catch (error) {
    if (current) hooks.removeFile?.(current);
    for (const file of written) hooks.removeFile?.(file);
    hooks.removeManifest?.();
    if (isRenderAbortError(error)) throw error;
    if (hooks.signal?.aborted) {
      throw abortErrorFromSignal(hooks.signal, {
        stage: "storyboard:still",
        ...(currentShotId ? { shotId: currentShotId } : {}),
        ...(current ? { output: current } : {}),
      });
    }
    throw error;
  }
}
