/**
 * 把整片解成「整数采样点」。
 *
 * Remotion 的 compositor 构建是精简版 ffmpeg：没有 fps / select / tile 滤镜，
 * 也没有 rawvideo muxer。所以这里按原生帧率整片解码（image2pipe + rawvideo），
 * 在 Node 侧每 step 帧取一个采样点，时间 = index / fps。
 * 这样采样点仍是整数帧下标，毫秒只是派生量（铁律 1）。
 */

import { ffmpegPath, stream } from "./ffmpeg";
import { analyzeFrame, pixelDiff, type AnalysisFrame } from "./metrics";
import { accumulatePalette, newPaletteBins } from "./palette";

export interface DecodeOptions {
  file: string;
  /** 原生帧率（ffprobe），用来把帧下标换算成时间 */
  fps: number;
  sampleFps: number;
  width: number;
  /** 目标高度（偶数），由调用方按画幅算好 */
  height: number;
  /** 从第几毫秒开始解（复核窗口用） */
  startMs?: number;
  maxSeconds?: number;
  onProgress?: (decoded: number) => void;
}

export interface DecodeResult {
  frames: AnalysisFrame[];
  width: number;
  height: number;
  frameBytes: number;
  /** 实际采样步长（原生帧 / step） */
  step: number;
  /** 5-bit RGB 直方图，用于主色统计 */
  paletteBins: Int32Array;
}

export async function decodeFrames(options: DecodeOptions): Promise<DecodeResult> {
  // 精简版 ffmpeg 在 Windows 上偶发 muxer 写管道失败（-22），重试一次即可；
  // 复核/证据帧每次都单开进程，重试不会污染已有结果。
  try {
    return await decodeFramesOnce(options);
  } catch (error) {
    if (options.maxSeconds !== undefined) throw error;
    return await decodeFramesOnce(options);
  }
}

async function decodeFramesOnce(options: DecodeOptions): Promise<DecodeResult> {
  const frameBytes = options.width * options.height * 3;
  const nativeFps = options.fps > 0 ? options.fps : 30;
  const step = Math.max(1, Math.round(nativeFps / options.sampleFps));
  const frames: AnalysisFrame[] = [];
  const paletteBins = newPaletteBins();
  let pending: Buffer = Buffer.alloc(0);
  let previous: Uint8Array | null = null;
  let index = 0;
  let sampled = 0;

  const args = [
    "-v",
    "error",
    "-nostdin",
    ...(options.startMs && options.startMs > 0 ? ["-ss", (options.startMs / 1000).toFixed(3)] : []),
    "-i",
    options.file,
    "-an",
    "-vf",
    `scale=${options.width}:${options.height}:flags=area`,
    ...(options.maxSeconds ? ["-t", String(options.maxSeconds)] : []),
    "-f",
    "image2pipe",
    "-c:v",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ];

  await stream(
    ffmpegPath(),
    args,
    (chunk) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      while (pending.length >= frameBytes) {
        const slice = pending.subarray(0, frameBytes);
        if (index % step === 0) {
          const rgb = new Uint8Array(slice.buffer, slice.byteOffset, frameBytes);
          const timeMs = Math.round((options.startMs ?? 0) + (index / nativeFps) * 1000);
          const diff = previous ? pixelDiff(rgb, previous) : 0;
          frames.push(analyzeFrame(rgb, options.width, options.height, frames.length, timeMs, diff));
          accumulatePalette(rgb, paletteBins);
          previous = new Uint8Array(rgb);
          sampled += 1;
          options.onProgress?.(sampled);
        }
        pending = pending.subarray(frameBytes);
        index += 1;
      }
    },
    { timeoutMs: 30 * 60 * 1000 },
  );

  return { frames, width: options.width, height: options.height, frameBytes, step, paletteBins };
}

export interface AudioWindow {
  timeMs: number;
  /** dBFS，-120 表示数字静音 */
  dbfs: number;
}

export interface AudioDecodeOptions {
  file: string;
  windowMs?: number;
  sampleRate?: number;
}

/** 解音频成等长窗口的 dBFS 序列，用于静音检测与「声音落点」增量。 */
export async function decodeAudioWindows(options: AudioDecodeOptions): Promise<AudioWindow[]> {
  try {
    return await decodeAudioWindowsOnce(options);
  } catch {
    return await decodeAudioWindowsOnce(options);
  }
}

async function decodeAudioWindowsOnce(options: AudioDecodeOptions): Promise<AudioWindow[]> {
  const windowMs = options.windowMs ?? 100;
  const sampleRate = options.sampleRate ?? 8000;
  const samplesPerWindow = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  const windows: AudioWindow[] = [];
  let pending: Buffer = Buffer.alloc(0);
  let dataStart: number | null = null;
  let windowStart = 0;

  const args = [
    "-v",
    "error",
    "-nostdin",
    "-i",
    options.file,
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    String(sampleRate),
    // 没有 s16le muxer，用 wav 容器，解出 RIFF 的 data 段再当 s16le 读
    "-f",
    "wav",
    "-c:a",
    "pcm_s16le",
    "-",
  ];

  /** 在缓冲区里找 RIFF/WAVE 的 data 块，返回 data 负载起始偏移。 */
  const findDataChunk = (buffer: Buffer): number | null => {
    if (buffer.length < 12) return null;
    if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
      throw new Error("音频不是 WAV 流");
    }
    let offset = 12;
    while (offset + 8 <= buffer.length) {
      const id = buffer.toString("ascii", offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      if (id === "data") return offset + 8;
      offset += 8 + size + (size % 2);
      if (offset > buffer.length) return null;
    }
    return null;
  };

  await stream(
    ffmpegPath(),
    args,
    (chunk) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      if (dataStart === null) {
        const found = findDataChunk(pending);
        if (found === null) return;
        dataStart = found;
      }
      let cursor: number = dataStart;
      const windowBytes = samplesPerWindow * 2;
      while (pending.length - cursor >= windowBytes) {
        let sumSquares = 0;
        for (let sample = 0; sample < samplesPerWindow; sample += 1) {
          const value = pending.readInt16LE(cursor + sample * 2) / 32768;
          sumSquares += value * value;
        }
        const rms = Math.sqrt(sumSquares / samplesPerWindow);
        const dbfs = rms > 0 ? Math.max(-120, 20 * Math.log10(rms)) : -120;
        windows.push({ timeMs: windowStart, dbfs });
        windowStart += windowMs;
        cursor += windowBytes;
      }
      if (cursor > 0) {
        pending = pending.subarray(cursor);
        dataStart = 0;
      }
    },
    { timeoutMs: 30 * 60 * 1000 },
  );

  return windows;
}
