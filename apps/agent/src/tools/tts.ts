/**
 * TTS 接口（design §7 / §8.2）。
 *
 * 中段按段合成：split 产出段文本与 pauseKind，synth 只处理 dirty 段，
 * concat 再用 @video/tts 的 concatSegments 生成整轨账本。
 * 真实现由 TTS Core 接入；本文件的 Fake 只用于测试。
 */

import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spokenText, type PauseKind } from "@video/spec";
import { writeWav } from "../lib/wav.js";

export interface VoiceProfileRef {
  profileId: string;
  version: string;
  seed: number;
}

/** synth 的输入只包含段文本与停顿类型，不包含采样点/帧。 */
export interface TtsSegmentRequest {
  id: string;
  text: string;
  pauseKind: PauseKind;
}

export interface TtsSynthesizeRequest {
  segments: TtsSegmentRequest[];
  voice: VoiceProfileRef;
  sampleRate?: number;
}

/** 段级合成产物：有 id、有 wavPath，才有资格交给 concat/align。 */
export interface TtsSynthesizedSegment {
  id: string;
  text: string;
  pauseKind: PauseKind;
  wavPath: string;
  samples: Int16Array;
}

export interface TtsSynthesizeResult {
  assetId: string;
  sampleRate: number;
  /** 本次 synth 的段级产物目录；concat 会另写整轨 wav。 */
  wavPath: string;
  durationSamples: number;
  segments: TtsSynthesizedSegment[];
}

export interface TtsTool {
  synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

export interface FakeTtsOptions {
  sampleRate?: number;
  charsPerSecond?: number;
  assetDir?: string;
  /** 测试需要检查 wav 时可打开；默认只返回路径，不写盘。 */
  writeSegmentWav?: boolean;
}

/**
 * 假 TTS：不联网、不跑模型。
 * 按 spokenText 字数估 PCM 长度，生成静音 PCM；wavPath 是确定性的段路径。
 */
export class FakeTtsTool implements TtsTool {
  calls = 0;
  readonly requests: TtsSynthesizeRequest[] = [];

  private readonly sampleRate: number;
  private readonly charsPerSecond: number;
  private readonly assetDir: string;
  private readonly writeSegmentWav: boolean;

  constructor(options: FakeTtsOptions = {}) {
    this.sampleRate = options.sampleRate ?? 32_000;
    this.charsPerSecond = options.charsPerSecond ?? 4.8;
    this.assetDir = options.assetDir ?? join(tmpdir(), "video-agent-assets");
    this.writeSegmentWav = options.writeSegmentWav ?? false;
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    this.calls += 1;
    this.requests.push(request);

    const sampleRate = request.sampleRate ?? this.sampleRate;
    const segmentDir = join(this.assetDir, "segments");
    let durationSamples = 0;

    const segments: TtsSynthesizedSegment[] = request.segments.map((segment) => {
      const spokenChars = spokenText(segment.text).length;
      const length = Math.max(
        1,
        Math.round((spokenChars / this.charsPerSecond) * sampleRate),
      );
      const samples = new Int16Array(length);
      durationSamples += length;

      const wavPath = join(segmentDir, `${segment.id}.wav`);
      if (this.writeSegmentWav) writeWav(wavPath, samples, sampleRate);

      return {
        id: segment.id,
        text: segment.text,
        pauseKind: segment.pauseKind,
        wavPath,
        samples,
      };
    });

    const hash = createHash("sha256")
      .update(
        JSON.stringify({
          voice: request.voice,
          sampleRate,
          segments: request.segments.map((segment) => ({
            id: segment.id,
            text: segment.text,
            pauseKind: segment.pauseKind,
          })),
        }),
      )
      .digest("hex");

    return {
      assetId: `sha256:${hash}`,
      sampleRate,
      wavPath: segmentDir,
      durationSamples,
      segments,
    };
  }
}
