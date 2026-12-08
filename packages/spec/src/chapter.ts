/**
 * 章（长视频的隔离单元）与镜头（词流上的区间）。
 *
 * 三层时间（design §4.2）：
 * - 测量层 words[]：对齐器写，只对当前音频有效
 * - 编排层 shots[].fromWord/toWord：LLM 写，稳定
 * - 投影层 shots[].startFrame/durationInFrames：代码派生，绝不手写
 */

import { z } from "zod";
import {
  AudioAssetSchema,
  CHAPTER_ID_PATTERN,
  SHOT_ID_PATTERN,
  VOICE_PROFILE_ID_PATTERN,
  SegmentSchema,
  WordSchema,
} from "./primitives.js";
import { BeatTypeSchema, SceneSchema } from "./scene.js";

/* ------------------------------------------------------------------ *
 * 稿件
 * ------------------------------------------------------------------ */

export const ScriptSchema = z.strictObject({
  /** `segments.map(s => s.text).join("")` 必须与之精确相等（切句无损）。 */
  text: z.string().min(1),
  segments: z.array(SegmentSchema).min(1).max(400),
});
export type Script = z.infer<typeof ScriptSchema>;

export const VoiceSchema = z.strictObject({
  profileId: z.string().regex(VOICE_PROFILE_ID_PATTERN, "voice.profileId 必须是 vp_xxx"),
  /** 音色版本（含引擎 build + 权重/参数哈希），不是日期字符串的语义。 */
  version: z.string().min(1),
  seed: z.number().int(),
});
export type Voice = z.infer<typeof VoiceSchema>;

export const MeasurementSchema = z.strictObject({
  asset: AudioAssetSchema,
  words: z.array(WordSchema).min(1),
});
export type Measurement = z.infer<typeof MeasurementSchema>;

/* ------------------------------------------------------------------ *
 * 镜头
 * ------------------------------------------------------------------ */

/** 三个模板 + 两个中性 recipe（design §1.3 / T2 §6）。 */
export const RecipeSchema = z.enum(["talking-card", "keyword", "data-viz", "code-demo"]);
export type Recipe = z.infer<typeof RecipeSchema>;

export const CueActionSchema = z.enum(["highlight", "reveal", "zoom", "emphasize"]);
export type CueAction = z.infer<typeof CueActionSchema>;

/** cue 的 atWord 是**章内绝对词下标**，必须落在本镜 [fromWord, toWord] 内。 */
export const CueSchema = z.strictObject({
  atWord: z.number().int().min(0),
  action: CueActionSchema,
});
export type Cue = z.infer<typeof CueSchema>;

export const ShotImageSchema = z.strictObject({
  assetId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  fit: z.enum(["cover", "contain"]),
  /** 焦点（0–1 归一化），模板用相对单位摆放。 */
  focalPoint: z
    .strictObject({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    })
    .optional(),
});
export type ShotImage = z.infer<typeof ShotImageSchema>;

export const ChartSchema = z.strictObject({
  type: z.enum(["bar", "line", "pie"]),
  unit: z.string().min(1).optional(),
  series: z
    .array(
      z.strictObject({
        label: z.string().min(1),
        value: z.number(),
      }),
    )
    .min(1)
    .max(12),
});
export type Chart = z.infer<typeof ChartSchema>;

export const CodeSchema = z.strictObject({
  language: z.string().min(1),
  snippet: z.string().min(1),
});
export type Code = z.infer<typeof CodeSchema>;

export const ShotSchema = z.strictObject({
  id: z.string().regex(SHOT_ID_PATTERN, "shot.id 必须是 sh01 形式"),
  /** 编排层：本镜首字下标（含）。 */
  fromWord: z.number().int().min(0),
  /** 编排层：本镜末字下标（含）。 */
  toWord: z.number().int().min(0),
  /** legacy 标签；`scene` 存在时以 `scene` 为准，渲染器忽略 recipe。 */
  recipe: RecipeSchema,
  title: z.string().min(1).optional(),
  kicker: z.string().min(1).optional(),
  bullets: z.array(z.string().min(1)).max(6).optional(),
  cues: z.array(CueSchema).max(24).optional(),
  image: ShotImageSchema.optional(),
  chart: ChartSchema.optional(),
  code: CodeSchema.optional(),
  /**
   * 视觉契约（0.4.0 新增，可选）。
   * 缺省时走 legacy recipe；存在时必须是唯一视觉真相源，渲染器忽略 title/bullets 等旧字段。
   */
  scene: SceneSchema.optional(),
  /* 生成元数据：渲染器忽略，verify / trace / 预览使用。 */
  intent: z.string().min(1).max(200).optional(),
  beatType: BeatTypeSchema.optional(),
  visualClaim: z.string().min(1).max(300).optional(),
  textRole: z.string().min(1).max(40).optional(),
  /**
   * 视觉 block 身份（hero-statement / split-compare / …）。
   * freeform 展开后 scene.archetype 会变成 freeform，但 block 仍保留，
   * 供 verify.stills 计多样性与前端展示。
   */
  block: z.string().min(1).max(40).optional(),
  /** 投影层：由 fromWord 首字采样点派生。 */
  startFrame: z.number().int().min(0),
  /** 投影层：由下一个镜头首字采样点（或章尾）派生。 */
  durationInFrames: z.number().int().min(1),
});
export type Shot = z.infer<typeof ShotSchema>;

/* ------------------------------------------------------------------ *
 * 章
 * ------------------------------------------------------------------ */

export const ChapterSchema = z.strictObject({
  id: z.string().regex(CHAPTER_ID_PATTERN, "chapter.id 必须是 ch01 形式"),
  title: z.string().min(1),
  script: ScriptSchema,
  voice: VoiceSchema,
  measurement: MeasurementSchema,
  shots: z.array(ShotSchema).min(1).max(120),
});
export type Chapter = z.infer<typeof ChapterSchema>;
