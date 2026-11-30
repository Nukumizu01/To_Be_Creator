/**
 * 复核（降误报的关键一步）。
 *
 * 6fps 采样下，同一色卡里的快切会漏检，结果把 20s 的连续镜头误判成「一个长镜头」，
 * 或者把一段正常剪辑误判成「15s 没有信息增量」。
 *
 * 规则命中后，用 12fps 重新解这一段（只解这个窗口，成本几秒），用更松的阈值再判一次：
 *   - 找到内部切点 → 长镜头问题不成立（漏检，抑制）
 *   - 找到内部变化 → 空档问题不成立（抑制）
 *
 * 复核只做减法：它只能撤回 issue，不能新增 issue。这样「机检说有问题」的每一条
 * 都至少经过两套阈值同意，误报率才有机会压到 15% 以下。
 */

import { decodeFrames } from "./decode";
import { histIntersection, type AnalysisFrame } from "./metrics";
import type { RawIssue } from "./rules/common";
import { detectCuts } from "./shots";

export interface RecheckOptions {
  file: string;
  fps: number;
  width: number;
  height: number;
  sampleFps?: number;
}

export interface RecheckResult {
  cuts: number;
  changes: number;
  frames: number;
  ms: number;
}

const LU = {
  similarity: 0.72,
  structuralDiff: 0.12,
  changeSimilarity: 0.82,
  /** 像素大改（换姿态/新物件/特效） */
  changeDiff: 0.08,
  /** 颜色也变了（构图/场景切换），阈值可以低一点 */
  changeDiffSoft: 0.05,
};

export async function recheckWindow(
  options: RecheckOptions,
  startMs: number,
  endMs: number,
): Promise<RecheckResult> {
  const started = Date.now();
  const durationMs = Math.max(0, endMs - startMs);
  if (durationMs < 200) return { cuts: 0, changes: 0, frames: 0, ms: 0 };

  const { frames } = await decodeFrames({
    file: options.file,
    fps: options.fps,
    sampleFps: options.sampleFps ?? 12,
    width: options.width,
    height: options.height,
    startMs: Math.max(0, startMs - 150),
    maxSeconds: durationMs / 1000 + 0.3,
  });

  const cuts = detectCuts(frames, {
    similarityThreshold: LU.similarity,
    structuralDiff: LU.structuralDiff,
  }).filter((cut) => cut.timeMs > startMs + 120 && cut.timeMs < endMs - 120).length;

  let changes = 0;
  for (let i = 1; i < frames.length; i += 1) {
    const previous = frames[i - 1];
    const current = frames[i];
    if (!previous || !current) continue;
    if (current.timeMs <= startMs + 120 || current.timeMs >= endMs - 120) continue;
    // 结构变化（换姿态/出现新物件/特效爆发）不一定改颜色直方图，
    // 所以「颜色变」和「像素大改」任一条成立就算有增量。
    if (current.diff > LU.changeDiff) {
      changes += 1;
      continue;
    }
    if (
      histIntersection(previous.hist, current.hist) < LU.changeSimilarity &&
      current.diff > LU.changeDiffSoft
    ) {
      changes += 1;
    }
  }

  return { cuts, changes, frames: frames.length, ms: Date.now() - started };
}

export type { AnalysisFrame };

export interface ConfirmOptions {
  file: string;
  fps: number;
  width: number;
  height: number;
  /** 每条视频最多复核多少个窗口（成本护栏） */
  maxChecks: number;
  concurrency?: number;
}

export interface ConfirmSummary {
  kept: RawIssue[];
  /** 复核后被撤回的 issue 数，按规则统计 */
  suppressed: Record<string, number>;
  checked: number;
  ms: number;
}

/**
 * 规则命中 → 12fps 复核窗口 → 只撤回、不新增。
 * 只复核「长镜头」和「信息空档」两类：它们都依赖「这一段没有切点」这个判断，
 * 而 6fps 漏检恰恰最伤这两类。
 */
export async function confirmIssues(issues: readonly RawIssue[], options: ConfirmOptions): Promise<ConfirmSummary> {
  const started = Date.now();
  const suppressed: Record<string, number> = {};
  const candidates = issues.filter(
    (issue) =>
      issue.endMs !== undefined &&
      issue.endMs - issue.timeMs > 2500 &&
      (issue.rule === "shot-duration" || issue.rule === "info-increment"),
  );
  const isLongShot = (issue: RawIssue) => issue.rule === "shot-duration";
  const targets = candidates.slice(0, Math.max(0, options.maxChecks));

  const verdicts = new Map<string, boolean>();
  const queue = [...targets];
  const workers = Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 3, queue.length)) }, async () => {
    for (;;) {
      const issue = queue.shift();
      if (!issue || issue.endMs === undefined) return;
      try {
        const result = await recheckWindow(options, issue.timeMs, issue.endMs);
        const confirmedProblem = isLongShot(issue)
          ? result.cuts === 0
          : result.cuts === 0 && result.changes === 0;
        verdicts.set(`${issue.rule}@${issue.timeMs}`, confirmedProblem);
      } catch {
        // 复核失败时保留原判（宁可多报一条，也不能因为复核崩了把问题吞掉）
        verdicts.set(`${issue.rule}@${issue.timeMs}`, true);
      }
    }
  });
  await Promise.all(workers);

  const kept: RawIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.rule}@${issue.timeMs}`;
    const verdict = verdicts.get(key);
    if (verdict === false) {
      suppressed[issue.rule] = (suppressed[issue.rule] ?? 0) + 1;
      continue;
    }
    kept.push(issue);
  }

  return { kept, suppressed, checked: targets.length, ms: Date.now() - started };
}
