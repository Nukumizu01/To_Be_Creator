/**
 * Director loop（docs/agent-runtime-v1.0.md §1）：
 *
 *   Observe → Plan(decision) → Act(one tool) → Observe → Replan
 *
 * 关键约束：
 * - 每轮只执行一个工具；
 * - 每轮重新读取状态，不假设上一步成功；
 * - 预算不足停在“下一个工具调用之前”，保存 checkpoint；
 * - 同一工具 + 同一入参连续失败 2 次，第 3 次不执行，转重规划。
 */

import { randomUUID } from "node:crypto";
import { initialBudget } from "../budgets.js";
import { hashInput } from "./artifact-store.js";
import { saveCheckpoint, checkpointFile } from "./checkpoint.js";
import { errorMessage, isToolError, toolError, toToolFailure } from "./errors.js";
import { estimateToolCost, ToolRegistry } from "./registry.js";
import { buildProjectSnapshot } from "./state.js";
import type { ArtifactStore } from "./artifact-store.js";
import type { SkillRegistry } from "./skills.js";
import type {
  Checkpoint,
  DirectorBudget,
  DirectorLimits,
  DirectorPlanner,
  DirectorPorts,
  DirectorRunResult,
  DirectorRunState,
  NextAction,
  PlanState,
  StopReason,
  Todo,
  ToolContext,
  ToolCost,
  ToolFailure,
  ToolResult,
  TraceEvent,
} from "./types.js";
import { DEFAULT_DIRECTOR_LIMITS } from "./types.js";
import type { AgentDeps } from "../deps.js";
import type { MemoryStore } from "../memory/store.js";

export interface DirectorLoopOptions {
  store: ArtifactStore;
  registry: ToolRegistry;
  skills: SkillRegistry;
  deps: AgentDeps;
  planner: DirectorPlanner;
  ports?: DirectorPorts;
  limits?: Partial<DirectorLimits>;
  /** 跨 run 项目记忆；缺省不注入。 */
  memory?: MemoryStore;
  runId?: string;
  projectId?: string;
  now?: () => number;
  traceId?: string;
  throwOnError?: boolean;
  maxCheckpointTrace?: number;
}

export interface DirectorRunInput {
  userInput?: string;
  initialPlan?: Todo[];
}

export class DirectorLoop {
  readonly options: DirectorLoopOptions;
  readonly limits: DirectorLimits;
  private runState: DirectorRunState | null = null;
  private trace: TraceEvent[] = [];

  constructor(options: DirectorLoopOptions) {
    this.options = options;
    this.limits = { ...DEFAULT_DIRECTOR_LIMITS, ...(options.limits ?? {}) };
  }

  get state(): DirectorRunState | null {
    return this.runState;
  }

  get events(): TraceEvent[] {
    return this.trace;
  }

  async run(input: DirectorRunInput = {}): Promise<DirectorRunResult> {
    const now = this.options.now ?? (() => Date.now());
    const runId = this.options.runId ?? `run_${randomUUID().replace(/-/gu, "").slice(0, 12)}`;
    const projectId = this.options.projectId ?? this.options.store.projectId;
    const startedAtMs = now();
    const budget: DirectorBudget = {
      steps: 0,
      toolCalls: 0,
      llmCalls: 0,
      ttsSeconds: 0,
      renderFrames: 0,
      fixes: 0,
      startedAtMs,
      legacy: initialBudget(),
    };
    const run: DirectorRunState = {
      runId,
      projectId,
      loopIndex: 0,
      plan: null,
      budget,
      lastResult: null,
      lastObservation: null,
      activeSkills: new Map(),
      skillVersions: {},
      skillLoads: 0,
      askCounts: {},
      confirmedActions: new Set(),
      idempotency: new Map(),
      issues: [],
      stopReason: null,
      finalSummary: null,
      warnings: [],
    };
    this.runState = run;
    this.trace = [];
    const traceId = this.options.traceId ?? `trace_${runId}`;
    const root = this.options.store.root;

    if (input.initialPlan) {
      run.plan = {
        revision: 0,
        todos: input.initialPlan,
        updatedAt: new Date(now()).toISOString(),
        toolCallId: "init",
      } satisfies PlanState;
    }

    let checkpoint = checkpointFile(root, runId);
    const failureCounts = new Map<string, number>();
    let lastFailureKey: string | null = null;
    let repeatedRejections = 0;

    await this.options.store.init();

    try {
      while (!run.stopReason) {
        if (budget.steps >= this.limits.maxSteps) {
          this.stopBudget(run, traceId, "maxSteps", budget.steps, this.limits.maxSteps, now);
          break;
        }
        budget.steps += 1;
        run.loopIndex += 1;
        const loopIndex = run.loopIndex;
        const stepId = `step_${String(loopIndex).padStart(3, "0")}`;
        const toolCallId = `tc_${runId}_${loopIndex}`;

        const observation = await buildProjectSnapshot({
          store: this.options.store,
          registry: this.options.registry,
          skills: this.options.skills,
          run,
          limits: this.limits,
          now,
        });
        const observeHash = hashInput(observation);
        run.lastObservation = { hash: observeHash, at: new Date(now()).toISOString() };

        let decision;
        try {
          decision = await this.options.planner.decide({
            observation,
            plan: run.plan,
            tools: this.options.registry.catalog(),
            skills: observation.capabilities.skills,
            memory: this.options.memory?.listForProject(run.projectId, { limit: 12 }) ?? [],
            loopIndex,
          });
        } catch (error) {
          run.stopReason = "error";
          this.trace.push(
            this.event(traceId, run, stepId, observeHash, null, null, null, "error", {
              errorCode: "PLANNER_ERROR",
              cost: emptyCost(),
              model: this.options.planner.id,
              now,
            }),
          );
          await this.persistTrace(run, traceId, now);
          if (this.options.throwOnError) throw error;
          checkpoint = await this.writeCheckpoint(run, root, now);
          return this.result(run, checkpoint, {
            code: "PLANNER_ERROR",
            message: errorMessage(error),
          });
        }

        if (!decision) {
          run.stopReason = "planner_exhausted";
          this.trace.push(
            this.event(traceId, run, stepId, observeHash, null, null, null, "error", {
              errorCode: "PLANNER_EXHAUSTED",
              cost: emptyCost(),
              model: this.options.planner.id,
              now,
            }),
          );
          break;
        }

        if (decision.metrics?.llmCalls) budget.llmCalls += decision.metrics.llmCalls;
        if (decision.metrics?.llmTokens) {
          // token 只进 trace，不参与 M1 预算维度。
        }

        const toolName = decision.tool;
        const rawInput = decision.input ?? {};
        const decisionKey = `${toolName}::${hashInput(rawInput)}`;

        if ((failureCounts.get(decisionKey) ?? 0) >= 2) {
          const failure = repeatedFailure(toolName, decisionKey);
          run.lastResult = {
            tool: toolName,
            ok: false,
            code: failure.code,
            summary: failure.message,
            nextActions: [],
            at: new Date(now()).toISOString(),
          };
          repeatedRejections += 1;
          this.trace.push(
            this.event(traceId, run, stepId, observeHash, decision, toolName, hashInput(rawInput), "error", {
              errorCode: "REPEATED_FAILURE",
              cost: emptyCost(),
              model: this.options.planner.id,
              now,
            }),
          );
          if (repeatedRejections >= 2) run.stopReason = "unrecoverable";
          checkpoint = await this.writeCheckpoint(run, root, now);
          await this.persistTrace(run, traceId, now);
          continue;
        }
        repeatedRejections = 0;

        const ctx: ToolContext = {
          store: this.options.store,
          deps: this.options.deps,
          skills: this.options.skills,
          ports: this.options.ports ?? {},
          run,
          limits: this.limits,
          now,
          toolCallId,
          ...(this.options.memory ? { memory: this.options.memory } : {}),
        };

        let prepared;
        try {
          prepared = await this.options.registry.prepare(toolName, rawInput, ctx);
        } catch (error) {
          const failure = toToolFailure(error).toJSON();
          this.recordFailure(run, toolName, failure, now);
          this.bumpFailure(failureCounts, decisionKey, lastFailureKey);
          lastFailureKey = decisionKey;
          this.trace.push(
            this.event(traceId, run, stepId, observeHash, decision, toolName, hashInput(rawInput), "error", {
              errorCode: failure.code,
              cost: emptyCost(),
              model: this.options.planner.id,
              now,
            }),
          );
          checkpoint = await this.writeCheckpoint(run, root, now);
          await this.persistTrace(run, traceId, now);
          continue;
        }

        const cached = this.options.registry.isCached(prepared, ctx);
        const cost = estimateToolCost(prepared.def, prepared.input, ctx);
        if (!cached) {
          const violation = this.checkBudget(run, cost, now);
          if (violation) {
            this.stopBudget(run, traceId, violation.dimension, violation.used, violation.limit, now, {
              stepId,
              observeHash,
              decision,
              toolName,
              inputHash: prepared.inputHash,
            });
            checkpoint = await this.writeCheckpoint(run, root, now);
            break;
          }
        }

        const started = now();
        if (!cached) budget.toolCalls += 1;
        const outcome = await this.options.registry.executePrepared(prepared, ctx);
        const elapsed = now() - started;

        if (outcome.ok) {
          const success = outcome as ToolResult;
          lastFailureKey = null;
          failureCounts.clear();
          this.applyMetrics(budget, success.metrics);
          run.lastResult = {
            tool: toolName,
            ok: true,
            summary: success.summary,
            nextActions: success.nextActions,
            at: new Date(now()).toISOString(),
          };
          this.trace.push(
            this.event(traceId, run, stepId, observeHash, decision, toolName, prepared.inputHash, "ok", {
              cost,
              artifacts: success.artifacts ?? [],
              gate: success.data && (success.data as { gate?: unknown }).gate,
              model: this.options.planner.id,
              now,
            }),
          );
        } else {
          const failure = outcome as ToolFailure;
          this.recordFailure(run, toolName, failure, now);
          this.bumpFailure(failureCounts, decisionKey, lastFailureKey);
          lastFailureKey = decisionKey;
          this.trace.push(
            this.event(traceId, run, stepId, observeHash, decision, toolName, prepared.inputHash, "error", {
              errorCode: failure.code,
              cost: {
                ...cost,
                wallMs: elapsed,
              },
              model: this.options.planner.id,
              now,
            }),
          );
        }

        checkpoint = await this.writeCheckpoint(run, root, now);
        await this.persistTrace(run, traceId, now);
      }
    } catch (error) {
      run.stopReason = "error";
      await this.persistTrace(run, traceId, now);
      checkpoint = await this.writeCheckpoint(run, root, now);
      if (this.options.throwOnError) throw error;
      return this.result(run, checkpoint, {
        code: isToolError(error) ? error.code : "TOOL_INTERNAL_ERROR",
        message: errorMessage(error),
      });
    }

    run.stopReason ??= "planner_exhausted";
    await this.persistTrace(run, traceId, now);
    checkpoint = await this.writeCheckpoint(run, root, now);
    return this.result(run, checkpoint);
  }

  private recordFailure(
    run: DirectorRunState,
    tool: string,
    failure: ToolFailure,
    now: () => number,
  ): void {
    run.lastResult = {
      tool,
      ok: false,
      code: failure.code,
      summary: failure.message,
      nextActions: failure.nextActions.map((reason) => ({ tool: "project.get_state", reason })),
      at: new Date(now()).toISOString(),
    };
  }

  private bumpFailure(
    failures: Map<string, number>,
    key: string,
    lastKey: string | null,
  ): void {
    if (lastKey === key) failures.set(key, (failures.get(key) ?? 0) + 1);
    else {
      failures.clear();
      failures.set(key, 1);
    }
  }

  private applyMetrics(budget: DirectorBudget, metrics: Record<string, unknown>): void {
    if (typeof metrics["llmCalls"] === "number" && metrics["llmCalls"] > 0) {
      budget.llmCalls += metrics["llmCalls"];
    }
    if (typeof metrics["ttsSeconds"] === "number" && metrics["ttsSeconds"] > 0) {
      budget.ttsSeconds += metrics["ttsSeconds"];
    }
    if (typeof metrics["frames"] === "number" && metrics["frames"] > 0) {
      budget.renderFrames += metrics["frames"];
    }
    if (typeof metrics["fixes"] === "number" && metrics["fixes"] > 0) {
      budget.fixes += metrics["fixes"];
    }
  }

  private checkBudget(
    run: DirectorRunState,
    cost: ToolCost,
    now: () => number,
  ): { dimension: string; used: number; limit: number } | null {
    const budget = run.budget;
    if (budget.toolCalls + 1 > this.limits.maxToolCalls) {
      return { dimension: "maxToolCalls", used: budget.toolCalls + 1, limit: this.limits.maxToolCalls };
    }
    if (budget.llmCalls + cost.llmCalls > this.limits.maxLlmCalls) {
      return { dimension: "maxLlmCalls", used: budget.llmCalls + cost.llmCalls, limit: this.limits.maxLlmCalls };
    }
    if (budget.ttsSeconds + cost.ttsSeconds > this.limits.maxTtsSeconds) {
      return {
        dimension: "maxTtsSeconds",
        used: budget.ttsSeconds + cost.ttsSeconds,
        limit: this.limits.maxTtsSeconds,
      };
    }
    if (budget.renderFrames + cost.frames > this.limits.maxRenderFrames) {
      return {
        dimension: "maxRenderFrames",
        used: budget.renderFrames + cost.frames,
        limit: this.limits.maxRenderFrames,
      };
    }
    if (budget.fixes + (cost.fixes ?? 0) > this.limits.maxFixes) {
      return { dimension: "maxFixes", used: budget.fixes + (cost.fixes ?? 0), limit: this.limits.maxFixes };
    }
    const wallMinutes = (now() - budget.startedAtMs) / 60_000 + cost.wallMs / 60_000;
    if (wallMinutes > this.limits.maxWallTimeMin) {
      return { dimension: "maxWallTimeMin", used: wallMinutes, limit: this.limits.maxWallTimeMin };
    }
    return null;
  }

  private stopBudget(
    run: DirectorRunState,
    traceId: string,
    dimension: string,
    used: number,
    limit: number,
    now: () => number,
    extra?: {
      stepId: string;
      observeHash: string;
      decision: { tool: string; rationale?: string };
      toolName: string;
      inputHash: string;
    },
  ): void {
    const message = `预算不足：${dimension} 需要 ${round(used)} / 上限 ${round(limit)}`;
    run.stopReason = "budget_exhausted";
    run.lastResult = {
      tool: extra?.toolName ?? "budget",
      ok: false,
      code: "BUDGET_EXCEEDED",
      summary: message,
      nextActions: [{ tool: "ask_user", reason: "预算不足，询问继续或停止" }],
      at: new Date(now()).toISOString(),
    };
    this.trace.push(
      this.event(
        traceId,
        run,
        extra?.stepId ?? `step_${String(run.loopIndex).padStart(3, "0")}`,
        extra?.observeHash ?? run.lastObservation?.hash ?? null,
        extra?.decision ?? null,
        extra?.toolName ?? null,
        extra?.inputHash ?? null,
        "budget",
        { errorCode: "BUDGET_EXCEEDED", cost: emptyCost(), model: this.options.planner.id, now },
      ),
    );
  }

  private event(
    traceId: string,
    run: DirectorRunState,
    stepId: string,
    observeHash: string | null,
    decision: { tool: string; rationale?: string } | null,
    tool: string | null,
    inputHash: string | null,
    result: TraceEvent["result"],
    extra: {
      errorCode?: string;
      cost: ToolCost;
      artifacts?: Array<{ kind: string; revision: number; hash: string }>;
      gate?: unknown;
      model: string | null;
      now: () => number;
    },
  ): TraceEvent {
    return {
      traceId,
      runId: run.runId,
      stepId,
      loopIndex: run.loopIndex,
      observeHash,
      planRevision: run.plan?.revision ?? null,
      decision,
      tool,
      inputHash,
      preconditions: result === "ok" ? "pass" : result === "budget" ? "skipped" : "fail",
      result,
      ...(extra.errorCode ? { errorCode: extra.errorCode } : {}),
      artifacts: (extra.artifacts ?? []).map((artifact) => ({
        kind: artifact.kind,
        revision: artifact.revision,
        hash: artifact.hash,
      })),
      cost: {
        llmCalls: extra.cost.llmCalls,
        llmTokens: extra.cost.llmTokens,
        gpuSeconds: extra.cost.gpuSeconds,
        ttsSeconds: extra.cost.ttsSeconds,
        frames: extra.cost.frames,
        wallMs: extra.cost.wallMs,
      },
      gate: extra.gate ?? null,
      model: extra.model,
      skillVersions: { ...run.skillVersions },
      timestamp: new Date(extra.now()).toISOString(),
    };
  }

  private async writeCheckpoint(
    run: DirectorRunState,
    root: string,
    now: () => number,
  ): Promise<string> {
    const artifacts = await this.options.store.list();
    const tail = this.options.maxCheckpointTrace ?? 20;
    const checkpoint: Checkpoint = {
      version: 1,
      runId: run.runId,
      projectId: run.projectId,
      loopIndex: run.loopIndex,
      plan: run.plan,
      budget: structuredClone(run.budget),
      lastResult: run.lastResult,
      lastObservation: run.lastObservation,
      stopReason: run.stopReason,
      artifactPointer: artifacts.map((artifact) => ({
        kind: artifact.kind,
        revision: artifact.revision,
        hash: artifact.hash,
      })),
      traceTail: this.trace.slice(-tail),
      createdAt: new Date(now()).toISOString(),
    };
    return saveCheckpoint(root, checkpoint);
  }

  private async persistTrace(
    run: DirectorRunState,
    traceId: string,
    now: () => number,
  ): Promise<void> {
    await this.options.store.writeInternal(
      "trace",
      { traceId, runId: run.runId, events: this.trace, updatedAt: new Date(now()).toISOString() },
      `${run.runId}:trace`,
    );
  }

  private result(
    run: DirectorRunState,
    checkpoint: string,
    error?: { code: string; message: string },
  ): DirectorRunResult {
    const stopReason: StopReason = run.stopReason ?? "planner_exhausted";
    return {
      runId: run.runId,
      projectId: run.projectId,
      status: stopReason,
      stopReason,
      plan: run.plan,
      budget: run.budget,
      trace: this.trace,
      lastResult: run.lastResult,
      checkpointFile: checkpoint,
      finalSummary: run.finalSummary,
      warnings: run.warnings,
      ...(error ? { error } : {}),
    };
  }
}

function repeatedFailure(tool: string, key: string): ToolFailure {
  return toolError({
    code: "REPEATED_FAILURE",
    message: `同一工具 + 同一入参已连续失败 2 次，禁止第 3 次：${tool}`,
    path: "decision",
    expected: "改路径或 ask_user",
    actual: key,
    retryable: false,
    suggestion: "重新规划；同一失败不要原样重试",
    nextActions: ["project.get_state", "ask_user", "finish"],
  }).toJSON();
}

function emptyCost(): ToolCost {
  return {
    llmCalls: 0,
    llmTokens: 0,
    gpuSeconds: 0,
    ttsSeconds: 0,
    frames: 0,
    wallMs: 0,
  };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
