import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentDeps } from "../deps.js";
import { replayGoldenTask, type GoldenTask } from "./golden.js";
import { SkillRegistry } from "./skills.js";
import type { DirectorLimits, DirectorPorts } from "./types.js";

/**
 * Skill A/B（Phase 3-4）。
 *
 * 同一个 golden task 集在两个 skill 变体下各回放一次，比较：
 * - 通过率（golden 指纹是否一致）；
 * - 步数 / 工具调用 / LLM 调用；
 * - LLM tokens 与 skill 上下文 tokens（成本代理指标）。
 *
 * 变体 = baseline skills 目录 + 覆盖文件；`null` 表示删除该 skill。
 * 全程离线、确定性，不调模型。
 */

export interface SkillVariantSpec {
  id: string;
  description?: string;
  /** skill 文件名（不含 .md）→ 新内容；null 表示删除。 */
  overrides?: Record<string, string | null>;
}

export interface MaterializedSkillVariant {
  id: string;
  description?: string;
  dir: string;
}

const VARIANT_ID = /^[a-z0-9-]+$/u;

export function materializeSkillVariants(
  baselineDir: string,
  specs: readonly SkillVariantSpec[],
  destRoot: string,
): MaterializedSkillVariant[] {
  if (specs.length < 2) {
    throw new Error("Skill A/B 至少需要 2 个变体");
  }
  const seen = new Set<string>();
  const variants: MaterializedSkillVariant[] = [];
  for (const spec of specs) {
    if (!VARIANT_ID.test(spec.id)) {
      throw new Error(`非法变体 id：${spec.id}（只允许小写字母、数字、连字符）`);
    }
    if (seen.has(spec.id)) {
      throw new Error(`变体 id 重复：${spec.id}`);
    }
    seen.add(spec.id);

    const dir = path.join(destRoot, spec.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    if (existsSync(baselineDir)) {
      cpSync(baselineDir, dir, { recursive: true });
    }
    for (const [name, content] of Object.entries(spec.overrides ?? {})) {
      if (!/^[a-z0-9-]+$/u.test(name)) {
        throw new Error(`非法 skill 名：${name}`);
      }
      const file = path.join(dir, `${name}.md`);
      if (content === null) {
        rmSync(file, { force: true });
        continue;
      }
      writeFileSync(file, content, "utf8");
    }
    variants.push({
      id: spec.id,
      ...(spec.description ? { description: spec.description } : {}),
      dir,
    });
  }
  return variants;
}

export interface SkillABOptions {
  variants: readonly MaterializedSkillVariant[];
  tasks: readonly GoldenTask[];
  deps: AgentDeps;
  /** 每个 (variant, task) 使用独立子目录，避免 artifact 串味。 */
  storeRoot: string;
  ports?: DirectorPorts;
  limits?: Partial<DirectorLimits>;
  now?: () => number;
}

export interface SkillABSkill {
  name: string;
  version: string;
  tokens: number;
}

export interface SkillABFailure {
  taskId: string;
  diffs: string[];
}

export interface SkillABVariantReport {
  id: string;
  description?: string;
  taskCount: number;
  passed: number;
  failed: number;
  /** passed / taskCount；0 任务时为 0。 */
  passRate: number;
  steps: number;
  toolCalls: number;
  llmCalls: number;
  llmTokens: number;
  /** 所有 skill 一次性加载的上下文 token 总和（成本代理）。 */
  skillTokens: number;
  skills: SkillABSkill[];
  /** 变体内无法解析的 skill；不阻断其它 task 回放。 */
  skillErrors: string[];
  failures: SkillABFailure[];
}

export interface SkillABReport {
  variants: SkillABVariantReport[];
  winner: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeDirName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, "_");
}

async function summarizeSkills(
  dir: string,
): Promise<{ skills: SkillABSkill[]; errors: string[]; tokens: number }> {
  const registry = new SkillRegistry({ dir });
  const skills: SkillABSkill[] = [];
  const errors: string[] = [];
  let entries;
  try {
    entries = await registry.list();
  } catch (error) {
    return { skills, errors: [`skill.list: ${messageOf(error)}`], tokens: 0 };
  }
  for (const entry of entries) {
    try {
      const loaded = await registry.load(entry.name);
      skills.push({
        name: entry.name,
        version: loaded.meta.version,
        tokens: loaded.tokensEstimate,
      });
    } catch (error) {
      errors.push(`${entry.name}: ${messageOf(error)}`);
    }
  }
  const tokens = skills.reduce((sum, skill) => sum + skill.tokens, 0);
  return { skills, errors, tokens };
}

/** 排序：通过率优先，其次步数、LLM tokens、skill tokens；稳定按 id。 */
export function rankSkillABVariants(reports: readonly SkillABVariantReport[]): string[] {
  return [...reports]
    .sort((left, right) => {
      if (right.passRate !== left.passRate) return right.passRate - left.passRate;
      if (left.steps !== right.steps) return left.steps - right.steps;
      if (left.llmTokens !== right.llmTokens) return left.llmTokens - right.llmTokens;
      if (left.skillTokens !== right.skillTokens) return left.skillTokens - right.skillTokens;
      return left.id.localeCompare(right.id);
    })
    .map((report) => report.id);
}

async function runVariant(
  variant: MaterializedSkillVariant,
  options: SkillABOptions,
): Promise<SkillABVariantReport> {
  const summary = await summarizeSkills(variant.dir);
  let passed = 0;
  let steps = 0;
  let toolCalls = 0;
  let llmCalls = 0;
  let llmTokens = 0;
  const failures: SkillABFailure[] = [];

  for (const task of options.tasks) {
    const replay = await replayGoldenTask(task, {
      deps: options.deps,
      storeRoot: path.join(options.storeRoot, safeDirName(variant.id), safeDirName(task.id)),
      skillsDir: variant.dir,
      ...(options.ports ? { ports: options.ports } : {}),
      ...(options.limits ? { limits: options.limits } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
    steps += replay.result.budget.steps;
    toolCalls += replay.result.budget.toolCalls;
    llmCalls += replay.result.budget.llmCalls;
    for (const event of replay.result.trace) {
      llmTokens += event.cost.llmTokens;
    }
    if (replay.ok) {
      passed += 1;
    } else {
      failures.push({ taskId: task.id, diffs: replay.diffs });
    }
  }

  const taskCount = options.tasks.length;
  return {
    id: variant.id,
    ...(variant.description ? { description: variant.description } : {}),
    taskCount,
    passed,
    failed: taskCount - passed,
    passRate: taskCount === 0 ? 0 : passed / taskCount,
    steps,
    toolCalls,
    llmCalls,
    llmTokens,
    skillTokens: summary.tokens,
    skills: summary.skills,
    skillErrors: summary.errors,
    failures,
  };
}

export async function runSkillAB(options: SkillABOptions): Promise<SkillABReport> {
  if (options.variants.length < 2) {
    throw new Error("Skill A/B 至少需要 2 个变体");
  }
  const variants: SkillABVariantReport[] = [];
  for (const variant of options.variants) {
    variants.push(await runVariant(variant, options));
  }
  const ranked = rankSkillABVariants(variants);
  return { variants, winner: ranked[0]! };
}

/** 便于日志/CI 打印的一行摘要。 */
export function formatSkillABReport(report: SkillABReport): string {
  return report.variants
    .map((variant) => {
      const mark = variant.id === report.winner ? "*" : " ";
      const rate = `${Math.round(variant.passRate * 100)}%`;
      return `${mark} ${variant.id}: pass=${variant.passed}/${variant.taskCount} (${rate}) steps=${variant.steps} llmTokens=${variant.llmTokens} skillTokens=${variant.skillTokens}`;
    })
    .join("\n");
}
