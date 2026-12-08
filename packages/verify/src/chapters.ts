/**
 * 章：评审侧没有 Spec，按固定 90s 切章（design §11：每章 60–120s）。
 * 任何 Issue 都带 chapterId，长视频的 issue 才能被「只改一章」的修复流程消费。
 */

import type { VideoSpec } from "@video/spec";

import type { Chapter, Shot } from "./types";
import type { CutPoint } from "./shots";

export interface ShotBuildOptions {
  durationMs: number;
  sampleFps: number;
  chapterMs?: number;
}

export function buildShots(cuts: readonly CutPoint[], options: ShotBuildOptions): Shot[] {
  const { durationMs, chapterMs = 90_000 } = options;
  const boundaries = [0, ...cuts.map((cut) => cut.timeMs).filter((time) => time > 0 && time < durationMs), durationMs];
  const shots: Shot[] = [];

  for (let i = 1; i < boundaries.length; i += 1) {
    const startMs = boundaries[i - 1] ?? 0;
    const endMs = boundaries[i] ?? durationMs;
    if (endMs <= startMs) continue;
    shots.push({
      id: `sh${String(shots.length + 1).padStart(3, "0")}`,
      chapterId: chapterIdAt(startMs, chapterMs),
      startMs,
      endMs,
      durationMs: endMs - startMs,
    });
  }
  return shots;
}

/**
 * 有 timed Spec 时，镜头边界以 Spec 为准。
 *
 * 像素切镜只适合外部参考片/无 Spec 的场景；对自己的成片再用像素反推，
 * 会把“两个暗色镜头切点不明显”误判成一个长镜，进而逼生成侧加 flash 骗机检。
 * 这里把投影层 `startFrame / durationInFrames` 直接换成毫秒窗口。
 */
export function buildShotsFromSpec(spec: VideoSpec): { shots: Shot[]; chapters: Chapter[] } {
  const fps = Math.max(1, spec.size.fps);
  const shots: Shot[] = [];
  const byChapter = new Map<string, Chapter>();
  /** 章内 startFrame 从 0 开始；成片是章节串接，评审要用绝对帧。 */
  let chapterOffsetFrames = 0;

  for (const chapter of spec.chapters) {
    const ordered = [...chapter.shots].sort((left, right) => left.startFrame - right.startFrame);
    for (const shot of ordered) {
      const absoluteStart = chapterOffsetFrames + shot.startFrame;
      const startMs = Math.max(0, Math.round((absoluteStart * 1000) / fps));
      const endMs = Math.max(
        startMs + 1,
        Math.round(((absoluteStart + shot.durationInFrames) * 1000) / fps),
      );
      shots.push({
        id: shot.id,
        chapterId: chapter.id,
        startMs,
        endMs,
        durationMs: endMs - startMs,
      });
    }
    const first = shots.find((shot) => shot.chapterId === chapter.id);
    const last = [...shots].reverse().find((shot) => shot.chapterId === chapter.id);
    if (first && last) {
      byChapter.set(chapter.id, {
        id: chapter.id,
        startMs: first.startMs,
        endMs: last.endMs,
        shotIds: shots.filter((shot) => shot.chapterId === chapter.id).map((shot) => shot.id),
      });
    }
    chapterOffsetFrames += ordered.reduce((sum, shot) => sum + shot.durationInFrames, 0);
  }

  return {
    shots,
    chapters: [...byChapter.values()].sort((left, right) => left.startMs - right.startMs),
  };
}

export function chapterIdAt(timeMs: number, chapterMs = 90_000): string {
  return `ch${String(Math.floor(timeMs / chapterMs) + 1).padStart(2, "0")}`;
}

export function buildChapters(shots: readonly Shot[], durationMs: number): Chapter[] {
  const map = new Map<string, Chapter>();
  for (const shot of shots) {
    const chapter = map.get(shot.chapterId);
    if (chapter) {
      chapter.endMs = Math.max(chapter.endMs, shot.endMs);
      chapter.shotIds.push(shot.id);
    } else {
      map.set(shot.chapterId, {
        id: shot.chapterId,
        startMs: shot.startMs,
        endMs: shot.endMs,
        shotIds: [shot.id],
      });
    }
  }
  return [...map.values()].sort((a, b) => a.startMs - b.startMs).map((chapter) => ({
    ...chapter,
    endMs: Math.min(chapter.endMs, durationMs),
  }));
}

/** 找 timeMs 落在哪个镜头里；越界时夹到首/尾镜头。 */
export function shotAt(shots: readonly Shot[], timeMs: number): Shot {
  let hit = shots[0];
  for (const shot of shots) {
    if (timeMs >= shot.startMs && timeMs < shot.endMs) return shot;
    if (timeMs >= shot.endMs) hit = shot;
  }
  if (!hit) {
    return { id: "sh000", chapterId: "ch01", startMs: 0, endMs: Math.max(0, timeMs), durationMs: Math.max(0, timeMs) };
  }
  return hit;
}
