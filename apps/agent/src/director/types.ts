/**
 * Director 运行时的公共类型。
 *
 * 这里只放契约，不放实现；工具 / registry / loop / artifact store 都依赖本文件。
 */

import type {
  AssetResolver,
  Props,
  RunOptions,
  RunResult,
  ShotProps,
} from "@video/render";
import type { AgentDeps } from "../deps.js";
import type { ArtifactStore } from "./artifact-store.js";
import type { SkillRegistry } from "./skills.js";

export type {
  StoryboardManifest,
  StoryboardShot,
  StoryboardStill,
} from "@video/render";

export type ToolCategory = "read" | "write" | "compute" | "delegate" | "interact";

export type ArtifactKind =
  | "brief"
  | "outline"
  | "script"
  | "audio"
  | "words"
  | "beats"
  | "shotPlan"
  | "scenePlan"
  | "specProposal"
  | "spec"
  | "storyboard"
  | "render"
  | "verifyStills"
  | "verifyVideo"
  | "plan"
  | "trace"
  | "checkpoint";

export type ArtifactStatus = "active" | "tombstone";

export interface ArtifactRef {
  kind: string;
  revision: number;
  hash: string;
  status: ArtifactStatus;
  parentRevision: number | null;
  toolCallId: string;
  createdAt: string;
  summary: string;
  path: string;
}

export interface ArtifactRevisionRecord extends ArtifactRef {
  content: unknown;
}

export interface ArtifactSliceRequest {
  path?: Array<string | number>;
  offset?: number;
  limit?: number;
  head?: number;
  shotId?: string;
}

export interface ToolIssue {
  id?: string;
  code: string;
  severity: "info" | "warn" | "error";
  message: string;
  path?: string;
  shotId?: string;
  layerId?: string;
  evidenceFrame?: number | null;
  evidencePath?: string | null;
  confidence?: number;
  suggestion?: string;
  /** 评审阶段：静帧还是成片。 */
  stage?: "still" | "video";
  /** 由谁负责关闭；critic 产出的 Issue 默认归 fixer。 */
  owner?: import("./subagents.js").SubAgentId;
}

export interface NextAction {
  tool: string;
  reason: string;
  input?: unknown;
}

export interface ToolMetrics {
  llmCalls?: number;
  llmTokens?: number;
  gpuSeconds?: number;
  ttsSeconds?: number;
  frames?: number;
  wallMs?: number;
  platformCost?: number;
  cached?: boolean;
  [key: string]: unknown;
}

export interface ToolSuccess {
  summary: string;
  data?: unknown;
  artifacts?: ArtifactRef[];
  issues?: ToolIssue[];
  metrics?: ToolMetrics;
  nextActions?: NextAction[];
  warnings?: string[];
  acceptedWithWarnings?: boolean;
}

export interface ToolFailure {
  ok: false;
  code: string;
  message: string;
  path: string;
  expected: string;
  actual: string;
  retryable: boolean;
  suggestion: string;
  nextActions: string[];
}

export interface ToolResult extends ToolSuccess {
  ok: true;
  tool: string;
  toolCallId: string;
  artifacts: ArtifactRef[];
  issues: ToolIssue[];
  metrics: ToolMetrics;
  nextActions: NextAction[];
}

export type ToolOutcome = ToolResult | ToolFailure;

export interface ToolCost {
  llmCalls: number;
  llmTokens: number;
  gpuSeconds: number;
  ttsSeconds: number;
  frames: number;
  wallMs: number;
  fixes?: number;
  /** 昂贵动作必须在调用前预留预算。 */
  reservation?: boolean;
}

export interface ToolTimeout {
  softMs: number;
  hardMs: number;
}

export interface ToolPermissions {
  roles: string[];
  /** true 时必须有用户确认（由 run 的 confirmedActions 提供）。 */
  requiresConfirmation?: boolean;
}

export interface ToolSideEffects {
  /** 本工具唯一写入的 artifact kind；写工具必须且只能有一个。 */
  writes: string[];
  /** 是否写文件系统（wav / still / mp4 等）。 */
  files?: boolean;
  /** 外部系统副作用，例如 TTS / 渲染队列。 */
  external?: string[];
}

export interface IdempotencySpec<I = unknown> {
  strategy: "content-hash" | "none";
  key?: (input: I, ctx: ToolContext) => string;
}

export interface ToolPrecondition {
  id: string;
  description: string;
  check: (input: unknown, ctx: ToolContext) => void | Promise<void>;
}

export interface ToolDefinition<I = unknown> {
  name: string;
  category: ToolCategory;
  description: string;
  inputSchema: import("zod").z.ZodType<I>;
  outputSchema: import("zod").z.ZodType<unknown>;
  preconditions: ToolPrecondition[];
  sideEffects: ToolSideEffects;
  cost: ToolCost;
  idempotency: IdempotencySpec<I>;
  permissions: ToolPermissions;
  timeout: ToolTimeout;
  /**
   * 可选：本工具是哪个 write 工具的 patch 通道。
   *
   * 一个 artifact 只允许一个 create 写入者；patch 工具共用同一个 kind，
   * 但只能改白名单字段，因此注册表用 `patchOf` 显式配对，而不是放开
   * arbitrary 多写入者。
   */
  patchOf?: string;
  enabled?: boolean;
  /** 可选：按入参估算本次真实成本（覆盖 cost 中的静态值）。 */
  estimate?: (input: I, ctx: ToolContext) => Partial<ToolCost>;
  execute: (input: I, ctx: ToolContext) => Promise<ToolSuccess>;
}

export interface ToolCatalogEntry {
  name: string;
  category: ToolCategory;
  description: string;
  writes: string[];
  enabled: boolean;
}

/* ------------------------------------------------------------------ *
 * Plan
 * ------------------------------------------------------------------ */

export type TodoStatus = "pending" | "in_progress" | "done" | "blocked" | "dropped";

export interface Todo {
  id: string;
  title: string;
  status: TodoStatus;
  dependsOn?: string[];
  gate?: string;
  artifact?: string;
  acceptance: string;
  attempts: number;
  maxAttempts: number;
}

export interface PlanState {
  revision: number;
  todos: Todo[];
  updatedAt: string;
  toolCallId: string;
}

/* ------------------------------------------------------------------ *
 * Budget
 * ------------------------------------------------------------------ */

export interface DirectorLimits {
  maxSteps: number;
  maxToolCalls: number;
  maxLlmCalls: number;
  maxTtsSeconds: number;
  maxRenderFrames: number;
  maxFixes: number;
  maxWallTimeMin: number;
}

export interface DirectorBudget {
  steps: number;
  toolCalls: number;
  llmCalls: number;
  ttsSeconds: number;
  renderFrames: number;
  fixes: number;
  startedAtMs: number;
  /** 与旧 LangGraph 节点共享的计数器；包装节点时同步。 */
  legacy: {
    renders: number;
    fixes: number;
    turns: number;
    ttsCalls: number;
    llmCalls: number;
  };
}

export const DEFAULT_DIRECTOR_LIMITS: DirectorLimits = {
  maxSteps: 80,
  maxToolCalls: 120,
  maxLlmCalls: 160,
  maxTtsSeconds: 700,
  maxRenderFrames: 20_000,
  maxFixes: 3,
  maxWallTimeMin: 45,
};

/* ------------------------------------------------------------------ *
 * Runtime state / trace
 * ------------------------------------------------------------------ */

export type StopReason =
  | "completed"
  | "completed_with_warnings"
  | "budget_exhausted"
  | "unrecoverable"
  | "permission_denied"
  | "user_cancelled"
  | "planner_exhausted"
  | "error";

export interface LastResult {
  tool: string;
  ok: boolean;
  code?: string;
  summary: string;
  nextActions: NextAction[];
  at: string;
}

export interface LastObservation {
  hash: string;
  at: string;
}

export interface DirectorRunState {
  runId: string;
  projectId: string;
  loopIndex: number;
  plan: PlanState | null;
  budget: DirectorBudget;
  lastResult: LastResult | null;
  lastObservation: LastObservation | null;
  activeSkills: Map<string, string>;
  skillVersions: Record<string, string>;
  skillLoads: number;
  askCounts: Record<string, number>;
  confirmedActions: Set<string>;
  idempotency: Map<string, ToolResult>;
  issues: ToolIssue[];
  stopReason: StopReason | null;
  finalSummary: string | null;
  warnings: string[];
}

export interface ToolContext {
  store: ArtifactStore;
  deps: AgentDeps;
  skills: SkillRegistry;
  ports: DirectorPorts;
  /** 跨 run 项目记忆；memory.read/write 工具使用。 */
  memory?: import("../memory/store.js").MemoryStore;
  run: DirectorRunState;
  limits: DirectorLimits;
  now: () => number;
  toolCallId: string;
  signal?: AbortSignal;
}

/**
 * 真实渲染配置：spec.toProps → bundle → still / video。
 *
 * 没有 assets / publicDir 时，工具必须明确失败，不允许伪造 still 或成片。
 */
export interface StoryboardRenderConfig {
  assets: AssetResolver;
  publicDir: string;
  cacheDir?: string;
  root?: string;
  stillDir?: string;
  log?: (message: string) => void;
  /** 测试钩子；默认 @video/render 的 ensureBundle。 */
  bundle?: (options: {
    root?: string;
    cacheDir: string;
    publicDir: string;
    log?: (message: string) => void;
  }) => Promise<{ serveUrl: string; publicDir: string }>;
  /** 测试钩子；默认 @video/render 的 renderShotStill。 */
  renderStill?: (input: {
    serveUrl: string;
    publicDir: string;
    props: Props;
    shot: ShotProps;
    frame: number;
    output: string;
  }) => Promise<string>;
}

export interface VideoRenderConfig {
  assets: AssetResolver;
  publicDir: string;
  cacheDir?: string;
  outDir?: string;
  root?: string;
  log?: (message: string) => void;
  /** 测试钩子；默认 @video/render 的 runProject。 */
  runProject?: (options: RunOptions) => Promise<RunResult>;
}

export interface RenderManifest {
  specId: string;
  specRevision: number;
  specHash: string;
  scale: number;
  status: "queued" | "done";
  jobId?: string;
  mp4?: string;
  frames?: number;
  propsHash?: string;
  createdAt: string;
  [key: string]: unknown;
}

export interface GateResult {
  gateId: string;
  stage: "still" | "video" | "final";
  pass: boolean;
  errors: ToolIssue[];
  warns: ToolIssue[];
  acceptedWithWarnings: boolean;
  evidence: Record<string, unknown>;
  metrics?: unknown;
  nextActions: NextAction[];
}

export interface DirectorPorts {
  /** 显式覆盖 render.storyboard（测试 / 自定义实现）；不提供时走真实配置。 */
  renderStoryboard?: (input: {
    spec: import("@video/spec").VideoSpec;
    ctx: ToolContext;
  }) => Promise<import("@video/render").StoryboardManifest>;
  /** 显式覆盖 verify.stills；不提供时调用 @video/verify 的真实 verifyStills。 */
  verifyStills?: (input: {
    spec: import("@video/spec").VideoSpec;
    manifest: import("@video/render").StoryboardManifest;
    expectedPropsHash?: string;
    shots?: Array<{
      shotId: string;
      chapterId?: string;
      block?: string;
      visualClaim?: string;
      textRole?: string;
    }>;
    ctx: ToolContext;
  }) => Promise<GateResult>;
  /** 显式覆盖 render.video；不提供时走真实配置或现有 render worker port。 */
  renderVideo?: (input: {
    spec: import("@video/spec").VideoSpec;
    scale: number;
    ctx: ToolContext;
  }) => Promise<RenderManifest>;
  verifyVideo?: (input: {
    spec: import("@video/spec").VideoSpec;
    manifest: RenderManifest;
    ctx: ToolContext;
  }) => Promise<GateResult>;
  /** render.storyboard 的真实依赖（AssetResolver / publicDir / bundle）。 */
  storyboardRender?: StoryboardRenderConfig;
  /** render.video 的真实依赖（runProject / publicDir）。 */
  videoRender?: VideoRenderConfig;
}

/* ------------------------------------------------------------------ *
 * Observation / trace
 * ------------------------------------------------------------------ */

export interface ObservationArtifact {
  kind: string;
  latestRevision: number;
  status: ArtifactStatus;
  updatedAt: string;
  summary: string;
}

export interface ObservationBudget {
  used: {
    steps: number;
    toolCalls: number;
    llmCalls: number;
    ttsSeconds: number;
    renderFrames: number;
    fixes: number;
    wallMinutes: number;
  };
  limits: DirectorLimits;
}

export interface ProjectSnapshot {
  projectId: string;
  runId: string;
  stage: string;
  artifacts: ObservationArtifact[];
  openGates: Array<{ gateId: string; pass: boolean; reason: string; revision?: number }>;
  issues: ToolIssue[];
  budget: ObservationBudget;
  todos: Todo[];
  lastResult: LastResult | null;
  capabilities: {
    tools: Array<{ name: string; category: string }>;
    skills: Array<{ name: string; description: string; triggers: string[] }>;
  };
  truncated: boolean;
}

export interface PlannerInput {
  observation: ProjectSnapshot;
  plan: PlanState | null;
  tools: ToolCatalogEntry[];
  skills: Array<{ name: string; description: string; triggers: string[] }>;
  /** 项目 + global 记忆（跨 run），供 planner 复用偏好与教训。 */
  memory?: import("../memory/store.js").MemoryEntry[];
  loopIndex: number;
}

export interface PlannerDecision {
  tool: string;
  input: Record<string, unknown>;
  rationale?: string;
  /** planner 自身消耗的 LLM 调用；loop 计入预算。 */
  metrics?: { llmCalls?: number; llmTokens?: number };
}

export interface DirectorPlanner {
  readonly id: string;
  decide(input: PlannerInput): Promise<PlannerDecision | null> | PlannerDecision | null;
}

export interface TraceEvent {
  traceId: string;
  runId: string;
  stepId: string;
  loopIndex: number;
  observeHash: string | null;
  planRevision: number | null;
  decision: { tool: string; rationale?: string } | null;
  tool: string | null;
  inputHash: string | null;
  preconditions: "pass" | "fail" | "skipped";
  result: "ok" | "error" | "budget";
  errorCode?: string;
  artifacts: Array<{ kind: string; revision: number; hash: string }>;
  cost: Required<Pick<ToolCost, "llmCalls" | "llmTokens" | "gpuSeconds" | "ttsSeconds" | "frames" | "wallMs">>;
  gate: unknown;
  model: string | null;
  skillVersions: Record<string, string>;
  timestamp: string;
}

export interface Checkpoint {
  version: 1;
  runId: string;
  projectId: string;
  loopIndex: number;
  plan: PlanState | null;
  budget: DirectorBudget;
  lastResult: LastResult | null;
  lastObservation: LastObservation | null;
  stopReason: StopReason | null;
  artifactPointer: Array<{ kind: string; revision: number; hash: string }>;
  traceTail: TraceEvent[];
  createdAt: string;
}

export interface DirectorRunResult {
  runId: string;
  projectId: string;
  status: StopReason;
  stopReason: StopReason;
  plan: PlanState | null;
  budget: DirectorBudget;
  trace: TraceEvent[];
  lastResult: LastResult | null;
  checkpointFile: string;
  finalSummary: string | null;
  warnings: string[];
  error?: { code: string; message: string };
}
