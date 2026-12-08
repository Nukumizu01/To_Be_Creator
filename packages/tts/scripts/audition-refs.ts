/**
 * 参考音 A/B 试听：同一段文本，逐条参考音各合成一遍。
 *
 * 用法（先启动对应 profile 的 GPT-SoVITS）：
 *   pnpm --filter @video/tts audition:refs firefly "很多人以为，效率是把时间塞满。"
 *
 * 产物：
 *   <TTS_CACHE_DIR>/audition/<profile>/<emotion>.wav
 *   <TTS_CACHE_DIR>/audition/<profile>/summary.json
 *
 * 只换参考音，不换切句、不换参数；听的是句尾走向、语速、呼吸感和重音。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { roundDiv } from "@video/spec";

import {
  DEFAULT_GSV_BASE_URL,
  DEFAULT_GSV_PARAMS,
  GsvClient,
  getVoiceProfile,
  refVoicesOf,
  resolveBaseParams,
  resolveVoiceProfile,
  withGpuLock,
  writeWav,
} from "../src/index.js";

const args = process.argv.slice(2).filter((arg) => arg !== "--");

function takeFlag(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  args.splice(index, 2);
  return value;
}

const only = takeFlag("--only");
const outFlag = takeFlag("--out");
const seedRaw = takeFlag("--seed");
const profileName = args[0] === "silverwolf" ? "silverwolf" : "firefly";
const text =
  args[1] ??
  "很多人以为，效率是把时间塞满。其实，真正拉开差距的，是你敢不敢停下来。";
const cacheDir = process.env["TTS_CACHE_DIR"] ?? "D:\\cache\\vibe-video\\tts";
const outDir = outFlag ?? args[2] ?? path.join(cacheDir, "audition", profileName);
const baseUrl = process.env["GSV_BASE_URL"] ?? DEFAULT_GSV_BASE_URL;

const seed = seedRaw === undefined ? undefined : Number(seedRaw);
if (seed !== undefined && !Number.isInteger(seed)) {
  throw new RangeError(`--seed 必须是整数，实际 ${seedRaw}`);
}
const params = resolveBaseParams({
  ...DEFAULT_GSV_PARAMS,
  ...(seed === undefined ? {} : { seed }),
});

const voice = resolveVoiceProfile(getVoiceProfile(profileName), params);
const voices = refVoicesOf(voice);
const client = new GsvClient({
  baseUrl,
  attemptTimeoutMs: 180_000,
  totalTimeoutMs: 600_000,
});

mkdirSync(outDir, { recursive: true });

interface AuditionItem {
  readonly emotion: string;
  readonly refAudioPath: string;
  readonly promptText: string;
  readonly wavPath: string;
  readonly durationMs: number;
  readonly level: number;
}

const summary: AuditionItem[] = [];

await withGpuLock(
  {
    lockPath: path.join(cacheDir, "gpu.lock"),
    owner: `audition:${voice.profileId}`,
    timeoutMs: 10 * 60 * 1000,
  },
  async () => {
    for (const [emotion, refVoice] of Object.entries(voices)) {
      if (refVoice === undefined) continue;
      if (only !== undefined && emotion !== only) continue;
      const result = await client.synthesize({
        text,
        voice: refVoice,
        params,
      });
      const wavPath = path.join(outDir, `${emotion}.wav`);
      writeWav(wavPath, result.pcm, result.sampleRate);
      summary.push({
        emotion,
        refAudioPath: refVoice.refAudioPath,
        promptText: refVoice.promptText,
        wavPath,
        durationMs: roundDiv(result.pcm.length * 1000, result.sampleRate),
        level: result.level,
      });
      console.log(`[${emotion}] ${wavPath}`);
    }
  },
);

writeFileSync(
  path.join(outDir, "summary.json"),
  `${JSON.stringify(summary, null, 2)}\n`,
  "utf8",
);

console.log(
  JSON.stringify(
    {
      profile: voice.profileId,
      defaultRef: voice.defaultRef,
      baseUrl,
      outDir,
      text,
      seed: params.seed,
      summary,
    },
    null,
    2,
  ),
);
