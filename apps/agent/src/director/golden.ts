import { readFileSync, writeFileSync } from "node:fs";
import type { AgentDeps } from "../deps.js";
import { createDirectorRuntime, type CreateDirectorRuntimeOptions } from "./runtime.js";
import { ScriptedPlanner } from "./planner.js";
import type {
  ArtifactRef,
  DirectorLimits,
  DirectorPlanner,
  DirectorPorts,
  DirectorRunResult,
  PlannerDecision,
  PlannerInput,
  TraceEvent,
} from "./types.js";

/**
 * Golden task（Phase 3-3）：录制一次 Director run 的决策与稳定指纹，
 * 以后用 ScriptedPlanner 在临时 store 里重放，对比 trace / artifact / 预算。
 *
 * 只比较确定性字段：排除 timestamp / model / wallMs / runId / 绝对路径。
 */

export const GOLDEN_TASK_VERSION = 1;

export interface GoldenTraceStep {
  loopIndex: number;
  tool: string | null;
  result: TraceEvent["result"];
  preconditions: TraceEvent["preconditions"];
  errorCode?: string;
  artifacts: Array<{ kind: string; revision: number; hash: string }>;
}

export interface GoldenArtifact {
  kind: string;
  revision: number;
  hash: string;
}

export interface GoldenExpected {
  status: string;
  stopReason: string;
  finalSummary: string | null;
  planRevision: number | null;
  steps: number;
  toolCalls: number;
  llmCalls: number;
  trace: GoldenTraceStep[];
  artifacts: GoldenArtifact[];
}

export interface GoldenTask {
  version: typeof GOLDEN_TASK_VERSION;
  id: string;
  description?: string;
  input: string;
  /** 录制时的 runId；回放必须复用，否则 plan 等 artifact 的 toolCallId 会漂移。 */
  runId: string;
  projectId?: string;
  decisions: PlannerDecision[];
  expected: GoldenExpected;
}

export interface BuildGoldenTaskInput {
  id: string;
  userInput: string;
  decisions: readonly PlannerDecision[];
  result: DirectorRunResult;
  artifacts: readonly ArtifactRef[];
  description?: string;
  projectId?: string;
}

function normalizeDecision(decision: PlannerDecision): PlannerDecision {
  return {
    tool: decision.tool,
    input: decision.input,
    ...(decision.rationale ? { rationale: decision.rationale } : {}),
  };
}

function normalizeTrace(trace: readonly TraceEvent[]): GoldenTraceStep[] {
  return trace.map((event) => ({
    loopIndex: event.loopIndex,
    tool: event.tool,
    result: event.result,
    preconditions: event.preconditions,
    ...(event.errorCode ? { errorCode: event.errorCode } : {}),
    artifacts: event.artifacts.map((artifact) => ({
      kind: artifact.kind,
      revision: artifact.revision,
      hash: artifact.hash,
    })),
  }));
}

/**
 * 诊断类 artifact 含真实耗时（cost.wallMs）与绝对路径，必然漂移，
 * 不作为 golden 指纹；其语义已由 result.trace 归一化覆盖。
 */
export const GOLDEN_VOLATILE_ARTIFACTS = ["trace"] as const;

function normalizeArtifacts(artifacts: readonly ArtifactRef[]): GoldenArtifact[] {
  return [...artifacts]
    .filter((artifact) => !(GOLDEN_VOLATILE_ARTIFACTS as readonly string[]).includes(artifact.kind))
    .map((artifact) => ({
      kind: artifact.kind,
      revision: artifact.revision,
      hash: artifact.hash,
    }))
    .sort((left, right) => left.kind.localeCompare(right.kind));
}

export function buildGoldenTask(input: BuildGoldenTaskInput): GoldenTask {
  const { result } = input;
  return {
    version: GOLDEN_TASK_VERSION,
    id: input.id,
    ...(input.description ? { description: input.description } : {}),
    input: input.userInput,
    runId: input.result.runId,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    decisions: input.decisions.map(normalizeDecision),
    expected: {
      status: result.status,
      stopReason: result.stopReason,
      finalSummary: result.finalSummary,
      planRevision: result.plan?.revision ?? null,
      steps: result.budget.steps,
      toolCalls: result.budget.toolCalls,
      llmCalls: result.budget.llmCalls,
      trace: normalizeTrace(result.trace),
      artifacts: normalizeArtifacts(input.artifacts),
    },
  };
}

export class RecordingPlanner implements DirectorPlanner {
  readonly id: string;
  readonly decisions: PlannerDecision[] = [];
  private readonly inner: DirectorPlanner;

  constructor(inner: DirectorPlanner) {
    this.inner = inner;
    this.id = `recording:${inner.id}`;
  }

  async decide(input: PlannerInput): Promise<PlannerDecision | null> {
    const decision = await this.inner.decide(input);
    if (decision) this.decisions.push(normalizeDecision(decision));
    return decision;
  }
}

export interface ReplayGoldenOptions {
  deps: AgentDeps;
  storeRoot: string;
  ports?: DirectorPorts;
  limits?: Partial<DirectorLimits>;
  /** skill 变体目录；缺省用仓库内置 skills。 */
  skillsDir?: string;
  now?: () => number;
}

export interface ReplayGoldenResult {
  ok: boolean;
  diffs: string[];
  actual: GoldenExpected;
  result: DirectorRunResult;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function replayGoldenTask(
  task: GoldenTask,
  options: ReplayGoldenOptions,
): Promise<ReplayGoldenResult> {
  if (task.version !== GOLDEN_TASK_VERSION) {
    throw new Error(`golden task 版本不支持：${String(task.version)}`);
  }
  const runtime = createDirectorRuntime({
    deps: options.deps,
    storeRoot: options.storeRoot,
    planner: new ScriptedPlanner(task.decisions),
    projectId: task.projectId ?? "golden",
    runId: task.runId,
    ...(options.skillsDir ? { skillsDir: options.skillsDir } : {}),
    ...(options.ports ? { ports: options.ports } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  const result = await runtime.run({ userInput: task.input });
  const actual = buildGoldenTask({
    id: task.id,
    userInput: task.input,
    decisions: task.decisions,
    result,
    artifacts: await runtime.store.list(),
    ...(task.projectId ? { projectId: task.projectId } : {}),
  }).expected;

  const diffs: string[] = [];
  const compare = (field: keyof GoldenExpected): void => {
    if (!sameJson(actual[field], task.expected[field])) {
      diffs.push(
        `${field}: expected=${JSON.stringify(task.expected[field])} actual=${JSON.stringify(actual[field])}`,
      );
    }
  };
  (Object.keys(task.expected) as Array<keyof GoldenExpected>).forEach(compare);

  return { ok: diffs.length === 0, diffs, actual, result };
}

export function saveGoldenTask(file: string, task: GoldenTask): void {
  writeFileSync(file, `${JSON.stringify(task, null, 2)}\n`, "utf8");
}

export function loadGoldenTask(file: string): GoldenTask {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as GoldenTask;
  if (parsed.version !== GOLDEN_TASK_VERSION) {
    throw new Error(`golden task 版本不支持：${String(parsed.version)}`);
  }
  return parsed;
}

export type GoldenRuntimeFactory = (options: CreateDirectorRuntimeOptions) => ReturnType<
  typeof createDirectorRuntime
>;
