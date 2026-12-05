/**
 * ffmpeg / ffprobe 定位与调用。
 *
 * 机器上没有全局 ffmpeg（AGENTS.md 只保证 Remotion），所以直接用
 * @remotion/renderer 自带的 compositor 里的 ffmpeg.exe / ffprobe.exe。
 * 这个构建启用了 concat / amix / volume / loudnorm / aac / libx264，
 * 足够走完「concat -c copy → mux → loudnorm」。
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { abortErrorFromSignal } from "./abort";

const require = createRequire(import.meta.url);

const PLATFORM_PACKAGES: Record<string, string> = {
  "win32-x64": "@remotion/compositor-win32-x64-msvc",
  "linux-x64": "@remotion/compositor-linux-x64-gnu",
  "linux-arm64": "@remotion/compositor-linux-arm64-gnu",
  "darwin-x64": "@remotion/compositor-darwin-x64",
  "darwin-arm64": "@remotion/compositor-darwin-arm64",
};

const isWindows = process.platform === "win32";

let cachedFfmpeg: string | null = null;
let cachedFfprobe: string | null = null;

function compositorDir(): string {
  const key = `${process.platform}-${process.arch}`;
  const pkg = PLATFORM_PACKAGES[key];
  if (pkg) {
    try {
      return path.dirname(require.resolve(`${pkg}/package.json`));
    } catch {
      // pnpm 的嵌套 node_modules 里也可能存在，继续走目录搜索
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const roots = [here, process.cwd()];
  for (const root of roots) {
    let dir = root;
    for (let depth = 0; depth < 8; depth += 1) {
      const pnpmDir = path.join(dir, "node_modules", ".pnpm");
      if (existsSync(pnpmDir)) {
        const hit = readdirSync(pnpmDir).find((name) => name.startsWith("@remotion+compositor-"));
        if (hit) {
          const candidate = path.join(pnpmDir, hit, "node_modules", "@remotion");
          if (existsSync(candidate)) {
            const inner = readdirSync(candidate).find((name) => name.startsWith("compositor-"));
            if (inner) return path.join(candidate, inner);
          }
        }
      }
      const direct = path.join(dir, "node_modules", "@remotion");
      if (existsSync(direct)) {
        const inner = readdirSync(direct).find((name) => name.startsWith("compositor-"));
        if (inner) return path.join(direct, inner);
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  throw new Error(
    "找不到 Remotion compositor。请先 `pnpm install`，或设置 FFMPEG_PATH 指向 ffmpeg 可执行文件。",
  );
}

export function ffmpegPath(): string {
  if (cachedFfmpeg) return cachedFfmpeg;
  const fromEnv = process.env.FFMPEG_PATH;
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new Error(`FFMPEG_PATH 不存在：${fromEnv}`);
    cachedFfmpeg = fromEnv;
    return fromEnv;
  }
  const candidate = path.join(compositorDir(), isWindows ? "ffmpeg.exe" : "ffmpeg");
  if (!existsSync(candidate)) throw new Error(`compositor 目录里没有 ffmpeg：${candidate}`);
  cachedFfmpeg = candidate;
  return candidate;
}

export function ffprobePath(): string {
  if (cachedFfprobe) return cachedFfprobe;
  const fromEnv = process.env.FFPROBE_PATH;
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new Error(`FFPROBE_PATH 不存在：${fromEnv}`);
    cachedFfprobe = fromEnv;
    return fromEnv;
  }
  const candidate = path.join(compositorDir(), isWindows ? "ffprobe.exe" : "ffprobe");
  if (!existsSync(candidate)) throw new Error(`compositor 目录里没有 ffprobe：${candidate}`);
  cachedFfprobe = candidate;
  return candidate;
}

export interface FfmpegResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** 跑一次 ffmpeg，失败时把 stderr 尾巴带进异常；支持 AbortSignal kill 子进程。 */
export function runFfmpeg(
  args: string[],
  options: { cwd?: string; signal?: AbortSignal; stage?: string } = {},
): Promise<FfmpegResult> {
  if (options.signal?.aborted) {
    return Promise.reject(
      abortErrorFromSignal(options.signal, { stage: options.stage ?? "ffmpeg" }),
    );
  }

  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", ...args], {
      cwd: options.cwd,
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const cleanup = () => {
      options.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 进程可能已退出；close 处理器会按 signal.aborted 给出结构化错误。
      }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      cleanup();
      if (options.signal?.aborted) {
        reject(
          abortErrorFromSignal(options.signal, { stage: options.stage ?? "ffmpeg" }),
        );
        return;
      }
      const err = Buffer.concat(stderr).toString("utf8");
      const out = Buffer.concat(stdout);
      if (code !== 0) {
        const tail = err.trim().split("\n").slice(-12).join("\n");
        reject(
          new Error(
            `ffmpeg 失败（code=${code}, ${Date.now() - started}ms）\n${args.join(" ")}\n${tail}`,
          ),
        );
        return;
      }
      resolve({ code: code ?? 0, stdout: out, stderr: err });
    });
  });
}

export interface MediaInfo {
  durationSeconds: number;
  videoFrames: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  sampleRate: number | null;
}

export async function probe(file: string): Promise<MediaInfo> {
  const { stdout } = await new Promise<{ stdout: Buffer }>((resolve, reject) => {
    const child = spawn(
      ffprobePath(),
      [
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        file,
      ],
      { windowsHide: true },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", () => undefined);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`ffprobe 失败：${file}`));
      else resolve({ stdout: Buffer.concat(chunks) });
    });
  });

  const json = JSON.parse(stdout.toString("utf8")) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      sample_rate?: string;
      nb_frames?: string;
      duration?: string;
    }>;
  };
  const streams = json.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const durationSeconds = Number(json.format?.duration ?? video?.duration ?? 0);

  return {
    durationSeconds,
    videoFrames: video?.nb_frames ? Number(video.nb_frames) : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    hasAudio: Boolean(audio),
    sampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null,
  };
}

export interface LoudnessReport {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
  measuredLufs: number;
  truePeakDb: number;
}

/** 用 loudnorm 的 analysis 模式量一遍最终文件。 */
export async function measureLoudness(file: string, targetLufs: number): Promise<LoudnessReport> {
  const result = await runFfmpeg([
    "-i",
    file,
    "-map",
    "0:a:0",
    "-af",
    `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:print_format=json`,
    "-f",
    "null",
    "-",
  ]);
  const start = result.stderr.lastIndexOf("{");
  const end = result.stderr.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`loudnorm 没有输出 JSON：\n${result.stderr}`);
  const json = JSON.parse(result.stderr.slice(start, end + 1)) as Record<string, string>;
  return {
    input_i: json["input_i"] ?? "",
    input_tp: json["input_tp"] ?? "",
    input_lra: json["input_lra"] ?? "",
    input_thresh: json["input_thresh"] ?? "",
    target_offset: json["target_offset"] ?? "",
    measuredLufs: Number(json["input_i"]),
    truePeakDb: Number(json["input_tp"]),
  };
}

export function assertFile(file: string): void {
  if (!existsSync(file) || statSync(file).size === 0) throw new Error(`文件不存在或为空：${file}`);
}
