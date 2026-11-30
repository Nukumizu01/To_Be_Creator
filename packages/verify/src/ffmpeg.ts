/**
 * ffmpeg / ffprobe 定位与调用。
 *
 * 机器上没有全局 ffmpeg（AGENTS.md 只保 Remotion 一套），所以沿用
 * packages/render 的约定：优先 `FFMPEG_PATH` / `FFPROBE_PATH`，否则用
 * `@remotion/compositor-*` 里的可执行文件（和渲染用的是同一个二进制，
 * 保证「同一帧」在评审侧和渲染侧解出来一致）。
 *
 * 本包只依赖 node 标准库 + 这两个二进制，不引入 Remotion/React 运行时。
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const isWindows = process.platform === "win32";

function compositorBinary(name: "ffmpeg" | "ffprobe"): string | null {
  const exe = isWindows ? `${name}.exe` : name;
  const roots: string[] = [];
  let dir = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    roots.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  for (const root of roots) {
    const pnpmDir = path.join(root, "node_modules", ".pnpm");
    if (!existsSync(pnpmDir)) continue;
    const hit = readdirSync(pnpmDir).find((entry) => entry.startsWith("@remotion+compositor-"));
    if (!hit) continue;
    const scopeDir = path.join(pnpmDir, hit, "node_modules", "@remotion");
    if (!existsSync(scopeDir)) continue;
    const inner = readdirSync(scopeDir).find((entry) => entry.startsWith("compositor-"));
    if (!inner) continue;
    const candidate = path.join(scopeDir, inner, exe);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

let cachedFfmpeg: string | null = null;
let cachedFfprobe: string | null = null;

export function ffmpegPath(): string {
  if (cachedFfmpeg) return cachedFfmpeg;
  const fromEnv = process.env["FFMPEG_PATH"];
  if (fromEnv && existsSync(fromEnv)) {
    cachedFfmpeg = fromEnv;
    return fromEnv;
  }
  cachedFfmpeg = compositorBinary("ffmpeg") ?? "ffmpeg";
  return cachedFfmpeg;
}

export function ffprobePath(): string {
  if (cachedFfprobe) return cachedFfprobe;
  const fromEnv = process.env["FFPROBE_PATH"];
  if (fromEnv && existsSync(fromEnv)) {
    cachedFfprobe = fromEnv;
    return fromEnv;
  }
  cachedFfprobe = compositorBinary("ffprobe") ?? "ffprobe";
  return cachedFfprobe;
}

export interface RunResult {
  stdout: Buffer;
  stderr: string;
}

/** 跑一次命令，全部 stdout 收进内存（只给短输出用：ffprobe / loudnorm）。 */
export function run(bin: string, args: string[], options: { timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill();
          reject(new Error(`${path.basename(bin)} 超时（${options.timeoutMs}ms）`));
        }, options.timeoutMs)
      : null;

    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(
        new Error(
          `无法执行 ${bin}：${error.message}。装不上全局 ffmpeg 时，先在本仓库跑一次 pnpm install（会用 @remotion/compositor 自带的二进制）。`,
        ),
      );
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      const stderr = Buffer.concat(err).toString("utf8");
      if (code !== 0) {
        const tail = stderr.trim().split("\n").slice(-10).join("\n");
        reject(new Error(`${path.basename(bin)} 失败（code=${code}）\n${args.join(" ")}\n${tail}`));
        return;
      }
      resolve({ stdout: Buffer.concat(out), stderr });
    });
  });
}

/** 流式跑解码，按块回调；用于把整片解成小尺寸原始帧。 */
export function stream(
  bin: string,
  args: string[],
  onChunk: (chunk: Buffer) => void,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    const err: Buffer[] = [];
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill();
          reject(new Error(`${path.basename(bin)} 超时（${options.timeoutMs}ms）`));
        }, options.timeoutMs)
      : null;

    child.stdout.on("data", (chunk: Buffer) => onChunk(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(new Error(`无法执行 ${bin}：${error.message}`));
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (code !== 0) {
        const tail = Buffer.concat(err).toString("utf8").trim().split("\n").slice(-10).join("\n");
        reject(new Error(`${path.basename(bin)} 失败（code=${code}）\n${args.join(" ")}\n${tail}`));
        return;
      }
      resolve();
    });
  });
}

export interface MediaInfo {
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  sampleRate: number | null;
  channels: number | null;
}

export async function probe(file: string): Promise<MediaInfo> {
  const { stdout } = await run(ffprobePath(), [
    "-v",
    "error",
    "-show_format",
    "-show_streams",
    "-of",
    "json",
    file,
  ]);
  const json = JSON.parse(stdout.toString("utf8")) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      duration?: string;
      sample_rate?: string;
      channels?: number;
    }>;
  };
  const streams = json.streams ?? [];
  const video = streams.find((item) => item.codec_type === "video");
  const audio = streams.find((item) => item.codec_type === "audio");
  if (!video) throw new Error(`没有视频流：${file}`);

  const durationSeconds = Number(json.format?.duration ?? video.duration ?? 0);
  const rate = video.avg_frame_rate ?? video.r_frame_rate ?? "0/1";
  const [num, den] = rate.split("/").map((part) => Number(part));
  const fps = num && den ? num / den : 0;

  return {
    durationMs: Math.round(durationSeconds * 1000),
    width: video.width ?? 0,
    height: video.height ?? 0,
    fps: Number.isFinite(fps) ? Math.round(fps * 1000) / 1000 : 0,
    hasAudio: Boolean(audio),
    sampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null,
    channels: audio?.channels ?? null,
  };
}
