/**
 * 证据帧。
 *
 * 两条来源：
 * 1. 成片 mp4（本批 17 条样本）——ffmpeg 精确 seek 到 issue 的 timeMs，
 *    和渲染侧用的是同一个 ffmpeg 二进制（packages/verify/src/ffmpeg.ts）。
 * 2. Spec 工程（我们自己的片子）——直接调渲染包的 `renderStill`
 *    （`pnpm --filter @video/render still -- --props … --shot … --frame …`），
 *    保证证据帧就是 Remotion 渲出来的那一帧。
 *
 * 注意：compositor 的 ffmpeg 是精简构建，没有 tile/pad 滤镜，
 * 所以 VLM 的输入是「9 张独立采样帧」而不是一张九宫格拼图。
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ffmpegPath, run } from "./ffmpeg";

export interface FrameOptions {
  /** 证据帧宽度，默认 480（够看清问题，又不至于几百 MB） */
  width?: number;
  quality?: number;
}

export async function captureFrameFromVideo(
  file: string,
  timeMs: number,
  output: string,
  options: FrameOptions = {},
): Promise<string> {
  const width = options.width ?? 480;
  const quality = options.quality ?? 3;
  mkdirSync(path.dirname(output), { recursive: true });
  const seconds = Math.max(0, timeMs / 1000).toFixed(3);
  await run(ffmpegPath(), [
    "-v",
    "error",
    "-nostdin",
    "-ss",
    seconds,
    "-i",
    file,
    "-frames:v",
    "1",
    "-vf",
    `scale=${width}:-2:flags=lanczos`,
    "-q:v",
    String(quality),
    "-y",
    output,
  ]);
  return output;
}

/**
 * 按时间均匀取 N 帧（含首尾），给 VLM 当判读材料。
 * 全部用独立 seek，避免依赖 tile 滤镜。
 */
export async function captureSampleFrames(
  file: string,
  durationMs: number,
  outputDir: string,
  count = 9,
  options: FrameOptions = {},
): Promise<string[]> {
  mkdirSync(outputDir, { recursive: true });
  const safeDuration = Math.max(0, durationMs);
  const files: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const ratio = count === 1 ? 0 : i / (count - 1);
    const timeMs = Math.min(Math.max(0, safeDuration - 150), Math.max(0, safeDuration * ratio));
    const output = path.join(outputDir, `f${String(i + 1).padStart(2, "0")}.jpg`);
    try {
      await captureFrameFromVideo(file, timeMs, output, { width: options.width ?? 720, quality: 3 });
      if (existsSync(output)) files.push(output);
    } catch {
      // 单帧失败不阻塞评审：少给一张图，VLM 仍能评
    }
  }
  return files;
}

export interface StillFromSpecOptions {
  propsFile: string;
  shotId: string;
  frame: number;
  output: string;
  repoRoot: string;
}

/** 调渲染包的 renderStill（Remotion），返回截图路径。 */
export function captureStillFromSpec(options: StillFromSpecOptions): Promise<string> {
  const args = [
    "--filter",
    "@video/render",
    "still",
    "--",
    "--props",
    options.propsFile,
    "--shot",
    options.shotId,
    "--frame",
    String(options.frame),
    "--out",
    options.output,
  ];

  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", args, {
      cwd: options.repoRoot,
      shell: process.platform === "win32",
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`render still 失败（code=${code}）\n${stderr.slice(-2000)}`));
        return;
      }
      resolve(options.output);
    });
  });
}
