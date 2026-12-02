/**
 * 真实 TTS tool：@video/tts runtime（GsvClient + trimSilence + 段缓存）。
 *
 * Agent 的 synth 按段调用；这里只把「一段文本」变成「int16 PCM + 段 wav」，
 * 停顿表与整轨拼接仍由 concat 节点负责。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GsvClient,
  cacheParamsOf,
  getVoiceProfile,
  parseWav,
  resolveBaseParams,
  resolveTrimPolicy,
  resolveVoiceProfile,
  segmentKey,
  trimSilence,
  writeWav,
  type GsvClientOptions,
  type ResolvedVoiceProfile,
} from "@video/tts";
import type {
  TtsSynthesizeRequest,
  TtsSynthesizeResult,
  TtsSynthesizedSegment,
  TtsTool,
} from "./tts.js";

export interface RuntimeTtsOptions {
  baseUrl?: string;
  cacheDir?: string;
  profile?: "firefly" | "silverwolf";
  sampleRate?: number;
  gsv?: GsvClientOptions;
}

function segmentWavPath(cacheDir: string, key: string, sampleRate: number): string {
  return join(cacheDir, "segments", String(sampleRate), `${key.slice("sha256:".length)}.wav`);
}

export class RuntimeTtsTool implements TtsTool {
  private readonly cacheDir: string;
  private readonly sampleRate: number;
  private readonly profileName: "firefly" | "silverwolf";
  private readonly client: GsvClient;
  private voice: ResolvedVoiceProfile | null = null;

  constructor(options: RuntimeTtsOptions = {}) {
    this.cacheDir = options.cacheDir ?? process.env["AGENT_TTS_CACHE"] ?? "D:\\cache\\vibe-video\\tts";
    this.sampleRate = options.sampleRate ?? 32_000;
    this.profileName =
      options.profile ??
      (process.env["AGENT_TTS_PROFILE"] === "silverwolf" ? "silverwolf" : "firefly");
    this.client = new GsvClient({
      baseUrl: options.baseUrl ?? process.env["AGENT_TTS_BASE_URL"] ?? "http://127.0.0.1:9880",
      expectedSampleRate: this.sampleRate,
      ...options.gsv,
    });
    mkdirSync(this.cacheDir, { recursive: true });
  }

  private resolvedVoice(seed: number): ResolvedVoiceProfile {
    const baseParams = resolveBaseParams({ seed });
    const resolved = resolveVoiceProfile(getVoiceProfile(this.profileName), baseParams);
    this.voice = resolved;
    return resolved;
  }

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const seed = request.voice.seed;
    const version = this.resolvedVoice(seed);
    const trimPolicy = resolveTrimPolicy({});
    const cacheParams = cacheParamsOf(resolveBaseParams({ seed }));
    const segments: TtsSynthesizedSegment[] = [];
    let durationSamples = 0;

    for (const segment of request.segments) {
      const key = segmentKey({
        text: segment.text,
        voiceVersion: version.voiceVersion,
        params: cacheParams,
        trimPolicy,
      });
      const wavPath = segmentWavPath(this.cacheDir, key, this.sampleRate);
      mkdirSync(join(this.cacheDir, "segments", String(this.sampleRate)), { recursive: true });

      let samples: Int16Array;
      if (existsSync(wavPath)) {
        const wav = parseWav(readFileSync(wavPath));
        if (wav.sampleRate !== this.sampleRate || wav.pcm.length === 0) {
          throw new Error(`TTS 段缓存损坏：${wavPath}`);
        }
        samples = wav.pcm;
      } else {
        const synthesized = await this.client.synthesize({ text: segment.text, voice: version, params: { seed } });
        if (synthesized.sampleRate !== this.sampleRate) {
          throw new Error(
            `TTS 采样率不一致：${synthesized.sampleRate} ≠ ${this.sampleRate}`,
          );
        }
        const trimmed = trimSilence(synthesized.pcm, this.sampleRate, trimPolicy);
        samples = trimmed.samples;
        writeWav(wavPath, samples, this.sampleRate);
      }

      if (samples.length === 0) throw new Error(`TTS 段 ${segment.id} 为空`);
      durationSamples += samples.length;
      segments.push({
        id: segment.id,
        text: segment.text,
        pauseKind: segment.pauseKind,
        wavPath,
        samples,
      });
    }

    return {
      assetId: `sha256:${"0".repeat(64)}`,
      sampleRate: this.sampleRate,
      wavPath: join(this.cacheDir, "segments", String(this.sampleRate)),
      durationSamples,
      segments,
    };
  }
}
