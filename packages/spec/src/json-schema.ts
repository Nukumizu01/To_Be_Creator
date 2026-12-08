/**
 * 导出 JSON Schema 给 Python / Go / 评审脚本用（zod 是唯一真相）。
 *
 * 注意：JSON Schema 只能表达**结构**。五条恒等式是跨字段的整数约束，
 * 写在 `x-invariants` 扩展里，机器可读但不参与 JSON Schema 校验。
 */

import { z } from "zod";
import { INVARIANTS, ISSUE_CODES } from "./invariants.js";
import {
  LIMITS,
  MAX_DURATION_MS,
  MAX_SEGMENT_CHARS,
  MIN_DURATION_MS,
  SHOT_MAX_MS,
  SHOT_MAX_MS_TALKING_CARD,
  SHOT_MIN_MS,
} from "./limits.js";
import { VideoSpecSchema } from "./spec.js";
import {
  M1_SCENE_ARCHETYPES,
  M2_SCENE_ARCHETYPES,
  SCENE_ARCHETYPES,
  SCENE_LAYER_KINDS,
} from "./scene.js";
import { SCHEMA_VERSION } from "./version.js";

export const JSON_SCHEMA_ID = `https://vibevideo.dev/spec/v${SCHEMA_VERSION}/spec.schema.json`;

export function buildJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(VideoSpecSchema, {
    target: "draft-2020-12",
    io: "output",
    unrepresentable: "any",
  }) as Record<string, unknown>;

  return {
    ...generated,
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: JSON_SCHEMA_ID,
    title: `VideoSpec v${SCHEMA_VERSION}`,
    description:
      "AI 导演 / VibeVideo 的 Spec 契约：一章一条整轨音频 + 一条词流 + 一组镜头锚点。时间单位一律为整数采样点。",
    "x-schema-version": SCHEMA_VERSION,
    "x-invariants": INVARIANTS.map((invariant) => ({
      id: invariant.id,
      statement: invariant.statement,
      codes: invariant.codes,
    })),
    "x-validators": Object.values(ISSUE_CODES).filter((code) => !code.startsWith("IDENTITY_")),
    "x-limits": {
      ...LIMITS,
      minDurationMs: MIN_DURATION_MS,
      maxDurationMs: MAX_DURATION_MS,
      shotMinMs: SHOT_MIN_MS,
      shotMaxMs: SHOT_MAX_MS,
      shotMaxMsTalkingCard: SHOT_MAX_MS_TALKING_CARD,
      maxSegmentChars: MAX_SEGMENT_CHARS,
    },
    "x-timing": {
      unit: "sample",
      note: "words/segments/asset 全是整数采样点；帧号 = round(sample × fps / sampleRate)，由代码派生。",
    },
    "x-scene": {
      source: "chapters[].shots[].scene（可选；缺省走 legacy recipe）",
      archetypes: [...SCENE_ARCHETYPES],
      m1Archetypes: [...M1_SCENE_ARCHETYPES],
      m2Archetypes: [...M2_SCENE_ARCHETYPES],
      layerKinds: [...SCENE_LAYER_KINDS],
      maxLayers: 12,
      minNonTextLayers: 1,
      timeAnchor: "atWord",
      forbiddenFields: [
        "atFrame",
        "startFrame",
        "durationInFrames",
        "startMs",
        "endMs",
        "startSample",
        "endSample",
      ],
      note:
        "scene 不参与五条恒等式与帧计算；atWord 是章内绝对词下标，由适配器换算成镜内 atFrame。纯文字只做结构拦截；面积 ≥6% 的合格锚点由 Agent / Render / Verify 执行。",
    },
    "x-patchable": "见 packages/spec/src/patch.ts 的 PATCHABLE_PATHS（AI 只能改白名单字段）。",
  };
}
