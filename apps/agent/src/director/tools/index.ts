/**
 * Phase 1 工具集：读 / 写 / compute / interact。
 *
 * M1 生成链路有两套注册表：
 * - legacy（默认）：`shots.plan` 一次产出旧分镜；
 * - beats（AGENT_GENERATION=beats）：beats / shotPlan / scenePlan 六个工具。
 *
 * 两套工具不会同时注册，保证 artifact 只有一种写入者。
 * task.run 只预留接口，不注册（M1 禁止子 Agent）。
 */

import { ToolRegistry } from "../registry.js";
import type { ProjectSnapshot } from "../types.js";
import { generationToolNames, resolveGenerationMode, type GenerationMode } from "../../generation/mode.js";
import { createComputeTools } from "./compute.js";
import { createGenerationTools } from "./generation.js";
import { createInteractTools } from "./interact.js";
import { createMemoryTools } from "./memory.js";
import { createReadTools, type ReadToolOptions } from "./read.js";
import { createSubAgentTools } from "./subagents.js";
import { createWriteTools } from "./write.js";

export interface CreatePhase1ToolsOptions extends ReadToolOptions {
  /** 省略时读 AGENT_GENERATION；默认 legacy。 */
  generation?: GenerationMode;
}

const READ_TOOL_NAMES = [
  "project.get_state",
  "artifact.get",
  "artifact.list",
  "spec.get",
  "report.get",
  "skill.load",
  "skill.list",
  "skill.read",
  "memory.read",
  "subagent.list",
] as const;

const TAIL_TOOL_NAMES = [
  "spec.resolve",
  "spec.validate",
  "render.storyboard",
  "verify.stills",
  "render.video",
  "verify.video",
  "plan.update",
  "ask_user",
  "memory.write",
  "finish",
] as const;

/** 默认（旧 shots fallback）的 23 个工具。 */
export const PHASE1_TOOL_NAMES = [
  ...READ_TOOL_NAMES,
  "brief.write",
  "outline.write",
  "script.write",
  "tts.synthesize",
  "align.run",
  "shots.plan",
  ...TAIL_TOOL_NAMES,
] as const;

/** beats 链路的工具名：替换 shots.plan 为三级生成六个工具。 */
export const BEATS_TOOL_NAMES = [
  ...READ_TOOL_NAMES,
  "brief.write",
  "outline.write",
  "script.write",
  "tts.synthesize",
  "align.run",
  "beats.write",
  "beats.patch",
  "shotPlan.write",
  "shotPlan.patch",
  "scenePlan.write",
  "scenePlan.patch",
  ...TAIL_TOOL_NAMES,
] as const;

export type Phase1ToolName = (typeof PHASE1_TOOL_NAMES)[number];
export type BeatsToolName = (typeof BEATS_TOOL_NAMES)[number];

export function phase1ToolNames(generation: GenerationMode = "legacy"): readonly string[] {
  return generation === "beats" ? BEATS_TOOL_NAMES : PHASE1_TOOL_NAMES;
}

export function createPhase1Registry(options: CreatePhase1ToolsOptions): ToolRegistry {
  const generation = options.generation ?? resolveGenerationMode();
  const registry = new ToolRegistry();
  registry.registerAll([
    ...createReadTools(options),
    ...createWriteTools(),
    ...(generation === "beats" ? createGenerationTools() : []),
    ...createComputeTools({ generation }),
    ...createInteractTools(),
    ...createMemoryTools(),
    ...createSubAgentTools(),
  ]);

  // 名称清单是契约的一部分：注册结果与 phase1ToolNames 必须一致。
  const expected = [...generationToolNames(generation)].filter((name) => name !== "shots.plan");
  const missing = expected.filter((name) => !registry.has(name));
  if (missing.length > 0) {
    throw new Error(`generation=${generation} 缺少工具：${missing.join(", ")}`);
  }

  return registry;
}

export type { ProjectSnapshot };
export { createReadTools, createWriteTools, createComputeTools, createInteractTools, createGenerationTools, createMemoryTools, createSubAgentTools };
