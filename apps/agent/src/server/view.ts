/**
 * 内部 thread / timed Spec → 前端只读视图。
 *
 * 这一层是唯一把 node 名映射成 stage 的地方；spec 的 recipe 也在这一层补
 * renderRecipe / degraded，前端不再自己算。
 */

import { m1RenderRecipe } from "@video/render/m1-demo";
import type { VideoSpec } from "@video/spec";
import type { Brief, Outline } from "../schemas.js";
import type { ThreadRecord } from "./store.js";
import type {
  ChatMessageView,
  MeView,
  MessageUsageView,
  ProjectSummaryView,
  StageId,
  ThreadSnapshotView,
  UsageEventView,
  VideoSpecView,
} from "./types.js";

export const STAGE_BY_NODE: Record<string, StageId> = {
  intake: "understand",
  understand: "understand",
  outline: "outline",
  script: "script",
  shots: "shots",
  verify: "review",
  critique: "review",
  fix: "fix",
};

export function stageOfNode(node: string): StageId {
  return STAGE_BY_NODE[node] ?? "understand";
}

export function toSpecView(spec: VideoSpec, render?: ThreadRecord["render"], threadId?: string): VideoSpecView {
  const chapter = spec.chapters[0]!;
  const view: VideoSpecView = {
    id: spec.id,
    revision: spec.revision,
    status: render ? "rendered" : "timed",
    title: spec.title ?? chapter.title,
    size: spec.size,
    sampleRate: chapter.measurement.asset.sampleRate,
    theme: {
      palette: spec.theme.palette,
      font: spec.theme.font,
      caption: {
        maxCharsPerLine: spec.theme.caption.maxCharsPerLine,
        maxLines: spec.theme.caption.maxLines,
        safeBottomPx: spec.theme.caption.safeBottomPx,
        style: spec.theme.caption.style,
      },
    },
    chapters: spec.chapters.map((item) => ({
      id: item.id,
      title: item.title,
      narration: item.script.text,
      segments: item.script.segments.map((segment) => ({
        id: segment.id,
        text: segment.text,
        startSample: segment.startSample,
        endSample: segment.endSample,
      })),
      words: item.measurement.words.map((word) => ({
        t: word.t,
        segId: word.segId,
        startSample: word.startSample,
        endSample: word.endSample,
      })),
      shots: item.shots.map((shot) => {
        const renderRecipe = m1RenderRecipe(shot.recipe);
        return {
          id: shot.id,
          fromWord: shot.fromWord,
          toWord: shot.toWord,
          recipe: shot.recipe,
          title: shot.title ?? item.title,
          ...(shot.kicker ? { kicker: shot.kicker } : {}),
          ...(shot.bullets ? { bullets: shot.bullets } : {}),
          startFrame: shot.startFrame,
          durationInFrames: shot.durationInFrames,
          renderRecipe,
          degraded: shot.scene ? false : renderRecipe !== shot.recipe,
          ...(shot.scene ? { scene: shot.scene } : {}),
        };
      }),
    })),
  };
  if (threadId && chapter.measurement.asset.uri) {
    view.audioUrl = `/threads/${encodeURIComponent(threadId)}/audio`;
  }
  if (render) {
    view.preview = {
      src: `/media/${encodeURIComponent(render.threadId)}/final.mp4`,
      width: render.width,
      height: render.height,
    };
  }
  return view;
}

export function toSnapshot(thread: ThreadRecord): ThreadSnapshotView {
  const spec = thread.spec ? toSpecView(thread.spec, thread.render, thread.id) : null;
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    messages: thread.messages as ChatMessageView[],
    brief: (thread.brief as Brief | null) ?? null,
    outline: (thread.outline as Outline | null) ?? null,
    spec,
    issues: thread.issues,
    critique: thread.critique,
    estimates: thread.estimates,
    renderProgress: thread.renderProgress,
    savedAt: thread.updatedAt,
    trace: thread.trace ?? [],
    ...(thread.render
      ? {
          render: {
            downloadUrl: `/threads/${encodeURIComponent(thread.id)}/download`,
            coverUrl: `/threads/${encodeURIComponent(thread.id)}/cover`,
            srtUrl: `/threads/${encodeURIComponent(thread.id)}/srt`,
            publishUrl: `/threads/${encodeURIComponent(thread.id)}/publish`,
            width: thread.render.width,
            height: thread.render.height,
            fps: thread.render.fps,
          },
        }
      : {}),
    ...(thread.lastError ? { lastError: thread.lastError } : {}),
  };
}

export function toUsageView(
  event: {
    id: string;
    threadId: string;
    node: string;
    model: string;
    tokensIn: number;
    tokensOut: number;
    credits: number;
    balanceAfter: number;
    reason: "llm" | "platform" | "refund" | "grant";
    createdAt: number;
  },
): UsageEventView {
  return {
    id: event.id,
    threadId: event.threadId,
    stage: stageOfNode(event.node),
    model: event.model,
    tokensIn: event.tokensIn,
    tokensOut: event.tokensOut,
    credits: event.credits,
    balanceAfter: event.balanceAfter,
    reason: event.reason,
    createdAt: event.createdAt,
  };
}

export function messageUsage(
  events: readonly { tokensIn: number; tokensOut: number; credits: number }[],
): MessageUsageView {
  return {
    tokensIn: events.reduce((sum, event) => sum + event.tokensIn, 0),
    tokensOut: events.reduce((sum, event) => sum + event.tokensOut, 0),
    credits: Math.round(events.reduce((sum, event) => sum + event.credits, 0) * 10_000) / 10_000,
  };
}

export function toProject(thread: ThreadRecord): ProjectSummaryView {
  const spec = thread.spec;
  const chapter = spec?.chapters[0];
  return {
    id: `pr_${thread.id.replace(/^th_/u, "")}`,
    threadId: thread.id,
    title: thread.title,
    status: thread.status === "done" ? "已完成" : thread.status === "rendering" ? "渲染中" : "草稿",
    shots: chapter?.shots.length ?? 0,
    durationSec: chapter
      ? Math.round(chapter.measurement.asset.durationSamples / chapter.measurement.asset.sampleRate)
      : 0,
    updatedAt: thread.updatedAt,
    ratio: spec && spec.size.width > spec.size.height ? "16:9" : "9:16",
    poster: {
      kicker: "M1",
      title: chapter?.title ?? thread.title,
      palette: spec?.theme.palette ?? ["#0E1116", "#F5F7FA", "#FFB020"],
    },
  };
}

export function meView(credits: number, lowWaterMark: number): MeView {
  return {
    id: "u_local",
    name: "本地创作者",
    plan: "M1 本机",
    credits,
    lowWaterMark,
  };
}
