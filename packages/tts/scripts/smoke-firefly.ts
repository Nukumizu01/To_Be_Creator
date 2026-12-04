/**
 * 真实 3 句 Firefly 合成（验收用）。
 *
 * 前置：GPT-SoVITS 已用 Firefly v2 配置启动，监听 127.0.0.1:9880。
 *   cd D:\Soft\GPT-SoVITS\GPT-SoVITS-v2pro-20250604-nvidia50
 *   runtime\python.exe -I api_v2.py -c D:\cache\vibe-video\gsv\firefly-v2.yaml -p 9880
 *
 * 用法：
 *   pnpm --filter @video/tts smoke:firefly
 *
 * 会跑两遍：第一遍真实合成（应 3 次 HTTP），第二遍章缓存命中（0 次 HTTP）。
 */

import { roundDiv } from "@video/spec";

import {
  DEFAULT_GSV_BASE_URL,
  DEFAULT_GSV_PARAMS,
  GsvClient,
  fireflyProfile,
  resolveVoiceProfile,
  synthesizeChapter,
} from "../src/index.js";

const baseUrl = process.env["GSV_BASE_URL"] ?? DEFAULT_GSV_BASE_URL;
const cacheDir = process.env["TTS_CACHE_DIR"] ?? "D:\\cache\\vibe-video\\tts";
const text = process.argv[2] ?? "为什么天空是蓝的？不是因为反射海洋。而是瑞利散射。";

const voice = resolveVoiceProfile(fireflyProfile(), DEFAULT_GSV_PARAMS);
const client = new GsvClient({
  baseUrl,
  attemptTimeoutMs: 180_000,
  totalTimeoutMs: 600_000,
});

console.log(
  JSON.stringify(
    {
      baseUrl,
      cacheDir,
      profile: {
        profileId: voice.profileId,
        engineBuild: voice.engineBuild,
        voiceVersion: voice.voiceVersion,
        configHash: voice.configHash,
        refAudioSampleRate: voice.refAudioSampleRate,
        gpt: voice.hashes.gpt.sha256,
        sovits: voice.hashes.sovits.sha256,
        refAudio: voice.hashes.refAudio.sha256,
      },
      text,
    },
    null,
    2,
  ),
);

const run = (label: string) =>
  synthesizeChapter(
    { chapterId: "ch01", text, voice },
    {
      client,
      cacheDir,
      useGpuLock: true,
      onProgress: (event) => {
        if (event.type === "segment-start") {
          console.log(`[${label}] synth segment #${event.index}`);
        }
      },
    },
  );

const firstCalls = client.httpCalls;
const first = await run("first");
const firstHttpCalls = client.httpCalls - firstCalls;

const secondCalls = client.httpCalls;
const second = await run("second");
const secondHttpCalls = client.httpCalls - secondCalls;

const summary = {
  wavPath: first.wavPath,
  chapterKey: first.chapterKey,
  sampleRate: first.sampleRate,
  durationSamples: first.durationSamples,
  durationMs: roundDiv(first.durationSamples * 1000, first.sampleRate),
  segments: first.segments.map((segment) => ({
    id: segment.id,
    text: segment.text,
    startSample: segment.startSample,
    endSample: segment.endSample,
    pauseSamples: segment.pauseSamples,
  })),
  firstRun: {
    synthCalls: first.synthCalls,
    fragmentCount: first.fragmentCount,
    httpCalls: firstHttpCalls,
    synthElapsedMs: first.synthElapsedMs,
    elapsedMs: first.elapsedMs,
    levelCounts: first.levelCounts,
  },
  secondRun: {
    synthCalls: second.synthCalls,
    httpCalls: secondHttpCalls,
    elapsedMs: second.elapsedMs,
  },
  cacheHitZeroCalls: secondHttpCalls === 0,
};

console.log(JSON.stringify(summary, null, 2));

if (secondHttpCalls !== 0) {
  throw new Error(`第二遍本应 0 次 HTTP，实际 ${secondHttpCalls}`);
}
