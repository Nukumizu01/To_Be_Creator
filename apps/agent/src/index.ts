/**
 * `@video/agent` 唯一出口。
 */

export {
  AGENT_LIMITS,
  BudgetExceededError,
  LIMITS,
  assertLlmCallAllowed,
  assertTtsCallsAllowed,
  assertTurnAllowed,
  initialBudget,
  makeLlmCallBudget,
  type BudgetState,
  type LlmCallBudget,
} from "./budgets.js";

export {
  BriefFieldSchema,
  BriefPatchSchema,
  BriefSchema,
  IntakeOutputSchema,
  OutlineDraftSchema,
  OutlinePatchSchema,
  OutlineSchema,
  OutlineSectionDraftSchema,
  OutlineSectionSchema,
  QuestionSchema,
  ScriptDraftSchema,
  ScriptSchema,
  ScriptSectionDraftSchema,
  ScriptSectionSchema,
  ShotDraftListSchema,
  ShotDraftSchema,
  type Brief,
  type BriefField,
  type BriefPatch,
  type IntakeOutput,
  type Outline,
  type OutlineDraft,
  type OutlinePatch,
  type OutlineSection,
  type Question,
  type Script,
  type ScriptDraft,
  type ScriptSection,
  type ShotDraft,
  type ShotDraftList,
} from "./schemas.js";

export {
  AgentInterruptSchema,
  AwaitRenderInterruptSchema,
  BriefResumeSchema,
  ConfirmBriefInterruptSchema,
  ConfirmOutlineInterruptSchema,
  ContractValidationError,
  DiscussInterruptSchema,
  DiscussResumeSchema,
  OutlineResumeSchema,
  RenderResumeSchema,
  ResumeSchema,
  TimelineEntrySchema,
  parseAgentInterrupt,
  parseBriefResume,
  parseDiscussResume,
  parseOutlineResume,
  parseRenderResume,
  type AgentInterrupt,
  type AwaitRenderInterrupt,
  type BriefResume,
  type ConfirmBriefInterrupt,
  type ConfirmOutlineInterrupt,
  type DiscussInterrupt,
  type DiscussResume,
  type OutlineResume,
  type RenderResume,
  type Resume,
  type TimelineEntry,
} from "./contracts.js";

export {
  DEFAULT_CREDIT_PRICING,
  InsufficientCreditsError,
  MockLedger,
  creditsForUsage,
  roundCredits,
  type ChargeInput,
  type ChargeResult,
  type CreditPricing,
  type Ledger,
  type UsageEvent,
  type UsageReason,
} from "./ledger/ledger.js";

export {
  OpenAICompatibleChatModel,
  StructuredOutputError,
  LlmHttpError,
  LlmOutputError,
  buildOpenCodeGoHeaders,
  createChatModelFromEnv,
  isOpenCodeGoEnv,
  isRecoverableLlmError,
  requireChatModelFromEnv,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
  type ChatMessage,
  type ChatModel,
  type ChatUsage,
  type JsonMode,
  type ModelPricingUsd,
  type OpenAICompatibleConfig,
} from "./llm/provider.js";

export { callStructured, type StructuredCallOptions, type StructuredCallResult } from "./llm/structured.js";

export { assembleOutline, allocateDurations, outlineToPrompt } from "./lib/outline.js";
export { assembleScript, normalizeNarration } from "./lib/script.js";
export {
  checkScript,
  formatScriptIssuesForPrompt,
  type ScriptCheckResult,
  type ScriptCheckStats,
  type ScriptRuleCode,
  type ScriptRuleIssue,
} from "./lib/scriptRules.js";
export { finalizeShots, shotDurationMs, type FinalizeShotsResult } from "./lib/shots.js";
export {
  countHan,
  endsWithTerminalPunctuation,
  hasArabicDigits,
  hasEmoji,
  normalizeArabicDigits,
  normalizeWhitespace,
  splitSpeechClauses,
  stripEmoji,
} from "./lib/text.js";
export { writeWav } from "./lib/wav.js";

export {
  DEFAULT_AUDIO,
  DEFAULT_SAMPLE_RATE,
  DEFAULT_SIZE,
  DEFAULT_THEME,
  DEFAULT_VOICE,
  buildVideoSpec,
  createSpecDraft,
  pcmCacheKey,
  type CreateSpecDraftInput,
  type DraftMeasurement,
  type SpecDraft,
  type SpecDraftChapter,
  type SplitSegmentWithId,
} from "./spec/draft.js";

export { buildAgentGraph, type AgentGraph } from "./graph.js";
export {
  AgentRuntime,
  createAgent,
  createAgentDeps,
  type AgentRunResult,
  type CreateAgentOptions,
} from "./runtime.js";
export {
  afterAlign,
  afterConcat,
  afterConfirmBrief,
  afterConfirmOutline,
  afterDiscuss,
  afterIntake,
  afterOutline,
  afterResolve,
  afterRender,
  afterScenes,
  afterScript,
  afterScriptPreview,
  afterShots,
  afterSplit,
  afterSynth,
  afterValidate,
  wantsToStart,
  type RouteTarget,
} from "./routes.js";
export {
  AgentState,
  type AgentStateType,
  type AgentStateUpdate,
  type DiscussionTurn,
  type SpecStatus,
} from "./state.js";
export type { AgentDeps, AgentTools } from "./deps.js";

export * from "./director/index.js";
export * from "./generation/index.js";
export * from "./render/chapter-enqueue.js";

export {
  FakeAlignTool,
  FakeCreativeBriefTool,
  FakeRenderTool,
  FakeTtsTool,
  FakeVerifyTool,
  HttpAlignTool,
  QueueRenderTool,
  RuntimeTtsTool,
  RuntimeVerifyTool,
  type AlignChecks,
  type AlignRequest,
  type AlignResult,
  type AlignSegmentInput,
  type AlignTool,
  type CreativeBriefRequest,
  type CreativeBriefTool,
  type CreativeContract,
  type CreativeContractLayer,
  type FakeAlignMode,
  type FakeAlignOptions,
  type FakeTtsOptions,
  type RenderEnqueueRequest,
  type RenderEnqueueResult,
  type RenderTool,
  type TtsSegmentRequest,
  type TtsSynthesizeRequest,
  type TtsSynthesizeResult,
  type TtsSynthesizedSegment,
  type TtsTool,
  type VerifyIssue,
  type VerifyResult,
  type VerifyRunRequest,
  type VerifySeverity,
  type VerifyTool,
  type VoiceProfileRef,
} from "./tools/index.js";

export { fixStillIssues } from "./lib/stillFixer.js";
export {
  runBatch,
  type BatchExecuteContext,
  type BatchExecuteResult,
  type BatchItem,
  type BatchItemResult,
  type BatchItemStatus,
  type BatchOptions,
  type BatchProgress,
  type BatchRunResult,
} from "./lib/batch.js";
export {
  applyTimelineCommands,
  TimelineError,
  type TimelineCommand,
  type TimelineEditOptions,
  type TimelineEditResult,
  type TimelineErrorCode,
  type TimelineShotUpdate,
} from "./lib/timeline.js";
export {
  buildPublishManifest,
  buildHashtags,
  sanitizePublishFileName,
  PUBLISH_TITLE_MAX,
  PUBLISH_DESC_MAX,
  PUBLISH_TAGS_MAX,
  type PublishManifest,
  type PublishFiles,
  type PublishBriefInput,
  type BuildPublishInput,
} from "./publish.js";
export {
  AssetGenerationError,
  FakeImageProvider,
  P3_NEGATIVE_PROMPT,
  attachHeroImage,
  generateAssets,
  generateProjectAssets,
  planAssets,
  registerGeneratedAssets,
  type AssetGenerationErrorCode,
  type AssetPlan,
  type AssetPlanItem,
  type AssetRole,
  type GeneratedImage,
  type ImageGenerationProvider,
  type ProjectAssetResult,
  type RegisteredGeneratedAsset,
} from "./assets/generate.js";
export {
  MEMORY_KINDS,
  MEMORY_SOURCES,
  MemoryError,
  MemoryStore,
  type MemoryEntry,
  type MemoryErrorCode,
  type MemoryKind,
  type MemoryQuery,
  type MemorySource,
  type MemoryStoreOptions,
  type PutMemoryInput,
} from "./memory/index.js";
