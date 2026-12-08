/**
 * API 对外视图：与 apps/web/src/lib/contracts.ts 对齐。
 *
 * node / 内部字段只在 API 边界映射；返回给前端的 UsageEvent 只有 stage。
 */

import type { AgentInterrupt, Resume, TimelineEntry } from "../contracts.js";
import type { Scene } from "@video/spec";
import type { VerifyIssue } from "../tools/verify.js";

export type StageId = "understand" | "outline" | "script" | "shots" | "review" | "fix";

export interface MeView {
  id: string;
  name: string;
  plan: string;
  credits: number;
  lowWaterMark: number;
}

export interface UsageEventView {
  id: string;
  threadId: string;
  stage: StageId;
  model: string;
  tokensIn: number;
  tokensOut: number;
  credits: number;
  balanceAfter: number;
  reason: "llm" | "platform" | "refund" | "grant";
  createdAt: number;
}

export interface AssetView {
  id: string;
  kind: "image" | "bgm" | "logo";
  name: string;
  bytes: number;
  mimeType: string;
  authorized: boolean;
  /** 资产授权元数据（Phase 1-6）。 */
  license?: {
    type: "user-owned" | "cc0" | "cc-by" | "licensed" | "ai-generated";
    source?: string;
    attribution?: string;
  };
  provenance?: {
    provider: string;
    model: string;
    prompt: string;
    negativePrompt?: string;
    seed: number;
    role: "hero" | "cover";
    shotId?: string;
    generatedAt: number;
  };
  usage?: "reference" | "illustration";
  placement?: "intro" | "outro" | "watermark";
  previewUrl?: string;
  createdAt: number;
}

export interface VoiceProfileView {
  id: string;
  name: string;
  description: string;
  version: string;
  seed: number;
}

export interface PipelineSettingsView {
  ratio: "16:9" | "9:16" | "1:1";
  resolution: "1080p";
  fps: 30;
  voiceProfileId: string;
}

export interface ProjectSummaryView {
  id: string;
  threadId: string;
  title: string;
  status: "草稿" | "渲染中" | "已完成";
  shots: number;
  durationSec: number;
  updatedAt: number;
  ratio: "16:9" | "9:16";
  poster: { kicker: string; title: string; palette: string[] };
}

export interface MessageUsageView {
  tokensIn: number;
  tokensOut: number;
  credits: number;
}

export interface ChatMessageView {
  id: string;
  role: "me" | "ai";
  text: string;
  at: number;
  usage?: MessageUsageView;
  interrupt?: AgentInterrupt;
  interruptState?: "pending" | "approved" | "revised" | "expired" | "dismissed";
  blocked?: { resume: Resume; required: number };
}

export interface EstimatesView {
  next: number;
  nextLabel: string;
  breakdown: { label: string; credits: number }[];
}

export interface SpecWordView {
  t: string;
  segId: string;
  startSample: number;
  endSample: number;
}

export interface SpecSegmentView {
  id: string;
  text: string;
  startSample: number;
  endSample: number;
}

export interface SpecShotView {
  id: string;
  fromWord: number;
  toWord: number;
  recipe: string;
  title: string;
  kicker?: string;
  bullets?: string[];
  startFrame: number;
  durationInFrames: number;
  renderRecipe: "talking-card" | "keyword";
  degraded: boolean;
  /** Agent 生成的完整画面；存在时渲染器忽略 renderRecipe。 */
  scene?: Scene;
}

export interface SpecChapterView {
  id: string;
  title: string;
  narration: string;
  segments: SpecSegmentView[];
  words: SpecWordView[];
  shots: SpecShotView[];
}

export interface VideoSpecView {
  id: string;
  revision: number;
  status: "timed" | "rendered";
  title: string;
  size: { width: number; height: number; fps: number };
  sampleRate: number;
  theme: {
    palette: string[];
    font: string;
    caption: {
      maxCharsPerLine: number;
      maxLines: number;
      safeBottomPx: number;
      style: "brand" | "plain" | "boxed";
    };
  };
  chapters: SpecChapterView[];
  /** 整章旁白 wav；预览播放器用它出声。 */
  audioUrl?: string;
  preview?: { src: string; width: number; height: number };
}

export interface CritiqueSummaryView {
  score: number | null;
  dimensions: { key: string; label: string; score: number }[];
}

export interface ThreadRenderView {
  /** 成片下载地址（带 Content-Disposition）。 */
  downloadUrl: string;
  /** 封面（从成片抽帧）。 */
  coverUrl?: string;
  /** 字幕 SRT（从 Spec 词流派生）。 */
  srtUrl?: string;
  /** 发布元数据 / 导出清单。 */
  publishUrl?: string;
  width: number;
  height: number;
  fps: number;
}

export interface TraceEventView {
  id: string;
  at: number;
  kind: "run" | "node" | "llm" | "render";
  title: string;
  detail?: string;
  status: "start" | "ok" | "error";
  credits?: number;
}

export interface ThreadSnapshotView {
  id: string;
  title: string;
  status: "draft" | "rendering" | "done";
  messages: ChatMessageView[];
  brief: unknown | null;
  outline: unknown | null;
  spec: VideoSpecView | null;
  issues: VerifyIssue[];
  critique: CritiqueSummaryView | null;
  estimates: EstimatesView;
  renderProgress: number;
  savedAt: number;
  /** Agent 运行过程（节点 / LLM / 渲染事件），最多保留最近若干条。 */
  trace: TraceEventView[];
  /** 成片完成后的下载信息；没有成片时为空。 */
  render?: ThreadRenderView;
  /** M1 运行诊断；前端忽略，E2E 用它判断失败。 */
  lastError?: string;
}

export interface RunResultView {
  status: "interrupt" | "completed" | "aborted" | "insufficient";
  interrupt?: AgentInterrupt;
  message?: string;
  required?: number;
  balance?: number;
  thread: ThreadSnapshotView;
}

export interface RenderResultView {
  jobId: string;
  mp4: string;
  manifest: string;
  timeline: TimelineEntry[];
  width: number;
  height: number;
  fps: number;
}
