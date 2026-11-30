/**
 * concat：@video/tts 拼接记账 → 恒等式 1 → 写整轨 wav。
 */

import { join } from "node:path";
import { assetKey, concatSegments, sumSegmentSamples } from "@video/tts";
import type { AgentDeps } from "../deps.js";
import { writeWav } from "../lib/wav.js";
import { pcmCacheKey } from "../spec/draft.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

export function createConcatNode(deps: AgentDeps) {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    const draft = state.specDraft;
    if (!draft) return abort("CONCAT_INPUT_MISSING", "concat 需要 specDraft");

    const inputs = [];
    for (const segment of draft.chapter.splitSegments) {
      const samples = deps.pcmCache.get(pcmCacheKey(draft.id, segment.id));
      if (!samples) {
        return abort("CONCAT_PCM_MISSING", `缺少段 ${segment.id} 的 PCM，synth 未完成`);
      }
      inputs.push({
        text: segment.text,
        pauseKind: segment.pauseKind,
        samples,
      });
    }

    let result;
    try {
      result = concatSegments(inputs, { sampleRate: draft.sampleRate });
    } catch (error) {
      return abort("CONCAT_FAILED", errorMessage(error));
    }

    // 恒等式 1 的独立复核（concatSegments 内部已算一次）。
    if (
      sumSegmentSamples(result.segments) !== result.durationSamples ||
      result.pcm.length !== result.durationSamples
    ) {
      return abort(
        "CONCAT_IDENTITY_FAILED",
        `Σ段=${sumSegmentSamples(result.segments)} duration=${result.durationSamples} pcm=${result.pcm.length}`,
      );
    }

    let assetId: string;
    let wavPath: string;
    try {
      assetId = assetKey(result.pcm, { sampleRate: draft.sampleRate });
      wavPath = join(deps.assetDir, `${draft.id}-${assetId.slice(7, 19)}.wav`);
      writeWav(wavPath, result.pcm, draft.sampleRate);
    } catch (error) {
      return abort("CONCAT_WAV_WRITE_FAILED", errorMessage(error));
    }

    const next = structuredClone(draft);
    next.chapter.segments = result.segments;
    next.chapter.measurement = {
      asset: {
        id: assetId,
        uri: wavPath,
        mimeType: "audio/wav",
        sampleRate: draft.sampleRate,
        channels: 1,
        durationSamples: result.durationSamples,
      },
      words: [],
    };
    next.wavPath = wavPath;

    return {
      specDraft: next,
      segmentCount: result.segments.length,
      specStatus: "draft",
    };
  };
}
