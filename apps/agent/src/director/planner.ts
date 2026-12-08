/**
 * Director planner：决定“下一轮调哪个工具”。
 *
 * 生产实现走 ChatModel；测试用 ScriptedPlanner，把录制好的决策按顺序放回，
 * 但观察、registry 校验、Gate、预算与 trace 全部走生产代码。
 */

import { z } from "zod";
import { callStructured } from "../llm/structured.js";
import type { ChatModel } from "../llm/provider.js";
import type { Ledger } from "../ledger/ledger.js";
import { DIRECTOR_SYSTEM_PROMPT, buildDecisionMessages } from "./prompt.js";
import type {
  DirectorPlanner,
  PlannerDecision,
  PlannerInput,
} from "./types.js";

export const DirectorDecisionSchema = z.strictObject({
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default({}),
  rationale: z.string().max(500).optional(),
});

export type ScriptedStep =
  | PlannerDecision
  | null
  | ((input: PlannerInput) => PlannerDecision | null);

/** 录制式 planner：每个 decide 消费一个 step。 */
export class ScriptedPlanner implements DirectorPlanner {
  readonly id = "scripted";
  readonly observations: PlannerInput[] = [];
  readonly decisions: PlannerDecision[] = [];
  private readonly steps: ScriptedStep[];

  constructor(steps: ScriptedStep[]) {
    this.steps = [...steps];
  }

  decide(input: PlannerInput): PlannerDecision | null {
    this.observations.push(input);
    const step = this.steps.shift();
    if (!step) return null;
    const decision = typeof step === "function" ? step(input) : step;
    if (decision) this.decisions.push(decision);
    return decision;
  }

  get remaining(): number {
    return this.steps.length;
  }
}

export interface LlmDirectorPlannerOptions {
  model: ChatModel;
  ledger?: Ledger;
  threadId?: string;
  system?: string;
  maxCatalogChars?: number;
}

/** 生产 planner：每轮一次 LLM 调用；工具清单由 registry 注入。 */
export class LlmDirectorPlanner implements DirectorPlanner {
  readonly id: string;
  private readonly options: LlmDirectorPlannerOptions;

  constructor(options: LlmDirectorPlannerOptions) {
    this.options = options;
    this.id = `llm:${options.model.id}`;
  }

  async decide(input: PlannerInput): Promise<PlannerDecision | null> {
    const maxChars = this.options.maxCatalogChars ?? 12_000;
    const observationJson = clip(JSON.stringify(input.observation), maxChars);
    const catalog = input.tools.map((tool) => ({
      name: tool.name,
      category: tool.category,
      description: tool.description,
      writes: tool.writes,
    }));
    const catalogJson = clip(JSON.stringify(catalog), maxChars);
    const skillsJson = JSON.stringify(input.skills);
    const planJson = JSON.stringify(input.plan?.todos ?? []);
    const memoryJson = clip(JSON.stringify(input.memory ?? []), maxChars);

    if (this.options.ledger) {
      const result = await callStructured({
        model: this.options.model,
        ledger: this.options.ledger,
        threadId: this.options.threadId ?? "director",
        node: "director",
        round: input.loopIndex,
        budget: { max: 10_000, used: 0 },
        system: this.options.system ?? DIRECTOR_SYSTEM_PROMPT,
        messages: buildDecisionMessages(observationJson, catalogJson, skillsJson, planJson, memoryJson),
        schema: DirectorDecisionSchema,
        schemaName: "DirectorDecision",
        temperature: 0.2,
      });
      return {
        tool: result.data.tool,
        input: result.data.input as Record<string, unknown>,
        ...(result.data.rationale ? { rationale: result.data.rationale } : {}),
        metrics: { llmCalls: 1 },
      };
    }

    const result = await this.options.model.complete({
      system: this.options.system ?? DIRECTOR_SYSTEM_PROMPT,
      messages: buildDecisionMessages(observationJson, catalogJson, skillsJson, planJson, memoryJson),
      schema: DirectorDecisionSchema,
      schemaName: "DirectorDecision",
      temperature: 0.2,
    });
    return {
      tool: result.data.tool,
      input: result.data.input as Record<string, unknown>,
      ...(result.data.rationale ? { rationale: result.data.rationale } : {}),
      metrics: { llmCalls: 1 },
    };
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
