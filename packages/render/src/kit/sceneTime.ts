/**
 * 物理 Scene → Spec Scene 的反向适配，**只用于校验**。
 *
 * 为什么需要反向：渲染侧只有 `atFrame`，而唯一合法的 Scene schema 在
 * `@video/spec`（`SceneSchema`）。为了不复制第二份 schema，校验时把
 * `atFrame` 映射回 `motion.atWord`，然后交给 Spec 的 strict schema。
 *
 * 这个映射不是渲染路径：真正出片用的是 `fromSpec.ts` 的 `atWord → atFrame`。
 */

import { SceneSchema, type Scene as SpecScene } from "@video/spec";
import type { Layer, PhysicalMotion, Scene } from "./types";
import type { Word } from "../types";

/** 给图片层占位：物理层只有 src，Spec schema 要求 assetId。 */
const PLACEHOLDER_ASSET_ID = `sha256:${"0".repeat(64)}`;

/**
 * 物理帧 → 最近的「起始帧不晚于该帧」的词下标。
 * 适配器产出的 atFrame 一定等于某个词起始帧；这里的兜底只服务原型/测试输入的
 * schema 校验，不参与渲染语义。
 */
export function frameToWordIndex(atFrame: number, words: readonly Word[]): number {
  let index = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (word.f <= atFrame) index = i;
    else break;
  }
  return index;
}

function mapMotion(motion: PhysicalMotion, words: readonly Word[]): unknown {
  const { atFrame, emphasis, ...rest } = motion;
  return {
    ...rest,
    ...(atFrame === undefined ? {} : { atWord: frameToWordIndex(atFrame, words) }),
    ...(emphasis === undefined
      ? {}
      : {
          emphasis: {
            preset: emphasis.preset,
            atWord: frameToWordIndex(emphasis.atFrame, words),
          },
        }),
  };
}

function mapLayer(layer: Layer, words: readonly Word[]): unknown {
  const motion = mapMotion(layer.motion, words);
  if (layer.kind === "image") {
    const { src: _src, ...rest } = layer;
    return { ...rest, assetId: PLACEHOLDER_ASSET_ID, motion };
  }
  return { ...layer, motion };
}

/** 物理 Scene → 可交给 Spec `SceneSchema` 的对象（不修改入参）。 */
export function physicalSceneToSpec(scene: Scene, words: readonly Word[]): unknown {
  return {
    ...scene,
    layers: scene.layers.map((layer) => mapLayer(layer, words)),
  };
}

export interface SceneParseIssue {
  code: string;
  path: string;
  message: string;
}

export interface SceneParseResult {
  ok: boolean;
  errors: SceneParseIssue[];
  /** 通过 schema 后的 Spec 形态（只读用）。 */
  specScene?: SpecScene;
}

/** 用 `@video/spec` 的 SceneSchema 校验物理 Scene。 */
export function validatePhysicalScene(
  scene: unknown,
  words: readonly Word[],
): SceneParseResult {
  if (!scene || typeof scene !== "object") {
    return {
      ok: false,
      errors: [{ code: "SCENE_SCHEMA", path: "scene", message: "scene 必须是对象" }],
    };
  }
  const parsed = SceneSchema.safeParse(physicalSceneToSpec(scene as Scene, words));
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        code: "SCENE_SCHEMA",
        path: `scene.${issue.path.join(".")}`,
        message: issue.message,
      })),
    };
  }
  return { ok: true, errors: [], specScene: parsed.data };
}
