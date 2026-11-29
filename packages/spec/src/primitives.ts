/**
 * 基础块：尺寸 / 素材 / 主题 / 音频策略 / 段 / 词。
 *
 * 命名规则来自 `docs/spec-contract-v0.2.md`（只借字段命名），
 * 模型本身以 `docs/design-v1.0.md` v1.4 §5 为准。
 */

import { z } from "zod";

/* ------------------------------------------------------------------ *
 * 标识符
 * ------------------------------------------------------------------ */

export const VIDEO_ID_PATTERN = /^sp_[a-z0-9]{6,}$/;
export const CHAPTER_ID_PATTERN = /^ch\d{2,3}$/;
export const SEGMENT_ID_PATTERN = /^s\d{3,4}$/;
export const SHOT_ID_PATTERN = /^sh\d{2,3}$/;
export const VOICE_PROFILE_ID_PATTERN = /^vp_[a-z0-9_]+$/;
/** 内容寻址 id：`sha256:` + 64 位小写 hex。 */
export const ASSET_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;
/** 品牌色：6 位 hex，不接受 3 位缩写（避免同一颜色两种写法）。 */
export const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export const AssetIdSchema = z
  .string()
  .regex(ASSET_ID_PATTERN, "assetId 必须是 sha256:<64 位小写 hex>（内容寻址）");
export type AssetId = z.infer<typeof AssetIdSchema>;

/* ------------------------------------------------------------------ *
 * 尺寸
 * ------------------------------------------------------------------ */

/** v1 只开放 24/25/30/60 fps；默认 30。 */
export const FPS_PRESETS = [24, 25, 30, 60] as const;
export type Fps = (typeof FPS_PRESETS)[number];

/** v1 的画幅矩阵（design §14）：9:16 / 16:9 / 1:1，720p 与 1080p。 */
export const SIZE_PRESETS = [
  { width: 720, height: 1280 },
  { width: 1080, height: 1920 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
  { width: 720, height: 720 },
  { width: 1080, height: 1080 },
] as const;

export const SizeSchema = z.strictObject({
  width: z.number().int().min(360).max(2160),
  height: z.number().int().min(360).max(2160),
  fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]),
});
export type Size = z.infer<typeof SizeSchema>;

/* ------------------------------------------------------------------ *
 * 素材（内容寻址）
 * ------------------------------------------------------------------ */

export const AssetKindSchema = z.enum(["image", "audio", "video", "font"]);
export type AssetKind = z.infer<typeof AssetKindSchema>;

/** 通用素材引用/元数据。音频另有 AudioAsset（带采样率与总样本）。 */
export const AssetSchema = z.strictObject({
  id: AssetIdSchema,
  kind: AssetKindSchema,
  uri: z.string().min(1).optional(),
  mimeType: z.string().min(1).optional(),
  bytes: z.number().int().positive().optional(),
});
export type Asset = z.infer<typeof AssetSchema>;

/** 整章整轨音频：`durationSamples` 是恒等式 1 的右端。 */
export const AudioAssetSchema = z.strictObject({
  id: AssetIdSchema,
  uri: z.string().min(1).optional(),
  mimeType: z.string().min(1).optional(),
  sampleRate: z.number().int().min(8000).max(192000),
  channels: z.number().int().min(1).max(2).optional(),
  durationSamples: z.number().int().positive(),
});
export type AudioAsset = z.infer<typeof AudioAssetSchema>;

/* ------------------------------------------------------------------ *
 * 主题（品牌套件）
 * ------------------------------------------------------------------ */

export const LogoPlacementSchema = z.enum(["intro", "outro", "watermark"]);
export const CaptionStyleSchema = z.enum(["brand", "plain", "boxed"]);

export const LogoSchema = z.strictObject({
  assetId: AssetIdSchema,
  placement: LogoPlacementSchema,
  opacity: z.number().min(0).max(1),
});
export type Logo = z.infer<typeof LogoSchema>;

export const CaptionSchema = z.strictObject({
  /** 单行最多几个汉字（PRD §7.5 字幕不溢出）。 */
  maxCharsPerLine: z.number().int().min(1).max(40),
  maxLines: z.number().int().min(1).max(4),
  /** 字幕底线距画面底部的安全区（像素，模板用相对单位换算）。 */
  safeBottomPx: z.number().int().min(0).max(2000),
  style: CaptionStyleSchema,
});
export type Caption = z.infer<typeof CaptionSchema>;

export const ThemeSchema = z.strictObject({
  /** 主色 2–3 个（机检第 8 条：主色 ≤3）。 */
  palette: z.array(z.string().regex(HEX_COLOR_PATTERN, "颜色必须是 #RRGGBB")).min(2).max(3),
  font: z.string().min(1),
  logo: LogoSchema.optional(),
  caption: CaptionSchema,
  /** 动效语汇（design §13），模板不得自带硬编码。 */
  motion: z.string().min(1).optional(),
});
export type Theme = z.infer<typeof ThemeSchema>;

/* ------------------------------------------------------------------ *
 * 音频策略
 * ------------------------------------------------------------------ */

export const BgmSchema = z.strictObject({
  assetId: AssetIdSchema,
  /** 铺底增益，必须 ≤0dB。 */
  gainDb: z.number().min(-60).max(0),
  loop: z.boolean(),
  /** 人声段自动避让深度，必须 ≤0dB。 */
  duckingDb: z.number().min(-60).max(0),
});
export type Bgm = z.infer<typeof BgmSchema>;

export const AudioPolicySchema = z.strictObject({
  bgm: BgmSchema.nullable(),
  targetLufs: z.number().min(-40).max(-5),
});
export type AudioPolicy = z.infer<typeof AudioPolicySchema>;

/* ------------------------------------------------------------------ *
 * 段（切句 + 拼接账本）
 * ------------------------------------------------------------------ */

/**
 * 段尾标点。`none` 用于「超 32 字强制断」这种没有标点的断点。
 * 停顿毫秒表在 TTS 侧（design §6.1），spec 只落最终采样点。
 */
export const PauseKindSchema = z.enum(["。", "！", "？", "；", "：", "，", "、", "none"]);
export type PauseKind = z.infer<typeof PauseKindSchema>;

export const SegmentSchema = z.strictObject({
  id: z.string().regex(SEGMENT_ID_PATTERN, "segment.id 必须是 s001 形式"),
  text: z.string().min(1),
  /** 派生展示值；真相是 pauseSamples。 */
  pauseAfterMs: z.number().int().min(0).max(60_000),
  pauseKind: PauseKindSchema,
  /** 本段音频在整轨中的起点（采样点，含）。 */
  startSample: z.number().int().min(0),
  /** 本段音频终点（采样点，不含）。 */
  endSample: z.number().int().positive(),
  /** 本段之后的静音采样点数；最后一段必须为 0。 */
  pauseSamples: z.number().int().min(0),
});
export type Segment = z.infer<typeof SegmentSchema>;

/* ------------------------------------------------------------------ *
 * 词（测量层，唯一时间源）
 * ------------------------------------------------------------------ */

export const WordSchema = z.strictObject({
  /** 字/词。中文按字切；对齐失败时可能是多字窗口。 */
  t: z.string().min(1),
  segId: z.string().regex(SEGMENT_ID_PATTERN, "word.segId 必须指向某个 segment"),
  startSample: z.number().int().min(0),
  endSample: z.number().int().positive(),
  /** 对齐置信度。WhisperX 给分；<0.5 由对齐器标 estimated。 */
  score: z.number().min(0).max(1).optional(),
  estimated: z.boolean().optional(),
});
export type Word = z.infer<typeof WordSchema>;
