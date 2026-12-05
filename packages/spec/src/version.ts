/**
 * 唯一的 schema 版本常量。
 *
 * 规则（design §5 / spec-contract §1）：
 * - `revision` 变 = 内容改了，不需要迁移
 * - `schemaVersion` 变 = 语法改了，必须提供迁移
 */
export const SCHEMA_VERSION = "0.4.0" as const;

export type SchemaVersion = typeof SCHEMA_VERSION;

/** 上一版（章节 + 整轨音频 + 词流 + 镜头锚点，无 scene）。migrate 用。 */
export const PREVIOUS_SCHEMA_VERSION = "0.3.0" as const;

/** 更早的 scene.tts 模型（每镜自带音频，已作废）。migrate 用。 */
export const LEGACY_SCENE_TTS_VERSION = "0.2.0" as const;
