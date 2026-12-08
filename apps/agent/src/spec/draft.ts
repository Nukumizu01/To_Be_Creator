/**
 * Agent 中段的中间态。
 *
 * 这不是 VideoSpec：没有 status="draft" 的 VideoSpec。只有走完
 * split → synth → concat → align → shots → resolve → validate 之后，
 * validate 节点才会组装 timed VideoSpec 并交给 parseSpec。
 */

import type {
  AudioAsset,
  AudioPolicy,
  PauseKind,
  Segment,
  Shot,
  Size,
  Theme,
  VideoSpec,
  Voice,
  Word,
} from "@video/spec";
import { SCHEMA_VERSION } from "@video/spec";

export interface SplitSegmentWithId {
  id: string;
  text: string;
  pauseKind: PauseKind;
  pauseAfterMs: number;
}

export interface DraftMeasurement {
  asset: AudioAsset;
  words: Word[];
}

export interface SpecDraftChapter {
  id: "ch01";
  title: string;
  text: string;
  splitSegments: SplitSegmentWithId[];
  /** concat 产出的 spec Segment 账本；align 之前为 null。 */
  segments: Segment[] | null;
  /** concat 产出 asset，align 产出 words。 */
  measurement: DraftMeasurement | null;
  /** shots 节点产出锚点；resolve 后带帧。 */
  shots: Shot[] | null;
}

export interface SpecDraft {
  id: string;
  revision: number;
  title: string;
  size: Size;
  theme: Theme;
  audio: AudioPolicy;
  voice: Voice;
  sampleRate: number;
  chapter: SpecDraftChapter;
  wavPath: string | null;
  segmentWavPaths: Record<string, string>;
  droppedCues: string[];
}

export const DEFAULT_SAMPLE_RATE = 32_000;

export const DEFAULT_SIZE: Size = { width: 1080, height: 1920, fps: 30 };

export const DEFAULT_THEME: Theme = {
  palette: ["#0E1116", "#F5F7FA", "#FFB020"],
  font: "Noto Sans SC",
  caption: {
    maxCharsPerLine: 14,
    maxLines: 1,
    safeBottomPx: 240,
    style: "plain",
  },
  motion: "cine-slow",
};

export const DEFAULT_AUDIO: AudioPolicy = {
  bgm: null,
  targetLufs: -14,
};

export const DEFAULT_VOICE: Voice = {
  profileId: "vp_firefly",
  version: "2026-11-20",
  seed: 20261129,
};

export interface CreateSpecDraftInput {
  id: string;
  title: string;
  text: string;
  splitSegments: SplitSegmentWithId[];
  voice?: Voice;
  sampleRate?: number;
  revision?: number;
  /** 画幅；不传时 9:16。 */
  size?: Size;
}

/** 画幅 → 物理尺寸（1080p 档）。 */
export function sizeForRatio(ratio: "9:16" | "16:9" | "1:1"): Size {
  if (ratio === "16:9") return { width: 1920, height: 1080, fps: 30 };
  if (ratio === "1:1") return { width: 1080, height: 1080, fps: 30 };
  return { width: 1080, height: 1920, fps: 30 };
}

export function createSpecDraft(input: CreateSpecDraftInput): SpecDraft {
  return {
    id: input.id,
    revision: input.revision ?? 1,
    title: input.title,
    size: input.size ? { ...input.size } : { ...DEFAULT_SIZE },
    theme: structuredClone(DEFAULT_THEME),
    audio: structuredClone(DEFAULT_AUDIO),
    voice: input.voice ?? { ...DEFAULT_VOICE },
    sampleRate: input.sampleRate ?? DEFAULT_SAMPLE_RATE,
    chapter: {
      id: "ch01",
      title: input.title,
      text: input.text,
      splitSegments: input.splitSegments,
      segments: null,
      measurement: null,
      shots: null,
    },
    wavPath: null,
    segmentWavPaths: {},
    droppedCues: [],
  };
}

/** 只有 validate 节点调用；返回的对象必须再过 parseSpec。 */
export function buildVideoSpec(draft: SpecDraft): VideoSpec {
  const { segments, measurement, shots } = draft.chapter;
  if (!segments) throw new Error("buildVideoSpec: concat 尚未产出 segments");
  if (!measurement) throw new Error("buildVideoSpec: align 尚未产出 measurement");
  if (!shots || shots.length === 0) throw new Error("buildVideoSpec: shots 尚未产出");

  return {
    schemaVersion: SCHEMA_VERSION,
    id: draft.id,
    revision: draft.revision,
    status: "timed",
    title: draft.title,
    locale: "zh-CN",
    size: draft.size,
    theme: draft.theme,
    audio: draft.audio,
    chapters: [
      {
        id: draft.chapter.id,
        title: draft.chapter.title,
        script: { text: draft.chapter.text, segments },
        voice: draft.voice,
        measurement,
        shots,
      },
    ],
  };
}

export function pcmCacheKey(specId: string, segmentId: string): string {
  return `${specId}::${segmentId}`;
}
