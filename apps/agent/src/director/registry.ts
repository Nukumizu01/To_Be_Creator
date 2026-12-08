/**
 * Tool registry（docs/agent-runtime-v1.0.md §2.3）。
 *
 * 上线前强制检查 8 个字段：
 * inputSchema / outputSchema / preconditions / sideEffects / cost /
 * idempotency / permissions / timeout。
 * 写路径必须唯一（T1），compute 必须有缓存键（T3）。
 */

import type { z } from "zod";
import { isToolError, toolError, toToolFailure } from "./errors.js";
import {
  SUB_AGENTS,
  SUB_AGENT_UMBRELLA_SKILL,
  checkToolOwnership,
} from "./subagents.js";
import type {
  ToolContext,
  ToolCost,
  ToolDefinition,
  ToolFailure,
  ToolOutcome,
  ToolResult,
  ToolSuccess,
  ToolCatalogEntry,
} from "./types.js";

export interface PreparedToolCall {
  def: ToolDefinition;
  input: unknown;
  inputHash: string;
  idempotencyKey: string | null;
}

function isZodSchema(value: unknown): value is z.ZodType<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function"
  );
}

function assertNumber(value: unknown, path: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw toolError({
      code: "TOOL_CONTRACT_INVALID",
      message: `${path} 必须是非负有限数字`,
      path,
      expected: "number >= 0",
      actual: String(value),
      suggestion: "修正工具声明",
      nextActions: ["检查 createTool 定义"],
    });
  }
}

export function validateToolContract(def: ToolDefinition): void {
  const contractInvalid = (field: string, expected: string, actual: string): never => {
    throw toolError({
      code: "TOOL_CONTRACT_INVALID",
      message: `工具 ${def.name || "<unnamed>"} 契约不完整：${field}`,
      path: `tools.${def.name}.${field}`,
      expected,
      actual,
      suggestion: "补齐 docs/agent-runtime-v1.0.md §2.3 的 8 个字段",
      nextActions: ["修复工具定义", "重新注册"],
    });
  };

  if (!def.name || !/^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)*$/u.test(def.name)) {
    contractInvalid("name", "namespace.tool 或单个小写工具名（段内允许 camelCase）", def.name ?? "");
  }
  if (!isZodSchema(def.inputSchema)) contractInvalid("inputSchema", "zod schema", typeof def.inputSchema);
  if (!isZodSchema(def.outputSchema)) contractInvalid("outputSchema", "zod schema", typeof def.outputSchema);
  if (!Array.isArray(def.preconditions)) contractInvalid("preconditions", "array", typeof def.preconditions);
  for (const precondition of def.preconditions) {
    if (!precondition.id || typeof precondition.check !== "function") {
      contractInvalid("preconditions[]", "{ id, description, check }", JSON.stringify(precondition));
    }
  }
  if (!def.sideEffects || !Array.isArray(def.sideEffects.writes)) {
    contractInvalid("sideEffects", "{ writes: string[] }", JSON.stringify(def.sideEffects));
  }
  if (!def.cost) contractInvalid("cost", "object", "undefined");
  for (const key of ["llmCalls", "llmTokens", "gpuSeconds", "ttsSeconds", "frames", "wallMs"] as const) {
    assertNumber(def.cost[key], `tools.${def.name}.cost.${key}`);
  }
  if (!def.idempotency || !["content-hash", "none"].includes(def.idempotency.strategy)) {
    contractInvalid("idempotency", "{ strategy: content-hash | none }", JSON.stringify(def.idempotency));
  }
  if (def.category === "compute" && def.idempotency.strategy !== "content-hash") {
    contractInvalid("idempotency.strategy", "compute 必须 content-hash", def.idempotency.strategy);
  }
  if (!def.permissions || !Array.isArray(def.permissions.roles)) {
    contractInvalid("permissions", "{ roles: string[] }", JSON.stringify(def.permissions));
  }
  if (!def.timeout) contractInvalid("timeout", "object", "undefined");
  assertNumber(def.timeout.softMs, `tools.${def.name}.timeout.softMs`);
  assertNumber(def.timeout.hardMs, `tools.${def.name}.timeout.hardMs`);
  if (def.timeout.hardMs <= 0) contractInvalid("timeout.hardMs", "> 0", String(def.timeout.hardMs));
  if (!def.description || def.description.trim().length === 0) {
    contractInvalid("description", "非空", def.description ?? "");
  }
  if (def.category === "write" && def.sideEffects.writes.length !== 1) {
    contractInvalid("sideEffects.writes", "write 工具必须且只能声明 1 个 writes", def.sideEffects.writes.join(","));
  }
  if (def.patchOf !== undefined) {
    if (def.category !== "write") {
      contractInvalid("patchOf", "只有 write 工具可以声明 patchOf", def.category);
    }
    if (!/^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)*$/u.test(def.patchOf)) {
      contractInvalid("patchOf", "被 patch 的 create 工具名", def.patchOf);
    }
  }
  if (typeof def.execute !== "function") contractInvalid("execute", "function", typeof def.execute);
}

export function mergeCost(base: ToolCost, override?: Partial<ToolCost>): ToolCost {
  return { ...base, ...(override ?? {}) };
}

export function estimateToolCost(def: ToolDefinition, input: unknown, ctx: ToolContext): ToolCost {
  let override: Partial<ToolCost> | undefined;
  if (def.estimate) {
    try {
      override = def.estimate(input, ctx);
    } catch {
      override = undefined;
    }
  }
  return mergeCost(def.cost, override);
}

export function emptyCost(): ToolCost {
  return {
    llmCalls: 0,
    llmTokens: 0,
    gpuSeconds: 0,
    ttsSeconds: 0,
    frames: 0,
    wallMs: 0,
  };
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly writes = new Map<string, string>();
  /** kind → patch 工具名；每个 create 工具最多一个 patch 通道。 */
  private readonly patches = new Map<string, string>();

  register(def: ToolDefinition): void {
    validateToolContract(def);
    if (this.tools.has(def.name)) {
      throw toolError({
        code: "TOOL_CONTRACT_INVALID",
        message: `工具重复注册：${def.name}`,
        path: `tools.${def.name}`,
        expected: "唯一工具名",
        actual: def.name,
        suggestion: "改名或移除重复定义",
        nextActions: ["检查 createPhase1Registry"],
      });
    }
    for (const write of def.sideEffects.writes) {
      const owner = this.writes.get(write);
      if (def.patchOf !== undefined) {
        if (owner !== def.patchOf) {
          throw toolError({
            code: "TOOL_CONTRACT_INVALID",
            message: `patch 工具 ${def.name} 声明的 patchOf=${def.patchOf} 不是 ${write} 的 create 写入者`,
            path: `tools.${def.name}.patchOf`,
            expected: `patchOf=${owner ?? "<未注册的 create 工具>"}`,
            actual: def.patchOf,
            suggestion: "先注册 create 工具，并让 patchOf 指向它",
            nextActions: ["检查 registry"],
          });
        }
        const existingPatch = this.patches.get(write);
        if (existingPatch) {
          throw toolError({
            code: "TOOL_CONTRACT_INVALID",
            message: `artifact ${write} 已有 patch 工具：${existingPatch}`,
            path: `tools.${def.name}.patchOf`,
            expected: "每个 artifact 最多 1 个 patch 工具",
            actual: `${existingPatch} 与 ${def.name}`,
            suggestion: "合并 patch 工具",
            nextActions: ["检查 registry"],
          });
        }
        this.patches.set(write, def.name);
        continue;
      }
      if (owner) {
        throw toolError({
          code: "TOOL_CONTRACT_INVALID",
          message: `artifact ${write} 有两个写入者：${owner} / ${def.name}`,
          path: `tools.${def.name}.sideEffects.writes`,
          expected: "一个 artifact 只有一个 create 写入者",
          actual: `${owner} 与 ${def.name}`,
          suggestion: "合并工具或改用不同 artifact kind",
          nextActions: ["检查 registry"],
        });
      }
      if (this.patches.has(write)) {
        throw toolError({
          code: "TOOL_CONTRACT_INVALID",
          message: `artifact ${write} 的 patch 工具先于 create 工具注册`,
          path: `tools.${def.name}.sideEffects.writes`,
          expected: "先注册 create 工具",
          actual: this.patches.get(write) ?? "",
          suggestion: "调整注册顺序",
          nextActions: ["检查 registry"],
        });
      }
      this.writes.set(write, def.name);
    }
    this.tools.set(def.name, def);
  }

  registerAll(defs: ToolDefinition[]): void {
    for (const def of defs) this.register(def);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  catalog(): ToolCatalogEntry[] {
    return this.list().map((def) => ({
      name: def.name,
      category: def.category,
      description: def.description,
      writes: [...def.sideEffects.writes],
      enabled: def.enabled !== false,
    }));
  }

  /** 校验输入与前置条件；不执行，也不扣预算。 */
  async prepare(name: string, rawInput: unknown, ctx: ToolContext): Promise<PreparedToolCall> {
    const def = this.tools.get(name);
    if (!def) {
      throw toolError({
        code: "TOOL_NOT_FOUND",
        message: `未注册的工具：${name}`,
        path: "decision.tool",
        expected: "registry 中的工具名",
        actual: name,
        suggestion: "用 project.get_state 的 capabilities 选择工具",
        nextActions: ["project.get_state"],
      });
    }
    if (def.enabled === false) {
      throw toolError({
        code: "TOOL_DISABLED",
        message: `工具 ${name} 在 M1 未启用`,
        path: `tools.${name}`,
        expected: "enabled=true",
        actual: "disabled",
        suggestion: "改用 M1 已启用工具",
        nextActions: ["project.get_state"],
      });
    }

    const parsed = def.inputSchema.safeParse(rawInput);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("；");
      throw toolError({
        code: "INPUT_SCHEMA_INVALID",
        message: `工具 ${name} 入参不合法：${issues}`,
        path: "decision.input",
        expected: "符合 inputSchema",
        actual: issues,
        suggestion: "按 schema 修正入参",
        nextActions: ["重新规划", "重试同一工具"],
      });
    }

    const ownership = checkToolOwnership(name, ctx.run.activeSkills.keys());
    if (!ownership.ok) {
      const required = ownership.owners.map((id) => `${id}(${SUB_AGENTS[id].skill})`).join(" / ");
      throw toolError({
        code: "SUBAGENT_OWNERSHIP_DENIED",
        message: `工具 ${name} 属于子 Agent ${required}，当前已加载 Skill：${ownership.activeSkills.join(", ") || "无"}`,
        path: `tools.${name}.subAgent`,
        expected: `先加载 ${ownership.owners.map((id) => SUB_AGENTS[id].skill).join(" / ")} 或 ${SUB_AGENT_UMBRELLA_SKILL}`,
        actual: ownership.activeSkills.join(", ") || "无",
        suggestion: "先 skill.load 对应子 Agent，再调用其工具",
        nextActions: ownership.owners.map((id) => `skill.load ${SUB_AGENTS[id].skill}`),
      });
    }

    for (const precondition of def.preconditions) {
      try {
        await precondition.check(parsed.data, ctx);      } catch (error) {
        if (isToolError(error)) throw error;
        throw toolError({
          code: "PRECONDITION_FAILED",
          message: `前置条件 ${precondition.id} 失败：${error instanceof Error ? error.message : String(error)}`,
          path: `tools.${name}.preconditions`,
          expected: precondition.description,
          actual: error instanceof Error ? error.message : String(error),
          suggestion: "先满足前置条件",
          nextActions: [precondition.description],
        });
      }
    }

    if (def.permissions.requiresConfirmation && !ctx.run.confirmedActions.has(name)) {
      throw toolError({
        code: "PERMISSION_DENIED",
        message: `工具 ${name} 需要用户确认`,
        path: "run.permissions",
        expected: `confirmedActions 包含 ${name}`,
        actual: "未确认",
        suggestion: "先 ask_user 取得确认",
        nextActions: ["ask_user"],
      });
    }

    const inputHash = hashValue(parsed.data);
    let idempotencyKey: string | null = null;
    if (def.idempotency.strategy === "content-hash" && def.idempotency.key) {
      try {
        idempotencyKey = `${name}:${def.idempotency.key(parsed.data as never, ctx)}`;
      } catch {
        idempotencyKey = `${name}:${inputHash}`;
      }
    }

    return { def, input: parsed.data, inputHash, idempotencyKey };
  }

  isCached(prepared: PreparedToolCall, ctx: ToolContext): ToolResult | null {
    if (!prepared.idempotencyKey) return null;
    return ctx.run.idempotency.get(prepared.idempotencyKey) ?? null;
  }

  /** 执行已 prepare 的调用；所有异常都映射成统一 8 字段错误。 */
  async executePrepared(prepared: PreparedToolCall, ctx: ToolContext): Promise<ToolOutcome> {
    const cached = this.isCached(prepared, ctx);
    if (cached) {
      return {
        ...cached,
        metrics: { ...cached.metrics, cached: true },
        warnings: [...(cached.warnings ?? []), "idempotent replay：同一幂等键未重复执行"],
      };
    }

    const { def } = prepared;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            toolError({
              code: "TIMEOUT",
              message: `工具 ${def.name} 超过硬超时 ${def.timeout.hardMs}ms`,
              path: `tools.${def.name}.timeout`,
              expected: `<= ${def.timeout.hardMs}ms`,
              actual: "超时",
              retryable: true,
              suggestion: "重试或缩小输入范围",
              nextActions: ["重试同一工具", "降级到更小切片"],
            }),
          );
        }, def.timeout.hardMs);
        if (typeof timer.unref === "function") timer.unref();
      });

      const outcome = await Promise.race([
        def.execute(prepared.input, {
          ...ctx,
          toolCallId: ctx.toolCallId,
        }),
        timeout,
      ]);
      const result = normalizeSuccess(def, outcome, ctx.toolCallId);

      if (result.data !== undefined) {
        const output = def.outputSchema.safeParse(result.data);
        if (!output.success) {
          const issues = output.error.issues
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("；");
          throw toolError({
            code: "OUTPUT_SCHEMA_INVALID",
            message: `工具 ${def.name} 输出不合法：${issues}`,
            path: `tools.${def.name}.outputSchema`,
            expected: "符合 outputSchema",
            actual: issues,
            retryable: true,
            suggestion: "重试一次；仍失败按工具缺陷记录",
            nextActions: ["重试同一工具", "记录工具缺陷"],
          });
        }
      }

      if (prepared.idempotencyKey) {
        ctx.run.idempotency.set(prepared.idempotencyKey, result);
      }
      return result;
    } catch (error) {
      return toToolFailure(error).toJSON();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async execute(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolOutcome> {
    try {
      const prepared = await this.prepare(name, rawInput, ctx);
      return await this.executePrepared(prepared, ctx);
    } catch (error) {
      return toToolFailure(error).toJSON();
    }
  }
}

function normalizeSuccess(
  def: ToolDefinition,
  outcome: ToolSuccess,
  toolCallId: string,
): ToolResult {
  return {
    ok: true,
    tool: def.name,
    toolCallId,
    summary: outcome.summary,
    ...(outcome.data !== undefined ? { data: outcome.data } : {}),
    artifacts: outcome.artifacts ?? [],
    issues: outcome.issues ?? [],
    metrics: outcome.metrics ?? {},
    nextActions: outcome.nextActions ?? [],
    ...(outcome.warnings ? { warnings: outcome.warnings } : {}),
    ...(outcome.acceptedWithWarnings !== undefined
      ? { acceptedWithWarnings: outcome.acceptedWithWarnings }
      : {}),
  };
}

function hashValue(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export type { ToolFailure };
