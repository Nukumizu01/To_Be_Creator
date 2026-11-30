/**
 * resolve：锚点 → 帧。唯一实现是 @video/spec 的 resolveChapterShots。
 */

import { resolveChapterShots } from "@video/spec";
import type { AgentDeps } from "../deps.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort } from "./shared.js";

export function createResolveNode(_deps: AgentDeps) {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft) return abort("RESOLVE_INPUT_MISSING", "resolve 需要 specDraft");
    if (!draft.chapter.segments || !draft.chapter.measurement || !draft.chapter.shots) {
      return abort("RESOLVE_INPUT_INCOMPLETE", "resolve 需要 segments/measurement/shots");
    }

    const chapter = {
      id: draft.chapter.id,
      title: draft.chapter.title,
      script: {
        text: draft.chapter.text,
        segments: draft.chapter.segments,
      },
      voice: draft.voice,
      measurement: draft.chapter.measurement,
      shots: draft.chapter.shots,
    };

    const resolved = resolveChapterShots(chapter, draft.size.fps);
    if (!resolved.ok) {
      return abort("RESOLVE_FAILED", JSON.stringify(resolved.issues));
    }

    const next = structuredClone(draft);
    next.chapter.shots = resolved.shots;

    return {
      specDraft: next,
      specStatus: "draft",
    };
  };
}
