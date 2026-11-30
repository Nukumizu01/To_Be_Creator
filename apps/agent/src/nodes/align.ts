/**
 * align：整轨 wav + segments → words。
 *
 * partial / segmentsComplete=false 直接 abort，绝不把半份 words 写进 specDraft。
 */

import { WordSchema } from "@video/spec";
import { z } from "zod";
import type { AgentDeps } from "../deps.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

const WordListSchema = z.array(WordSchema).min(1);

export function createAlignNode(deps: AgentDeps) {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft) return abort("ALIGN_INPUT_MISSING", "align 需要 specDraft");
    if (!draft.chapter.segments || !draft.chapter.measurement || !draft.wavPath) {
      return abort("ALIGN_INPUT_INCOMPLETE", "align 需要 concat 产出的 segments/measurement/wavPath");
    }

    let result;
    try {
      result = await deps.tools.align.align({
        wavPath: draft.wavPath,
        sampleRate: draft.sampleRate,
        segments: draft.chapter.segments.map((segment) => ({
          id: segment.id,
          text: segment.text,
          startSample: segment.startSample,
          endSample: segment.endSample,
        })),
      });
    } catch (error) {
      return abort("ALIGN_FAILED", errorMessage(error));
    }

    if (!result.ok || result.partial || !result.checks.segmentsComplete) {
      return abort(
        "ALIGN_PARTIAL",
        `对齐不完整：partial=${result.partial} segmentsComplete=${result.checks.segmentsComplete} failed=${result.checks.failedSegments.join(",")}`,
      );
    }
    if (result.words.length === 0) {
      return abort("ALIGN_EMPTY", "对齐返回空 words");
    }
    if (result.sampleRate !== draft.sampleRate) {
      return abort(
        "ALIGN_SAMPLE_RATE_MISMATCH",
        `align 返回 ${result.sampleRate}，期待 ${draft.sampleRate}`,
      );
    }

    let words;
    try {
      words = WordListSchema.parse(result.words);
    } catch (error) {
      return abort("ALIGN_INVALID_WORDS", errorMessage(error));
    }

    const next = structuredClone(draft);
    next.chapter.measurement = {
      ...next.chapter.measurement!,
      words,
    };

    return {
      specDraft: next,
      wordCount: words.length,
      specStatus: "draft",
    };
  };
}
