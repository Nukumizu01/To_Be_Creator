/**
 * 真实一句 SilverWolf 合成（v2Pro 验收用）。
 *
 * 前置：用仓库配置启动：
 *   pnpm --filter @video/tts gsv:serve -- silverwolf 9880
 *
 * 用法：
 *   pnpm --filter @video/tts smoke:silverwolf
 */

import { roundDiv } from "@video/spec";

import {
  DEFAULT_GSV_BASE_URL,
  DEFAULT_GSV_PARAMS,
  GsvClient,
  resolveVoiceProfile,
  silverWolfProfile,
  synthesizeChapter,
} from "../src/index.js";

const baseUrl = process.env["GSV_BASE_URL"] ?? DEFAULT_GSV_BASE_URL;
const cacheDir = process.env["TTS_CACHE_DIR"] ?? "D:\\cache\\vibe-video\\tts";
const text = process.argv[2] ?? "哟，感觉你挺不错的呀，那颗星核。";

const voice = resolveVoiceProfile(silverWolfProfile(), DEFAULT_GSV_PARAMS);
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

const callsBefore = client.httpCalls;
const first = await synthesizeChapter(
  { chapterId: "ch01", text, voice },
  {
    client,
    cacheDir,
    useGpuLock: true,
    onProgress: (event) => {
      if (event.type === "segment-start") {
        console.log(`[first] synth segment #${event.index}`);
      }
    },
  },
);
const firstHttpCalls = client.httpCalls - callsBefore;

const secondCalls = client.httpCalls;
const second = await synthesizeChapter(
  { chapterId: "ch01", text, voice },
  { client, cacheDir, useGpuLock: true },
);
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
