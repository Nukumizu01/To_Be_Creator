/**
 * TTS runtime 子层出口：HTTP 适配 + 重试 + wav + 一条 chapter 的管线。
 *
 * 与确定性核心的边界：
 * - 核心（splitter/pause-table/concat/trim/cache）**不联网、不读 D 盘**；
 * - runtime 才碰 GPT-SoVITS、文件系统与 GPU 锁。
 */

export {
  GsvError,
  WavFormatError,
  TtsRuntimeError,
  type GsvErrorCode,
  type GsvAttemptRecord,
  type WavErrorCode,
  type TtsRuntimeErrorCode,
} from "./errors.js";

export {
  DEFAULT_GSV_PARAMS,
  GSV_ENGINE_BUILD,
  GSV_ENGINE_VERSION,
  RETRY_LADDER,
  cacheParamsOf,
  paramsForStep,
  resolveBaseParams,
  type GsvBaseParams,
  type GsvRetryStep,
  type GsvRetryStepName,
} from "./params.js";

export {
  PACKAGE_CONFIG_DIR,
  gsvConfigPath,
  loadGsvEngineConfig,
  parseGsvConfigYaml,
  type GsvConfigValues,
  type GsvEngineConfig,
} from "./config.js";

export {
  expectedHandshake,
  handshakeJson,
  parseGsvStartup,
  verifyHandshake,
  type GsvHandshake,
  type GsvStartupInfo,
  type VerifyHandshakeOptions,
} from "./health.js";

export {
  DEFAULT_GSV_BASE_URL,
  GsvClient,
  REPETITION_BASE_MS,
  REPETITION_DURATION_RATIO_DEN,
  REPETITION_DURATION_RATIO_NUM,
  REPETITION_FRAME_MS,
  REPETITION_MAX_MS_PER_SPOKEN_CHAR,
  REPETITION_MIN_INTERNAL_GAP_MS,
  REPETITION_MIN_SPOKEN_CHARS,
  RESPLIT_MAX_SPOKEN_CHARS,
  buildRequestBody,
  createGsvClient,
  detectRepetition,
  splitForRetry,
  type GsvClientOptions,
  type GsvSynthRequest,
  type GsvSynthResult,
  type RepetitionVerdict,
  type SynthVoice,
} from "./gsv.js";

export {
  WAV_BITS_PER_SAMPLE,
  WAV_CHANNELS,
  WAV_HEADER_BYTES,
  WAV_PCM_FORMAT,
  encodeWav,
  parseWav,
  writeWav,
  type WavData,
} from "./wav.js";

export {
  VOICE_VERSION_ALGORITHM,
  assertSameRole,
  assertWeightJsonConsistent,
  dataRoot,
  engineRoot,
  fireflyProfile,
  getVoiceProfile,
  hashFileSha256,
  resolveVoiceProfile,
  roleOfWeightsFile,
  silverWolfProfile,
  type FileFingerprint,
  type GsvLanguage,
  type EngineVariant,
  type ResolvedVoiceProfile,
  type VoiceHashReport,
  type VoiceProfileSpec,
  type WeightJson,
} from "./voices.js";

export {
  currentGpuLockHolder,
  withGpuLock,
  type GpuLockOptions,
} from "./lock.js";

export {
  CHAPTER_MANIFEST_VERSION,
  chapterAudioPath,
  synthesizeChapter,
  type ChapterSynthesisInput,
  type ChapterSynthesisOptions,
  type ChapterSynthesisResult,
  type PipelineProgress,
} from "./pipeline.js";
