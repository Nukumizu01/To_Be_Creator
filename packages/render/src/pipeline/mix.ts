import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Props } from "../types";
import { throwIfAborted } from "./abort";
import { assertFile, measureLoudness, probe, runFfmpeg, type LoudnessReport } from "./ffmpeg";

/** 合成链：章内 concat → 章与章 concat → 终混（BGM + loudnorm -14）。 */

export interface SpeechInterval {
  startSeconds: number;
  endSeconds: number;
}

/**
 * 人声区间（物理词流 → 秒）。
 *
 * BGM 的 ducking 用 volume 的 enable 表达式实现，不依赖 sidechaincompress
 * （Remotion 自带 ffmpeg 没编译这个滤镜）。区间按帧合并，不写死毫秒。
 */
export function speechIntervals(chapters: Props[]): SpeechInterval[] {
  const raw: Array<{ start: number; end: number }> = [];
  let offsetFrames = 0;

  for (const chapter of chapters) {
    for (const shot of chapter.shots) {
      for (const word of shot.words) {
        raw.push({
          start: offsetFrames + shot.from + word.f,
          end: offsetFrames + shot.from + word.f + word.n,
        });
      }
    }
    offsetFrames += chapter.durationInFrames;
  }

  raw.sort((a, b) => a.start - b.start);
  const fps = chapters[0]?.fps ?? 30;
  const merged: Array<{ start: number; end: number }> = [];
  const mergeGapFrames = 1;

  for (const interval of raw) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end + mergeGapFrames) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }

  return merged.map((interval) => ({
    startSeconds: interval.start / fps,
    endSeconds: interval.end / fps,
  }));
}

/** ffmpeg 表达式里的数字：固定 6 位，避免科学计数法 / 本地化小数点。 */
const fixed = (value: number) => (Math.round(value * 1e6) / 1e6).toFixed(6);

export function duckingExpression(intervals: SpeechInterval[]): string {
  return intervals.map((i) => `between(t,${fixed(i.startSeconds)},${fixed(i.endSeconds)})`).join("+");
}

function writeConcatList(file: string, inputs: string[]): void {
  const body = inputs
    .map((input) => `file '${input.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
    .join("\n");
  writeFileSync(file, `${body}\n`, "utf8");
}

export async function concatChapters(
  inputs: string[],
  output: string,
  workDir: string,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  if (inputs.length === 1) return inputs[0]!;
  throwIfAborted(options.signal, { stage: "mix:concat-start" });
  const listFile = path.join(workDir, "chapters-concat.txt");
  writeConcatList(listFile, inputs);
  await runFfmpeg(
    [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      output,
    ],
    { signal: options.signal, stage: "mix:concat" },
  );
  throwIfAborted(options.signal, { stage: "mix:concat-after" });
  assertFile(output);
  return output;
}

export interface FinalMixResult {
  file: string;
  ms: number;
  loudness: LoudnessReport | null;
  probe: Awaited<ReturnType<typeof probe>>;
  graph: string;
}

/**
 * 终混：
 * - 人声 [0:a] → 48k
 * - BGM [1:a] → gainDb，人声区间再叠 duckingDb（volume enable 表达式）
 * - amix → loudnorm I=-14:TP=-1.5
 * - 视频 -c:v copy，一帧都不重编
 */
export async function finalMix(options: {
  input: string;
  chapters: Props[];
  publicDir: string;
  workDir: string;
  output: string;
  log?: (message: string) => void;
  signal?: AbortSignal;
}): Promise<FinalMixResult> {
  const { input, chapters, publicDir, workDir, output, signal } = options;
  const log = options.log ?? (() => undefined);
  const started = Date.now();
  throwIfAborted(signal, { stage: "mix:final-start" });
  const first = chapters[0]!;
  const target = first.targetLufs;
  const bgm = first.bgm;
  const inputInfo = await probe(input);

  if (!inputInfo.hasAudio && !bgm) {
    mkdirSync(path.dirname(output), { recursive: true });
    await runFfmpeg(["-y", "-i", input, "-c", "copy", "-movflags", "+faststart", output], {
      signal,
      stage: "mix:final-copy",
    });
    throwIfAborted(signal, { stage: "mix:final-copy-after" });
    return {
      file: output,
      ms: Date.now() - started,
      loudness: null,
      probe: await probe(output),
      graph: "(no audio)",
    };
  }

  const intervals = speechIntervals(chapters);
  const loudnorm = `loudnorm=I=${target}:TP=-1.5:LRA=11`;
  const graphParts: string[] = [];
  graphParts.push(`[0:a]aresample=48000[voice]`);

  const bgmArgs: string[] = [];
  if (bgm) {
    const bgmFile = bgm.file ?? path.join(publicDir, bgm.src);
    if (bgm.loop) bgmArgs.push("-stream_loop", "-1");
    bgmArgs.push("-i", bgmFile);
    const duck = intervals.length > 0 && bgm.duckingDb < 0;
    const volumeChain = [
      `volume=${bgm.gainDb}dB`,
      duck ? `volume=${bgm.duckingDb}dB:enable='${duckingExpression(intervals)}'` : null,
    ]
      .filter(Boolean)
      .join(",");
    graphParts.push(`[1:a]aresample=48000,${volumeChain}[bgm]`);
    graphParts.push(
      `[voice][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,${loudnorm}[aout]`,
    );
  } else {
    graphParts.push(`[voice]${loudnorm}[aout]`);
  }

  const graph = graphParts.join(";\n");
  const graphFile = path.join(workDir, "final-mix.filter");
  writeFileSync(graphFile, `${graph}\n`, "utf8");

  mkdirSync(path.dirname(output), { recursive: true });
  const totalFrames = chapters.reduce((sum, chapter) => sum + chapter.durationInFrames, 0);
  const totalSeconds = (totalFrames / first.fps).toFixed(6);
  await runFfmpeg(
    [
      "-y",
      "-i",
      input,
      ...bgmArgs,
      "-filter_complex_script",
      graphFile,
      "-map",
      "0:v:0",
      "-map",
      "[aout]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      totalSeconds,
      "-movflags",
      "+faststart",
      output,
    ],
    { signal, stage: "mix:final" },
  );
  throwIfAborted(signal, { stage: "mix:final-after" });
  assertFile(output);

  const loudness = await measureLoudness(output, target);
  log(
    `  终混 ${Date.now() - started}ms · ${loudness.measuredLufs.toFixed(2)} LUFS · TP ${loudness.truePeakDb.toFixed(2)} dB`,
  );

  return {
    file: output,
    ms: Date.now() - started,
    loudness,
    probe: await probe(output),
    graph,
  };
}
