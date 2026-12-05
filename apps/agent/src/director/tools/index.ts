/**
 * Phase 1 工具集：读 / 写 / compute / interact。
 * task.run 只预留接口，不注册（M1 禁止子 Agent）。
 */

import { ToolRegistry } from "../registry.js";
import type { ProjectSnapshot } from "../types.js";
import { createComputeTools } from "./compute.js";
import { createInteractTools } from "./interact.js";
import { createReadTools, type ReadToolOptions } from "./read.js";
import { createWriteTools } from "./write.js";

export interface CreatePhase1ToolsOptions extends ReadToolOptions {}

export const PHASE1_TOOL_NAMES = [
  "project.get_state",
  "artifact.get",
  "artifact.list",
  "spec.get",
  "report.get",
  "skill.load",
  "skill.list",
  "skill.read",
  "brief.write",
  "outline.write",
  "script.write",
  "tts.synthesize",
  "align.run",
  "shots.plan",
  "spec.resolve",
  "spec.validate",
  "render.storyboard",
  "verify.stills",
  "render.video",
  "verify.video",
  "plan.update",
  "ask_user",
  "finish",
] as const;

export type Phase1ToolName = (typeof PHASE1_TOOL_NAMES)[number];

export function createPhase1Registry(options: CreatePhase1ToolsOptions): ToolRegistry {
  const registry = new ToolRegistry();
  registry.registerAll([
    ...createReadTools(options),
    ...createWriteTools(),
    ...createComputeTools(),
    ...createInteractTools(),
  ]);
  return registry;
}

export type { ProjectSnapshot };
export { createReadTools, createWriteTools, createComputeTools, createInteractTools };
