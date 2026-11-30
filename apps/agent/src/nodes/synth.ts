/**
 * synth：只对 dirtySegments 调 TtsTool；PCM 进 deps 缓存，不写 checkpoint。
 */

import { BudgetExceededError, assertTtsCallsAllowed } from "../budgets.js";
import type { AgentDeps } from "../deps.js";
import { pcmCacheKey } from "../spec/draft.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

export function createSynthNode(deps: AgentDeps) {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft) return abort("SYNTH_INPUT_MISSING", "synth 需要 split 产出的 specDraft");

    const dirtyIds = state.dirtySegments ?? draft.chapter.splitSegments.map((segment) => segment.id);
    if (dirtyIds.length === 0) return { dirtySegments: [] };

    const dirtySet = new Set(dirtyIds);
    const segmentsToSynth = draft.chapter.splitSegments.filter((segment) =>
      dirtySet.has(segment.id),
    );
    if (segmentsToSynth.length !== dirtyIds.length) {
      return abort("SYNTH_DIRTY_UNKNOWN", "dirtySegments 里包含不存在的段 id");
    }

    try {
      assertTtsCallsAllowed(state.budget.ttsCalls, segmentsToSynth.length);
    } catch (error) {
      return abort(
        error instanceof BudgetExceededError ? "MAX_TTS_CALLS" : "SYNTH_FAILED",
        errorMessage(error),
      );
    }

    let result;
    try {
      result = await deps.tools.tts.synthesize({
        segments: segmentsToSynth.map((segment) => ({
          id: segment.id,
          text: segment.text,
          pauseKind: segment.pauseKind,
        })),
        voice: draft.voice,
        sampleRate: draft.sampleRate,
      });
    } catch (error) {
      return abort("SYNTH_FAILED", errorMessage(error));
    }

    if (result.sampleRate !== draft.sampleRate) {
      return abort(
        "SYNTH_SAMPLE_RATE_MISMATCH",
        `synth 返回 ${result.sampleRate}，期待 ${draft.sampleRate}`,
      );
    }

    const returnedIds = new Set(result.segments.map((segment) => segment.id));
    if (returnedIds.size !== result.segments.length) {
      return abort("SYNTH_DUPLICATE_SEGMENT", "TtsSynthesizeResult.segments 有重复 id");
    }
    for (const segment of segmentsToSynth) {
      if (!returnedIds.has(segment.id)) {
        return abort("SYNTH_INCOMPLETE", `TTS 没有返回段 ${segment.id}`);
      }
    }
    if (returnedIds.size !== segmentsToSynth.length) {
      return abort("SYNTH_EXTRA_SEGMENT", "TTS 返回了未请求的段");
    }

    const next = structuredClone(draft);
    for (const segment of result.segments) {
      if (!(segment.samples instanceof Int16Array) || segment.samples.length === 0) {
        return abort("SYNTH_EMPTY_AUDIO", `段 ${segment.id} 的 PCM 为空`);
      }
      deps.pcmCache.set(pcmCacheKey(draft.id, segment.id), segment.samples);
      next.segmentWavPaths[segment.id] = segment.wavPath;
    }

    return {
      specDraft: next,
      dirtySegments: [],
      budget: {
        ...state.budget,
        ttsCalls: state.budget.ttsCalls + segmentsToSynth.length,
      },
    };
  };
}
