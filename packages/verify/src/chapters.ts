/**
 * 章：评审侧没有 Spec，按固定 90s 切章（design §11：每章 60–120s）。
 * 任何 Issue 都带 chapterId，长视频的 issue 才能被「只改一章」的修复流程消费。
 */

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
