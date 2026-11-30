/**
 * 音量与静音。
 *
 * LUFS 用 ffmpeg loudnorm 的 analysis 模式量（和渲染终混用的是同一个滤镜，
 * 复现性靠同一套二进制保证）。静音用我们自己解的 100ms 窗口，省一次整片解码。
 */

import { ffmpegPath, run } from "./ffmpeg";
import type { AudioWindow } from "./decode";

export interface LoudnessMeasurement {
  integratedLufs: number;
  truePeakDb: number;
  lra: number;
}

export async function measureLoudness(file: string, targetLufs = -14): Promise<LoudnessMeasurement | null> {
  const { stderr } = await run(
    ffmpegPath(),
    [
      "-hide_banner",
      "-nostdin",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-af",
      `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:print_format=json`,
      "-f",
      "null",
      "-",
    ],
    { timeoutMs: 20 * 60 * 1000 },
  );
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    const json = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
    const integrated = Number(json["input_i"]);
    if (!Number.isFinite(integrated)) return null;
    return {
      integratedLufs: integrated,
      truePeakDb: Number(json["input_tp"]),
      lra: Number(json["input_lra"]),
    };
  } catch {
    return null;
  }
}

export interface SilenceSegment {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface SilenceOptions {
  /** 低于这个 dBFS 视为静音，默认 −40 */
  floorDb?: number;
  /** 超过这个长度才报，默认 500ms（design §10.1 第 4 条） */
  minMs?: number;
}

export function findSilences(windows: readonly AudioWindow[], options: SilenceOptions = {}): SilenceSegment[] {
  const floorDb = options.floorDb ?? -40;
  const minMs = options.minMs ?? 500;
  const windowMs = windows.length > 1 ? (windows[1]?.timeMs ?? 100) - (windows[0]?.timeMs ?? 0) : 100;

  const segments: SilenceSegment[] = [];
  let start: number | null = null;
  for (const window of windows) {
    const silent = window.dbfs < floorDb;
    if (silent && start === null) start = window.timeMs;
    if (!silent && start !== null) {
      const endMs = window.timeMs;
      if (endMs - start >= minMs) segments.push({ startMs: start, endMs, durationMs: endMs - start });
      start = null;
    }
  }
  if (start !== null) {
    const last = windows[windows.length - 1];
    const endMs = last ? last.timeMs + windowMs : start;
    if (endMs - start >= minMs) segments.push({ startMs: start, endMs, durationMs: endMs - start });
  }
  return segments;
}

export function silenceRatio(segments: readonly SilenceSegment[], durationMs: number): number {
  if (durationMs <= 0) return 0;
  const silent = segments.reduce((sum, segment) => sum + segment.durationMs, 0);
  return silent / durationMs;
}

/** 语音/环境声占比：静音越少越像口播（用于镜头时长 8s→12s 的豁免）。 */
export function speechRatio(segments: readonly SilenceSegment[], durationMs: number): number {
  return Math.max(0, 1 - silenceRatio(segments, durationMs));
}
