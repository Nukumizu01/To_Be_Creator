import { mkdirSync } from "node:fs";
import path from "node:path";
import { assertFile, runFfmpeg } from "../pipeline/ffmpeg";

/**
 * 从最终 mp4 抽一帧作为封面（Phase 2-4）。
 * 和成片是同一份产物，不再用 Spec 重渲，避免“预览与成片不一致”。
 */
export interface CoverFrameOptions {
  video: string;
  output: string;
  /** 抽帧位置（ms），默认第一帧。 */
  atMs?: number;
  signal?: AbortSignal;
}

export async function extractCoverFrame(options: CoverFrameOptions): Promise<string> {
  assertFile(options.video);
  mkdirSync(path.dirname(options.output), { recursive: true });
  const atMs = Math.max(0, Math.floor(options.atMs ?? 0));
  await runFfmpeg(
    [
      "-y",
      "-ss",
      (atMs / 1000).toFixed(3),
      "-i",
      options.video,
      "-frames:v",
      "1",
      options.output,
    ],
    { ...(options.signal ? { signal: options.signal } : {}), stage: "export.cover" },
  );
  assertFile(options.output);
  return options.output;
}
