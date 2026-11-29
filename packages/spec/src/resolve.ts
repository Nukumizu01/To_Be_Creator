/**
 * 解析（resolve）：锚点 → 毫秒 → 帧。
 *
 * 这是 design §8.1 的 resolve 节点唯一实现：
 * 模型只写 fromWord/toWord，帧号由这里算，模型永远不写时间。
 */

import type { Chapter, Shot } from "./chapter.js";
import type { PathSegment, SpecIssue } from "./errors.js";
import { toJsonPath } from "./errors.js";
import { ISSUE_CODES } from "./invariants.js";
import { sampleToFrame } from "./timing.js";

export type ResolveResult = { ok: true; shots: Shot[] } | { ok: false; issues: SpecIssue[] };

/**
 * 重算一章所有镜头的 startFrame / durationInFrames。
 *
 * 规则（T2 §6）：
 * - 本镜起点 = words[fromWord].startSample 对应的帧
 * - 本镜终点 = 下一镜首字起点；末镜 = 章尾
 * - 停顿归前一镜：下一个字一响才切
 */
export function resolveChapterShots(
  chapter: Chapter,
  fps: number,
  basePath: PathSegment[] = [],
): ResolveResult {
  const { sampleRate, durationSamples } = chapter.measurement.asset;
  const words = chapter.measurement.words;
  const shots = chapter.shots;
  const totalFrames = sampleToFrame(durationSamples, sampleRate, fps);
  const issues: SpecIssue[] = [];
  const resolved: Shot[] = [];

  shots.forEach((shot, si) => {
    const path: PathSegment[] = [...basePath, "shots", si];

    if (shot.fromWord < 0 || shot.toWord >= words.length || shot.fromWord > shot.toWord) {
      issues.push({
        code: ISSUE_CODES.SHOT_WORD_RANGE,
        message: `镜头 ${shot.id} 的词区间 [${shot.fromWord}, ${shot.toWord}] 越界（本章共 ${words.length} 个字）`,
        path: [...path, "fromWord"],
        jsonPath: toJsonPath([...path, "fromWord"]),
        expected: `[0, ${words.length - 1}]`,
        actual: `[${shot.fromWord}, ${shot.toWord}]`,
      });
      resolved.push(shot);
      return;
    }

    const startFrame = sampleToFrame(words[shot.fromWord]!.startSample, sampleRate, fps);
    const next = shots[si + 1];
    const nextFromWord = next?.fromWord;
    const endFrame =
      nextFromWord !== undefined && nextFromWord >= 0 && nextFromWord < words.length
        ? sampleToFrame(words[nextFromWord]!.startSample, sampleRate, fps)
        : totalFrames;

    resolved.push({ ...shot, startFrame, durationInFrames: endFrame - startFrame });
  });

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, shots: resolved };
}
