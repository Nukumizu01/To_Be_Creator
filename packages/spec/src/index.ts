/**
 * `@video/spec` 唯一出口。
 *
 * 下游只允许从这里拿类型与函数；不允许自己 `JSON.parse` 后直接用 spec。
 */

export {
  SCHEMA_VERSION,
  PREVIOUS_SCHEMA_VERSION,
  LEGACY_SCENE_TTS_VERSION,
  type SchemaVersion,
} from "./version.js";

export {
  VIDEO_ID_PATTERN,
  CHAPTER_ID_PATTERN,
  SEGMENT_ID_PATTERN,
  SHOT_ID_PATTERN,
  VOICE_PROFILE_ID_PATTERN,
  ASSET_ID_PATTERN,
  HEX_COLOR_PATTERN,
  FPS_PRESETS,
  SIZE_PRESETS,
  AssetIdSchema,
  AssetKindSchema,
  AssetSchema,
  AudioAssetSchema,
  LogoPlacementSchema,
  CaptionStyleSchema,
  LogoSchema,
  CaptionSchema,
  ThemeSchema,
  BgmSchema,
  AudioPolicySchema,
  PauseKindSchema,
  SegmentSchema,
  WordSchema,
  SizeSchema,
  type AssetId,
  type AssetKind,
  type Asset,
  type AudioAsset,
  type Logo,
  type Caption,
  type Theme,
  type Bgm,
  type AudioPolicy,
  type PauseKind,
  type Segment,
  type Word,
  type Size,
  type Fps,
} from "./primitives.js";

export {
  SCENE_ARCHETYPES,
  M1_SCENE_ARCHETYPES,
  M2_SCENE_ARCHETYPES,
  SCENE_LAYER_KINDS,
  MOTION_PRESETS,
  LOOP_PRESETS,
  EMPHASIS_PRESETS,
  TRANSITION_PRESETS,
  CAMERA_PRESETS,
  BACKDROP_VARIANTS,
  ICON_NAMES,
  BEAT_TYPES,
  RegionSchema,
  MotionSchema,
  TextLayerSchema,
  ShapeLayerSchema,
  IconLayerSchema,
  ChartLayerSchema,
  ImageLayerSchema,
  LayerSchema,
  SceneChartSchema,
  SceneSchema,
  BeatTypeSchema,
  collectSceneAtWords,
  type SceneArchetype,
  type SceneLayerKind,
  type MotionPreset,
  type LoopPreset,
  type EmphasisPreset,
  type TransitionPreset,
  type CameraPreset,
  type BackdropVariant,
  type IconName,
  type Region,
  type Motion,
  type TextLayer,
  type ShapeLayer,
  type IconLayer,
  type ChartLayer,
  type ImageLayer,
  type SceneLayer,
  type SceneChart,
  type Scene,
  type BeatType,
  type SceneAtWordRef,
} from "./scene.js";

export {
  ScriptSchema,
  VoiceSchema,
  MeasurementSchema,
  RecipeSchema,
  CueActionSchema,
  CueSchema,
  ShotImageSchema,
  ChartSchema,
  CodeSchema,
  ShotSchema,
  ChapterSchema,
  type Script,
  type Voice,
  type Measurement,
  type Recipe,
  type CueAction,
  type Cue,
  type ShotImage,
  type Chart,
  type Code,
  type Shot,
  type Chapter,
} from "./chapter.js";

export { SpecStatusSchema, VideoSpecSchema, type SpecStatus, type VideoSpec, type SpecSummary } from "./spec.js";

export {
  LIMITS,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
  SHOT_MIN_MS,
  SHOT_MAX_MS,
  SHOT_MAX_MS_TALKING_CARD,
  MAX_SEGMENT_CHARS,
} from "./limits.js";

export { parseSpec, safeParseSpec, validateSpec, summarizeSpec, type SafeParseResult } from "./parse.js";

export {
  INVARIANTS,
  ISSUE_CODES,
  collectInvariantIssues,
  spokenText,
  type IssueCode,
} from "./invariants.js";

export {
  SpecValidationError,
  SpecPatchError,
  SpecMigrationError,
  toJsonPath,
  type SpecIssue,
  type IdentityNo,
  type PathSegment,
  type PatchErrorCode,
  type MigrationErrorCode,
  type SpecErrorSource,
} from "./errors.js";

export {
  PATCHABLE_PATHS,
  applyPatch,
  isPatchable,
  tokenizePath,
  describePatchPath,
  type PatchOp,
  type SpecPatch,
  type PathToken,
} from "./patch.js";

export { canonicalJson, contentHash, contentHashOfChapter } from "./canonical.js";

export { migrateSpec, needsMigration, MIGRATIONS, type Migration } from "./migrate.js";

export {
  roundDiv,
  sampleToFrame,
  frameToSample,
  sampleToMs,
  msToFrame,
  chapterDurationSamples,
  chapterTotalFrames,
  videoDurationSamples,
  videoTotalFrames,
} from "./timing.js";

export { resolveChapterShots, type ResolveResult } from "./resolve.js";

export { buildJsonSchema, JSON_SCHEMA_ID } from "./json-schema.js";
