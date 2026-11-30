/**
 * 前端只消费这些契约；来源是 apps/agent 的 interrupt/resume 契约（design §8.5）
 * 与 packages/spec 的 VideoSpec（v0.3）。前端不推导时间，只展示后端给的
 * 采样点 / 帧号（铁律 1：时间只有整数采样点，帧是派生量）。
 *
 * 对齐关系（test/contract-parity.test.ts + test/tsconfig.contracts.json 双向断言）：
 *   Brief / Question / Outline / OutlineEdits / AgentInterrupt / Resume
 *     ≡ apps/agent/src/contracts.ts 的 z.infer 结果
 *   Recipe ≡ packages/spec/src/chapter.ts 的 Recipe（4 值）
 *   渲染层只认 2 值，降级映射见 lib/recipe.ts
 */

/* ------------------------------------------------------------------ *
 * 对话阶段（apps/agent/src/schemas.ts）
 * ------------------------------------------------------------------ */

export type BriefField = "topic" | "duration" | "tone" | "audience";

export interface Brief {
  topic: string;
  durationSec: number;
  tone: string;
  audience: string;
}

export interface Question {
  field: BriefField;
  question: string;
  /** 后端是 z.array(...).length(2)，类型上即 string[]；界面按前两个渲染 + “你定”。 */
  options: string[];
}

/** `sec01` 形式的章节 id（后端用正则约束，这里保留字面量形状便于收窄）。 */
export type SectionId = string;

export interface OutlineSection {
  id: SectionId;
  title: string;
  points: string[];
  durationSec: number;
}

export interface Outline {
  title: string;
  sections: OutlineSection[];
}

/* ------------------------------------------------------------------ *
 * interrupt（只按 kind 分流，绝不按节点名）
 * ------------------------------------------------------------------ */

export type AgentInterrupt =
  | { kind: "confirm_brief"; brief: Brief; questions: Question[] }
  | { kind: "confirm_outline"; outline: Outline; editableSections: SectionId[] }
  | { kind: "await_render"; jobId: string; progress: number };

export type ConfirmCardKind = "brief" | "outline" | "render";

export function cardKindOf(interrupt: AgentInterrupt): ConfirmCardKind {
  switch (interrupt.kind) {
    case "confirm_brief":
      return "brief";
    case "confirm_outline":
      return "outline";
    case "await_render":
      return "render";
  }
}

/** 对应后端 BriefPatchSchema（全部可选）。 */
export interface BriefEdits {
  topic?: string;
  durationSec?: number;
  tone?: string;
  audience?: string;
}

/** 对应后端 OutlinePatchSchema.sections[i]（最多 6 节）。 */
export interface OutlineEditSection {
  id: SectionId;
  title?: string;
  points?: string[];
}

/** 对应后端 OutlinePatchSchema。 */
export interface OutlineEdits {
  instruction?: string;
  title?: string;
  sections?: OutlineEditSection[];
}

/** 对应后端 TimelineEntrySchema：时间戳一律整数采样点。 */
export interface TimelineEntry {
  shotId: string;
  startSample: number;
  endSample: number;
}

export type BriefResume = {
  kind: "brief";
  approved: boolean;
  edits?: BriefEdits;
  idempotencyKey: string;
};

export type OutlineResume = {
  kind: "outline";
  approved: boolean;
  edits?: OutlineEdits;
  idempotencyKey: string;
};

/** render 只由 worker 签名回调，前端不构造；保留完整形状以对齐契约。 */
export type RenderResume = {
  kind: "render";
  status: "done" | "failed";
  mp4?: string;
  timeline?: TimelineEntry[];
  error?: string;
};

export type Resume = BriefResume | OutlineResume | RenderResume;

/* ------------------------------------------------------------------ *
 * Spec（预览/检视只读投影；Recipe 与 packages/spec 一致，共 4 值）
 * ------------------------------------------------------------------ */

export type Recipe = "talking-card" | "keyword" | "data-viz" | "code-demo";

/** 渲染层当前只实现这两套（packages/render/src/types.ts）。 */
export type RenderRecipe = "talking-card" | "keyword";

export interface SpecWord {
  t: string;
  segId: string;
  startSample: number;
  endSample: number;
}

export interface SpecSegment {
  id: string;
  text: string;
  startSample: number;
  endSample: number;
}

/** 对应 spec 的 ChartSchema。 */
export interface Chart {
  type: "bar" | "line" | "pie";
  unit?: string;
  series: { label: string; value: number }[];
}

/** 对应 spec 的 CodeSchema。 */
export interface CodeBlock {
  language: string;
  snippet: string;
}

/** 对应 spec 的 ShotImageSchema。 */
export interface ShotImage {
  assetId: string;
  fit: "cover" | "contain";
  focalPoint?: { x: number; y: number };
}

export interface SpecShot {
  id: string;
  fromWord: number;
  toWord: number;
  recipe: Recipe;
  title: string;
  kicker?: string;
  bullets?: string[];
  chart?: Chart;
  code?: CodeBlock;
  image?: ShotImage;
  startFrame: number;
  durationInFrames: number;
  /** 出片实际使用的版式（M1 演示允许降级，见 lib/recipe.ts）。 */
  renderRecipe: RenderRecipe;
  /** 是否发生了降级；UI 必须显示“M1 暂不支持，已降级”。 */
  degraded: boolean;
}

export interface SpecChapter {
  id: string;
  title: string;
  narration: string;
  segments: SpecSegment[];
  words: SpecWord[];
  shots: SpecShot[];
}

export interface SpecTheme {
  /** 2–3 色：背景 / 前景 / 强调色（design §13）。 */
  palette: string[];
  font: string;
  logo?: { name: string; placement: "intro" | "outro" | "watermark"; opacity: number };
  caption: { maxCharsPerLine: number; maxLines: number; safeBottomPx: number; style: "brand" | "plain" | "boxed" };
}

export interface SpecSize {
  width: number;
  height: number;
  fps: number;
}

export interface VideoSpecView {
  id: string;
  revision: number;
  status: "timed" | "rendered";
  title: string;
  size: SpecSize;
  sampleRate: number;
  theme: SpecTheme;
  chapters: SpecChapter[];
  /** 预览资产（0.5 分辨率）；mock 阶段为空，改用合成舞台。 */
  preview?: { src: string; width: number; height: number };
}

/* ------------------------------------------------------------------ *
 * 评审
 * ------------------------------------------------------------------ */

export type IssueSeverity = "info" | "warn" | "error";

export interface VerifyIssue {
  id: string;
  code: string;
  severity: IssueSeverity;
  message: string;
  shotId?: string;
  timeMs?: number;
  evidenceFrame?: number;
  suggestion?: string;
}

export interface CritiqueSummary {
  score: number | null;
  dimensions: { key: string; label: string; score: number }[];
}

/* ------------------------------------------------------------------ *
 * 计费（design §15.2；node 在 API 边界映射为 stage，前端不出现节点名）
 * ------------------------------------------------------------------ */

export type StageId = "understand" | "outline" | "script" | "shots" | "review" | "fix";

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

export interface Me {
  id: string;
  name: string;
  plan: string;
  credits: number;
  /** 低于该值提示（design §15.4：余额低于 20% 提示）。 */
  lowWaterMark: number;
}

/* ------------------------------------------------------------------ *
 * 素材（design §12）
 * ------------------------------------------------------------------ */

export type AssetKind = "image" | "bgm" | "logo";
export type ImageUsage = "reference" | "illustration";

export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  bytes: number;
  mimeType: string;
  /** 用户勾选“我有使用权”。 */
  authorized: boolean;
  usage?: ImageUsage;
  placement?: "intro" | "outro" | "watermark";
  /** 仅本地预览用的 objectURL；真实接口返回内容寻址 URI。 */
  previewUrl?: string;
  createdAt: number;
}

/* ------------------------------------------------------------------ *
 * 设置（design §14 + §7.1 音色）
 * ------------------------------------------------------------------ */

export type Ratio = "16:9" | "9:16";

export interface VoiceProfile {
  id: string;
  name: string;
  description: string;
  version: string;
  seed: number;
}

export interface PipelineSettings {
  ratio: Ratio;
  resolution: "1080p";
  fps: 30;
  voiceProfileId: string;
}

/* ------------------------------------------------------------------ *
 * 线程 / 消息
 * ------------------------------------------------------------------ */

export interface MessageUsage {
  tokensIn: number;
  tokensOut: number;
  credits: number;
}

export interface ChatMessage {
  id: string;
  role: "me" | "ai";
  text: string;
  at: number;
  usage?: MessageUsage;
  /** 这条消息产生的确认点；用户处理后就地折叠，不再消失。 */
  interrupt?: AgentInterrupt;
  interruptState?: "pending" | "approved" | "revised" | "dismissed";
  /** 余额不足时挂起的动作，充值后可原地续跑。 */
  blocked?: { resume: Resume; required: number };
}

export interface Estimates {
  /** 当前确认点确认后，下一步预估（积分，1 位小数）。 */
  next: number;
  nextLabel: string;
  breakdown: { label: string; credits: number }[];
}

export interface ThreadSnapshot {
  id: string;
  title: string;
  status: "draft" | "rendering" | "done";
  messages: ChatMessage[];
  brief: Brief | null;
  outline: Outline | null;
  spec: VideoSpecView | null;
  issues: VerifyIssue[];
  critique: CritiqueSummary | null;
  estimates: Estimates;
  renderProgress: number;
  savedAt: number;
}

export interface ProjectSummary {
  id: string;
  threadId: string;
  title: string;
  status: "草稿" | "渲染中" | "已完成";
  shots: number;
  durationSec: number;
  updatedAt: number;
  ratio: Ratio;
  poster: { kicker: string; title: string; palette: string[] };
}

export interface RunResult {
  status: "interrupt" | "completed" | "aborted" | "insufficient";
  interrupt?: AgentInterrupt;
  message?: string;
  required?: number;
  balance?: number;
  thread: ThreadSnapshot;
}
