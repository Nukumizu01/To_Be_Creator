/**
 * split：apps/agent 的 sections Script → 无损切句段（spec Segment 还没有采样点）。
 */

import { createHash } from "node:crypto";
import type { LangGraphRunnableConfig } from "@langchain/langgraph";
import { LIMITS } from "@video/spec";
import { assertLosslessSplit, formatSegmentId, splitText } from "@video/tts";
import type { AgentDeps } from "../deps.js";
import { createSpecDraft } from "../spec/draft.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage, getThreadId } from "./shared.js";

export function createSplitNode(deps: AgentDeps) {
  return async (
    state: AgentStateType,
    config?: LangGraphRunnableConfig,
  ): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.script) return abort("SPLIT_INPUT_MISSING", "split 需要 script 节点产出稿件");

    const text = state.script.text;
    let split;
    try {
      split = splitText(text);
      assertLosslessSplit(text, split);
    } catch (error) {
      return abort("SPLIT_NOT_LOSSLESS", errorMessage(error));
    }

    if (split.length === 0) return abort("SPLIT_EMPTY", "splitText 返回空段");
    if (split.length > LIMITS.maxSegments) {
      return abort(
        "SPLIT_TOO_MANY_SEGMENTS",
        `切句得到 ${split.length} 段，超过上限 ${LIMITS.maxSegments}`,
      );
    }

    const splitSegments = split.map((segment, index) => ({
      id: formatSegmentId(index + 1),
      text: segment.text,
      pauseKind: segment.pauseKind,
      pauseAfterMs: segment.pauseAfterMs,
    }));

    const specId = `sp_${createHash("sha256")
      .update(`${getThreadId(config)}::${text}`)
      .digest("hex")
      .slice(0, 12)}`;

    const draft = createSpecDraft({
      id: specId,
      title: state.script.title,
      text,
      splitSegments,
      voice: deps.voice,
      sampleRate: deps.sampleRate,
      ...(deps.size ? { size: deps.size } : {}),
    });

    return {
      specDraft: draft,
      specId,
      specRevision: 1,
      specStatus: "draft",
      dirtySegments: splitSegments.map((segment) => segment.id),
      segmentCount: splitSegments.length,
      droppedCues: [],
      shotWarnings: [],
    };
  };
}
