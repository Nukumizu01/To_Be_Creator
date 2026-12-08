/**
 * @video/verify —— 评审入口。
 *
 *   import { verifyVideo, runChecks, buildReport, sampleIssues } from "@video/verify";
 *
 * 与 packages/render 的分工：渲染只读 Spec 出画面，评审只读成片出 Issue；
 * 证据帧在 Spec 工程里走 renderStill，在已有 mp4 上走同一个 ffmpeg 精确 seek。
 */

export * from "./types";
export { verifyVideo, DEFAULT_OPTIONS, type VerifyOptions } from "./pipeline";
export { buildShotsFromSpec } from "./chapters";
export { verifyStills, verifyStillsAsync } from "./stills/gate";
export {
  runStillGateLoop,
  type StillLoopOptions,
  type StillLoopResult,
  type StillLoopStep,
} from "./stills/loop";
export {
  DEFAULT_STILL_RULE_OPTIONS,
  archetypeRepeatRule,
  captionDuplicationRule,
  dataIntegrityRule,
  normalizeStillText,
  overflowRule,
  revealLateRule,
  textSimilarity,
  visualAnchorRule,
  type StillRuleOptions,
  type StillRuleShot,
} from "./stills/rules";
export {
  STILL_SCHEMA_VERSION,
  STILLS_PER_SHOT,
  type StillDataClaim,
  type StillFinding,
  type StillGateEvidence,
  type StillGateResult,
  type StillMetrics,
  type StillNextAction,
  type StillShotMeta,
  type StoryboardManifestRecord,
  type StoryboardSceneIssue,
  type StoryboardShotRecord,
  type StoryboardStillRecord,
  type VerifyStillsInput,
  type VerifyStillsOptions,
} from "./stills/types";
export {
  verifyRun,
  createVerifyRun,
  toAgentIssue,
  toAgentResult,
  RULE_CODES,
  RULE_CODE_ENTRIES,
  type AgentVerifyIssue,
  type AgentVerifyResult,
  type AgentVerifyTool,
  type VerifyRunRequest,
  type VerifyRunOptions,
} from "./adapters/agent";
export { runChecks, RULE_RUNNERS } from "./checks";
export { buildReport, writeReport, renderSummary, renderAuditSheet, writeAuditSheet, type BuildReportInput, type WrittenReport } from "./report";
export { sampleIssues, applyVerdicts, summarizeAudit, type AuditVerdict } from "./audit";
export { captureFrameFromVideo, captureSampleFrames, captureStillFromSpec } from "./evidence";
export {
  EVIDENCE_ROOT,
  toRelativeEvidencePath,
  isSafeEvidencePath,
  isSafeEvidenceDir,
  assertSafeEvidencePath,
  resolveEvidencePath,
  findUnsafeEvidencePaths,
  type UnsafeEvidencePath,
} from "./evidencePath";
export { loadVlmConfig, scoreWithVlm, type VlmConfig, type VlmConfigSource, type ScoreInput } from "./vlm";
export { RUBRIC, buildRubricPrompt, parseVlmResponse, verdictFor, zeroFactors } from "./rubric";
export { probe, ffmpegPath, ffprobePath } from "./ffmpeg";
export { decodeFrames, decodeAudioWindows } from "./decode";
export { detectCuts, findIncrements, findInfoGaps } from "./shots";
export { analyzeFrame, histIntersection, pixelDiff, findTextBand } from "./metrics";
export { dominantColors, dominantColorsFromBins } from "./palette";
export { findSilences, measureLoudness, silenceRatio } from "./audio";
