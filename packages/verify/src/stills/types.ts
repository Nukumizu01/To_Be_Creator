/**
 * verify.stills 的输入/输出契约（design §10.2 / visual-system §5）。
 *
 * 输入是 Spec + render.storyboard 的 manifest +（可选的）shot 元数据；
 * 输出是可直接当 Gate 用的 pass / Issue[] / metrics。
 *
 * manifest 的类型在这里用**结构镜像**而不是 import @video/render：
 * 这样 verify 的构建不依赖 render 的 .ts 源码（render 当前不产出 dist），
 * 真正跑规则时仍然复用 @video/render 的 validateScene / specToProps。
 */

import type { VideoSpec } from "@video/spec";

import type { Issue, Severity, StillRuleId } from "../types";

export const STILL_SCHEMA_VERSION = "storyboard@1";
export const STILLS_PER_SHOT = 3;

export interface StoryboardStillRecord {
  /** 0–1；S1/S2/S3 = 0.10 / 0.50 / 0.85。 */
  fraction: number;
  frame: number;
  file: string;
}

export interface StoryboardSceneIssue {
  code: string;
  path: string;
  message: string;
}

export interface StoryboardShotRecord {
  shotId: string;
  block: string;
  durationInFrames: number;
  stills: StoryboardStillRecord[];
  anchorPct: number | null;
  anchorPath?: string | null;
  anchorLayers?: string[];
  errors: StoryboardSceneIssue[];
  warnings: string[];
  pass: boolean;
}

export interface StoryboardManifestRecord {
  schemaVersion: string;
  blockManifestVersion?: string;
  chapterId: string;
  fps: number;
  size: { width: number; height: number };
  durationInFrames: number;
  propsHash: string;
  shots: StoryboardShotRecord[];
  pass: boolean;
  acceptedWithWarnings?: string[];
}

/**
 * shot 级生成元数据。Spec 里已有 beatType / visualClaim / textRole；
 * 这里允许 scenePlan / shotPlan 再补一层（缺失时降级为 warn）。
 */
export interface StillShotMeta {
  shotId: string;
  chapterId?: string;
  block?: string;
  visualClaim?: string;
  textRole?: string;
  /** 口播字幕文本；缺省时从 Spec 的 words[fromWord..toWord] 派生。 */
  transcript?: string;
  /** 画面里的标题/大字；缺省时从 scene.layers[kind=text] 派生。 */
  visualTexts?: string[];
}

/** 用户/稿子提供的数据声明；用于校验 chart 数值不是伪造的。 */
export interface StillDataClaim {
  /** 与 chart.series 的 value 顺序一一对应。 */
  values: number[];
  source?: string;
}

export interface VerifyStillsOptions {
  /** 检查 still 文件是否真实存在；测试可注入。 */
  fileExists?: (file: string) => boolean;
  /** 每镜 still 数，默认 3。 */
  expectedStills?: number;
  /** 复读相似度阈值（warn），默认 0.6。 */
  similarityThreshold?: number;
  /** 整句复读阈值（error），默认 0.8；1.0 = 完全相同。 */
  duplicationErrorThreshold?: number;
  /** 长句下限，默认 8 字。 */
  longTextMin?: number;
  /** 短标签下限，默认 4 字。 */
  shortTextMin?: number;
  /** 主视觉最晚入场比例，默认 0.2。 */
  revealLateRatio?: number;
}

export interface VerifyStillsInput {
  spec: VideoSpec;
  /** render.storyboard 产物；缺失直接拒绝。 */
  manifest: StoryboardManifestRecord | null;
  /**
   * 当前 props 的 hash。传入时与 manifest.propsHash 比较；
   * 不一致说明 still 与当前 Spec 不是同一份，直接拒绝。
   */
  expectedPropsHash?: string;
  /** 可选的 shot 元数据（block / visualClaim / textRole / transcript）。 */
  shots?: StillShotMeta[];
  /** 可选的用户数据声明（按 shotId）。 */
  dataClaims?: Record<string, StillDataClaim>;
  options?: VerifyStillsOptions;
}

export interface StillMetrics {
  shotCount: number;
  stillCount: number;
  passShots: number;
  failShots: number;
  errorCount: number;
  warnCount: number;
  textOnlyShots: number;
  noAnchorShots: number;
  duplicateShots: number;
  lateRevealShots: number;
  dataUnverifiedShots: number;
  overflowShots: number;
  /** 连续同 block 的最大长度。 */
  maxBlockRun: number;
  blockKinds: number;
  /** 50% 帧锚点面积（% 安全区）；没有合格锚点时为 null。 */
  anchorMinPct: number | null;
  anchorP50Pct: number | null;
  byRule: Partial<Record<StillRuleId, number>>;
}

export interface StillGateEvidence {
  specId: string;
  specRevision: number;
  chapterId: string | null;
  manifestPropsHash: string | null;
  expectedPropsHash: string | null;
  blockManifestVersion: string | null;
  shots: number;
  stills: number;
  blockKinds: number;
  anchorMinPct: number | null;
  maxBlockRun: number;
}

export interface StillNextAction {
  tool: string;
  reason: string;
}

export interface StillGateResult {
  gateId: "verify.stills";
  stage: "still";
  pass: boolean;
  /** 全部 Issue（error + warn），按严重度与镜头顺序稳定排序。 */
  issues: Issue[];
  errors: Issue[];
  warns: Issue[];
  acceptedWithWarnings: boolean;
  metrics: StillMetrics;
  evidence: StillGateEvidence;
  nextActions: StillNextAction[];
}

/** 单条规则发现；gate 负责转成稳定 id 的 Issue。 */
export interface StillFinding {
  rule: StillRuleId;
  severity: Severity;
  shotId: string;
  chapterId: string;
  layerId?: string;
  detail: string;
  suggestion: string;
  confidence: number;
  /** 用哪张 still 做证据；缺省取 50% 帧。 */
  still?: StoryboardStillRecord;
}
