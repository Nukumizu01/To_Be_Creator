/**
 * VideoSpec v0.4.0 顶层结构。
 *
 * 与 v0.3 的差别（design §5）：
 * - `Shot` 新增可选 `scene`（Beat → Shot → Scene 的唯一视觉契约）与 4 个生成元数据字段
 * - 0.3.x → 0.4.0 是恒等迁移：旧 Spec 无 `scene` 仍然合法，走 legacy recipe
 *
 * 与 v0.2 的差别：
 * - 删掉 `scenes[]` 与 `scene.tts`（每镜自带音频）——那套模型已作废
 * - 换成 `chapters[]`：一章一条整轨音频 + 一条词流 + 一组镜头锚点
 * - 时间一律整数采样点；帧号是派生量，但仍落盘（渲染器不许现算）
 *
 * 为什么只接受 `timed`/`rendered`：
 * v0.3+ 的 spec 是**可渲染**的契约，五条恒等式必须全绿。
 * 「还没配音」是 Agent 的中间态，不是 spec；它落库前必须先经过
 * split → synth → concat → align → resolve，才允许写成 VideoSpec。
 */

import { z } from "zod";
import { ChapterSchema } from "./chapter.js";
import { LIMITS } from "./limits.js";
import { AudioPolicySchema, SizeSchema, ThemeSchema, VIDEO_ID_PATTERN } from "./primitives.js";
import { SCHEMA_VERSION } from "./version.js";

export const SpecStatusSchema = z.enum(["timed", "rendered"]);
export type SpecStatus = z.infer<typeof SpecStatusSchema>;

export const VideoSpecSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().regex(VIDEO_ID_PATTERN, "spec.id 必须是 sp_xxxxxx 形式"),
  /** 内容版本，从 1 开始；schemaVersion 变才需要迁移。 */
  revision: z.number().int().min(1),
  status: SpecStatusSchema,
  title: z.string().min(1).optional(),
  locale: z.literal("zh-CN").optional(),
  size: SizeSchema,
  theme: ThemeSchema,
  audio: AudioPolicySchema,
  chapters: z.array(ChapterSchema).min(1).max(LIMITS.maxChapters),
});
export type VideoSpec = z.infer<typeof VideoSpecSchema>;

/** 归一化后的成片总时长（毫秒，整数）。 */
export type SpecSummary = {
  chapters: number;
  segments: number;
  words: number;
  shots: number;
  durationMs: number;
  durationSamples: number;
  totalFrames: number;
};
