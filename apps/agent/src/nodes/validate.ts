/**
 * validate：组装 timed VideoSpec 并过 parseSpec；失败 abort，不产出 spec。
 */

import { parseSpec, summarizeSpec, SpecValidationError } from "@video/spec";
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
    try {
      const candidate = buildVideoSpec(draft);
      spec = parseSpec(candidate);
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
    };
  };
}
