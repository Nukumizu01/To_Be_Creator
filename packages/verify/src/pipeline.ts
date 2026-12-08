/**
 * 单条视频的评审流水线：
 *   probe → 逐帧采样 + 音频窗口 + LUFS → 切镜/增量 → 8 条机检 → 证据帧 → VLM 六维。
 *
 * 只读输入 mp4，所有产物写进 outDir（默认 packages/verify/out），不碰样本文件。
 */

import { mkdirSync } from "node:fs";
import path from "node:path";

import { findSilences, measureLoudness, silenceRatio } from "./audio";
import { buildChapters, buildShots, buildShotsFromSpec, shotAt } from "./chapters";
import { runChecks } from "./checks";
import { confirmIssues } from "./confirm";
import { decodeAudioWindows, decodeFrames } from "./decode";
import { isSafeEvidenceDir, toRelativeEvidencePath } from "./evidencePath";
import { captureFrameFromVideo, captureSampleFrames } from "./evidence";
import { probe } from "./ffmpeg";
import { dominantColorsFromBins } from "./palette";
import { detectCuts, findIncrements, findInfoGaps } from "./shots";
import type { RuleContext } from "./rules/common";
import { emptyVlm } from "./rubric";
import { scoreWithVlm, type VlmConfig, type ScoreInput } from "./vlm";
import type {
  CheckOutcome,
  Issue,
  Severity,
  VideoMetrics,
  VideoResult,
} from "./types";
import type { VideoSpec } from "@video/spec";

export interface VerifyOptions {
  /** 采样帧率，默认 6（good-vido 同款） */
  sampleFps: number;
  /** 分析宽度，默认 160 */
  sampleWidth: number;
  /** 每条规则最多列出的 issue 数 */
  maxIssuesPerRule: number;
  /** 每条视频最多产出多少张证据帧 */
  maxEvidence: number;
  /** 证据帧宽度 */
  evidenceWidth: number;
  withVlm: boolean;
  vlm: VlmConfig | null;
  /** 报告输出根目录（绝对路径） */
  outDir: string;
  log?: (message: string) => void;
}

export const DEFAULT_OPTIONS: Omit<VerifyOptions, "outDir" | "vlm" | "log"> = {
  sampleFps: 6,
  sampleWidth: 160,
  maxIssuesPerRule: 40,
  maxEvidence: 24,
  evidenceWidth: 480,
  withVlm: true,
};

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function measuredNumber(outcome: CheckOutcome | undefined, key: string): number {
  const value = outcome?.measured?.[key];
  return typeof value === "number" ? value : 0;
}

const SEVERITY_RANK: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

export async function verifyVideo(
  file: string,
  videoId: string,
  options: VerifyOptions,
  spec?: VideoSpec,
): Promise<VideoResult> {
  const started = Date.now();
  const log = options.log ?? (() => undefined);

  const info = await probe(file);
  const height = even((options.sampleWidth * info.height) / Math.max(1, info.width));

  log(
    `  probe ${info.width}×${info.height} · ${(info.durationMs / 1000).toFixed(1)}s · ${info.fps}fps · 音频 ${info.hasAudio ? "有" : "无"}`,
  );

  const [decoded, audioWindows, loudness] = await Promise.all([
    decodeFrames({
      file,
      fps: info.fps,
      sampleFps: options.sampleFps,
      width: options.sampleWidth,
      height,
    }),
    info.hasAudio ? decodeAudioWindows({ file }) : Promise.resolve([]),
    info.hasAudio ? measureLoudness(file).catch(() => null) : Promise.resolve(null),
  ]);

  const frames = decoded.frames;
  if (frames.length === 0) throw new Error(`解不出任何帧：${file}`);

  const cuts = detectCuts(frames);
  const fromSpec = spec ? buildShotsFromSpec(spec) : null;
  const shots =
    fromSpec?.shots ??
    buildShots(cuts, { durationMs: info.durationMs, sampleFps: options.sampleFps });
  const chapters = fromSpec?.chapters ?? buildChapters(shots, info.durationMs);
  const silences = findSilences(audioWindows, { minMs: 500 });
  const increments = findIncrements(
    frames,
    cuts,
    audioWindows.map((window) => window.dbfs),
    { audioWindowMs: 100 },
  );
  const gaps = findInfoGaps(increments, info.durationMs, { maxGapMs: 3000 });
  const palette = dominantColorsFromBins(decoded.paletteBins);

  const captionFrames = frames.filter((frame) => frame.bottom.textBox !== null).length;
  const medianSharpness = medianOf(frames.map((frame) => frame.edge));

  const context: RuleContext = {
    durationMs: info.durationMs,
    sampleFps: options.sampleFps,
    frames,
    shots,
    chapters,
    cuts,
    increments,
    gaps,
    silences,
    audioWindows,
    loudness,
    palette,
    captionRatio: captionFrames / frames.length,
    medianSharpness,
    maxIssues: options.maxIssuesPerRule,
  };

  const { checks, issues: rawIssuesAll } = runChecks(context);
  const confirmation = await confirmIssues(rawIssuesAll, {
    file,
    fps: info.fps,
    width: 200,
    height: even((200 * info.height) / Math.max(1, info.width)),
    maxChecks: 24,
    concurrency: 3,
  });
  const rawIssues = confirmation.kept;
  if (confirmation.checked > 0) {
    for (const [rule, count] of Object.entries(confirmation.suppressed)) {
      const outcome = checks.find((check) => check.rule === rule);
      if (outcome) outcome.measured = { ...outcome.measured, recheckSuppressed: count };
    }
    log(
      `  复核 ${confirmation.checked} 个窗口（${(confirmation.ms / 1000).toFixed(1)}s）· 撤回 ${Object.values(confirmation.suppressed).reduce((sum, value) => sum + value, 0)} 条`,
    );
  }
  log(
    `  ${shots.length} 镜 / ${chapters.length} 章 · ${cuts.length} cuts · 增量 ${increments.length} · ${rawIssues.length} 个机检问题`,
  );

  const evidenceDir = path.join(options.outDir, "evidence", videoId);
  const perRuleCounter = new Map<string, number>();
  const issues: Issue[] = rawIssues.map((raw) => {
    const count = (perRuleCounter.get(raw.rule) ?? 0) + 1;
    perRuleCounter.set(raw.rule, count);
    const { endMs: _endMs, ...rest } = raw;
    void _endMs;
    return {
      ...rest,
      id: `${videoId}/${raw.rule}/${String(count).padStart(2, "0")}`,
      videoId,
      stage: "video",
      evidenceFrame: null,
      evidencePath: null,
    };
  });

  // 证据帧：error 优先，其次 warn/info；超出预算的留 null 并在报告里注明。
  const budget = Math.max(0, options.maxEvidence);
  const prioritized = [...issues]
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.timeMs - b.timeMs)
    .slice(0, budget);
  const evidenceTargets = new Map<string, string>();
  for (const issue of prioritized) {
    const name = `${issue.rule}-${String(issue.timeMs).padStart(6, "0")}.jpg`;
    evidenceTargets.set(issue.id, path.join(evidenceDir, name));
  }

  const queue = [...evidenceTargets.entries()];
  const workerCount = Math.min(4, queue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      for (;;) {
        const entry = queue.shift();
        if (!entry) return;
        const [issueId, output] = entry;
        const issue = issues.find((item) => item.id === issueId);
        if (!issue) continue;
        try {
          await captureFrameFromVideo(file, issue.timeMs, output, { width: options.evidenceWidth });
          issue.evidencePath = toRelativeEvidencePath(options.outDir, output);
          issue.evidenceFrame = Math.max(0, Math.round((issue.timeMs / 1000) * info.fps));
        } catch (error) {
          log(`  证据帧失败 ${issueId}：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }),
  );

  const metrics: VideoMetrics = {
    durationMs: info.durationMs,
    width: info.width,
    height: info.height,
    fps: info.fps,
    hasAudio: info.hasAudio,
    sampleFps: options.sampleFps,
    shotCount: shots.length,
    aslMs: Math.round(shots.reduce((sum, shot) => sum + shot.durationMs, 0) / Math.max(1, shots.length)),
    cutsPerMinute: Number(((cuts.length / Math.max(1, info.durationMs)) * 60_000).toFixed(2)),
    silenceRatio: Number(silenceRatio(silences, info.durationMs).toFixed(4)),
    captionRatio: Number((captionFrames / frames.length).toFixed(4)),
    measuredLufs: loudness ? Number(loudness.integratedLufs.toFixed(2)) : null,
    truePeakDb: loudness ? Number(loudness.truePeakDb.toFixed(2)) : null,
    dominantColors: palette.map((color) => ({ hex: color.hex, share: Number(color.share.toFixed(3)) })),
    hookSharpness: Number(measuredNumber(checks.find((check) => check.rule === "hook-first-frame"), "hookMaxEdge").toFixed(2)),
    medianSharpness: Number(medianSharpness.toFixed(2)),
    endingSharpness: Number(measuredNumber(checks.find((check) => check.rule === "ending-freeze"), "endingSharpness").toFixed(2)),
    infoGapMs: Math.round(measuredNumber(checks.find((check) => check.rule === "info-increment"), "totalGapMs")),
  };

  let vlm = emptyVlm("skipped", "未配置 VLM 凭证（VERIFY_LLM_BASE_URL / VERIFY_LLM_MODEL）");
  if (options.withVlm && options.vlm) {
    const vlmDir = path.join(options.outDir, "vlm", videoId);
    mkdirSync(vlmDir, { recursive: true });
    const images = await captureSampleFrames(file, info.durationMs, vlmDir, 9, { width: 720 }).catch(() => []);

    try {
      const input: ScoreInput = {
        videoId,
        durationMs: info.durationMs,
        metrics: {
          aslMs: metrics.aslMs,
          cutsPerMinute: metrics.cutsPerMinute,
          shotCount: metrics.shotCount,
          captionRatio: metrics.captionRatio,
          measuredLufs: metrics.measuredLufs,
          dominantColors: metrics.dominantColors,
          silenceRatio: metrics.silenceRatio,
        },
        knownIssues: issues.slice(0, 6).map((issue) => issue.detail),
        imageCount: images.length,
        images,
      };
      vlm = await scoreWithVlm(options.vlm, input);
      log(`  VLM ${vlm.status}${vlm.total === null ? "" : ` · ${vlm.total}/30`}${vlm.ms ? ` · ${vlm.ms}ms` : ""}`);
    } catch (error) {
      vlm = emptyVlm("failed", error instanceof Error ? error.message : String(error));
      log(`  VLM 失败：${vlm.error ?? ""}`);
    }
  }

  // 保证每个 issue 都能反查到镜头：按 timeMs 重新对齐一次（规则里已对齐，这里是护栏）。
  for (const issue of issues) {
    const shot = shotAt(shots, issue.timeMs);
    issue.shotId = shot.id;
    issue.chapterId = shot.chapterId;
  }

  const relativeEvidenceDir = path
    .relative(path.resolve(options.outDir), path.resolve(evidenceDir))
    .split(path.sep)
    .join("/");
  if (!isSafeEvidenceDir(relativeEvidenceDir)) {
    throw new Error(`evidenceDir 不合法（必须是 evidence/<videoId> 的相对路径）：${relativeEvidenceDir}`);
  }

  return {
    id: videoId,
    file,
    metrics,
    shots,
    chapters,
    checks,
    issues,
    vlm,
    evidenceDir: relativeEvidenceDir,
    ms: Date.now() - started,
  };
}
