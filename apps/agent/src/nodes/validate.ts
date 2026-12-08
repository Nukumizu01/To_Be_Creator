/**
 * validate：组装 timed VideoSpec 并过 parseSpec；失败 abort，不产出 spec。
 */

import { parseSpec, summarizeSpec, SpecValidationError } from "@video/spec";
import { applyM1DemoSubstitution } from "@video/render/m1-demo";
import type { AgentDeps } from "../deps.js";
import { buildVideoSpec } from "../spec/draft.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

export function createValidateNode(deps: AgentDeps) {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft) return abort("VALIDATE_INPUT_MISSING", "validate 需要 specDraft");

    let spec;
    let m1Substitutions: string[] = [];
    try {
      const candidate = buildVideoSpec(draft);
      spec = parseSpec(candidate);
      if (deps.m1Demo) {
        const m1 = applyM1DemoSubstitution(spec);
        spec = parseSpec(m1.spec);
        m1Substitutions = m1.substitutions.map(
          (item) => `${item.chapterId}/${item.shotId}:${item.from}→${item.to}`,
        );
      }
    } catch (error) {
      const detail =
        error instanceof SpecValidationError
          ? JSON.stringify(error.issues)
          : errorMessage(error);
      return abort("SPEC_INVALID", detail);
    }

    deps.validatedSpecs.set(spec.id, spec);
    const summary = summarizeSpec(spec);

    return {
      specStatus: "timed",
      specRevision: spec.revision,
      specSummary: summary,
      segmentCount: summary.segments,
      wordCount: summary.words,
      shotCount: summary.shots,
      m1Substitutions,
    };
  };
}
