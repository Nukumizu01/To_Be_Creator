/**
 * 长文本 TTS 实测：新的 neutral 参考音 + 当前切句/裁剪/压缩策略。
 *
 * 用法（先启动 firefly 引擎）：
 *   pnpm --filter @video/tts test:long
 *
 * 产物：
 *   <TTS_CACHE_DIR>/chapters/<rate>/<chapterKey>.wav
 *   <TTS_CACHE_DIR>/reports/long-text.summary.json
 *
 * 第二遍会再跑一次，验证章缓存 0 次 HTTP。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { roundDiv } from "@video/spec";

import {
  DEFAULT_GSV_BASE_URL,
  DEFAULT_GSV_PARAMS,
  GsvClient,
  fireflyProfile,
  refVoicesOf,
  resolveVoiceProfile,
  synthesizeChapter,
} from "../src/index.js";

const LONG_TEXT =
  "你有没有发现，越努力，反而越焦虑？" +
  "不是因为你不够拼，而是因为你在用战术上的勤奋，掩盖战略上的懒惰。" +
  "很多人每天把时间塞得满满的：早起打卡、通勤听课、午休回消息、晚上还要再学一小时。" +
  "看起来很努力，但一年过去，真正拿得出手的成果，几乎没有！" +
  "问题出在哪？" +
  "出在你把“忙”当成了“进步”，把“输入”当成了“成长”。" +
  "真正的差距，往往不是谁更努力，而是谁更早想清楚：什么事值得做，什么事可以不做。" +
  "所以，从今天开始，试着给自己留一点空白。" +
  "停下来，不是偷懒，而是为了让下一步走得更准。" +
  "你可能会问：那具体怎么做？" +
  "很简单，每天只挑一件最重要的事，做完它，再处理别的。" +
  "剩下的时间，允许自己慢一点……" +
  "因为真正拉开差距的，从来不是你做了多少，而是你做对了多少。";

const cacheDir = process.env["TTS_CACHE_DIR"] ?? "D:\\cache\\vibe-video\\tts";
const baseUrl = process.env["GSV_BASE_URL"] ?? DEFAULT_GSV_BASE_URL;

const resolved = resolveVoiceProfile(fireflyProfile(), DEFAULT_GSV_PARAMS);
const voiceRefs = refVoicesOf(resolved);
const client = new GsvClient({
  baseUrl,
  attemptTimeoutMs: 180_000,
  totalTimeoutMs: 900_000,
});

const input = {
  chapterId: "long01",
  text: LONG_TEXT,
  voice: resolved,
  voiceRefs,
  defaultEmotion: "neutral" as const,
};

console.log(
  JSON.stringify(
    {
      action: "start",
      profileId: resolved.profileId,
      baseUrl,
      cacheDir,
      chars: [...LONG_TEXT].length,
      spokenChars: [...LONG_TEXT].length, // 仅日志用，真正口径以 splitText 为准
      refs: Object.keys(voiceRefs),
    },
    null,
    2,
  ),
);

const run = async (label: string) => {
  const startedAt = Date.now();
  const result = await synthesizeChapter(input, {
    client,
    cacheDir,
    onProgress: (event) => {
      if (event.type === "segment-done") {
        console.log(
          `[${label}] #${String(event.index + 1).padStart(2, "0")} ` +
            `level=${event.level} seed=${event.seed} ` +
            `pauses=${event.compressedPauses} removed=${event.removedPauseSamples}`,
        );
      }
    },
  });
  return { result, elapsedMs: Date.now() - startedAt };
};

const first = await run("first");
const second = await run("second");

const report = {
  profileId: resolved.profileId,
  voiceVersion: resolved.voiceVersion,
  text: LONG_TEXT,
  chars: [...LONG_TEXT].length,
  wavPath: first.result.wavPath,
  chapterKey: first.result.chapterKey,
  sampleRate: first.result.sampleRate,
  durationSamples: first.result.durationSamples,
  durationMs: roundDiv(first.result.durationSamples * 1000, first.result.sampleRate),
  segments: first.result.segments.map((segment, index) => ({
    id: segment.id,
    text: segment.text,
    refId: first.result.refIds[index],
    startMs: roundDiv(segment.startSample * 1000, first.result.sampleRate),
    endMs: roundDiv(segment.endSample * 1000, first.result.sampleRate),
    durationMs: roundDiv(
      (segment.endSample - segment.startSample) * 1000,
      first.result.sampleRate,
    ),
    pauseMs: roundDiv(segment.pauseSamples * 1000, first.result.sampleRate),
  })),
  firstRun: {
    synthCalls: first.result.synthCalls,
    segmentCacheHits: first.result.segmentCacheHits,
    httpCalls: first.result.httpCalls,
    fragmentCount: first.result.fragmentCount,
    levelCounts: first.result.levelCounts,
    synthElapsedMs: first.result.synthElapsedMs,
    elapsedMs: first.elapsedMs,
  },
  secondRun: {
    synthCalls: second.result.synthCalls,
    httpCalls: second.result.httpCalls,
    elapsedMs: second.elapsedMs,
    cacheHitZeroCalls: second.result.httpCalls === 0,
  },
};

const reportDir = path.join(cacheDir, "reports");
mkdirSync(reportDir, { recursive: true });
const reportPath = path.join(reportDir, "long-text.summary.json");
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(JSON.stringify({ ...report, reportPath }, null, 2));
