import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  GsvClient,
  TtsRuntimeError,
  chapterAudioPath,
  parseWav,
  sumSegmentSamples,
  synthesizeChapter,
  type SynthVoice,
} from "../src/index.js";
import { gappedTone, sendWav, startMockServer, tone } from "./runtime-mock-server.js";

const SAMPLE_RATE = 32_000;
const SEGMENT_SAMPLES = 16_000;

const VOICE: SynthVoice = {
  profileId: "vp_test",
  voiceVersion: "sha256:test",
  refAudioPath: "D:/gpt-sovits/ref.wav",
  promptText: "参考文本",
  promptLang: "zh",
  textLang: "zh",
};

function tempCache(): string {
  return mkdtempSync(path.join(tmpdir(), "tts-pipeline-"));
}

test("一条 chapter：split → synth → trim → concat，账本闭合、wav 落盘", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(SEGMENT_SAMPLES), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await synthesizeChapter(
      {
        chapterId: "ch01",
        text: "天空是蓝的。不是因为反射海洋。",
        voice: VOICE,
      },
      { client, cacheDir, useGpuLock: false },
    );

    assert.equal(result.segments.length, 2);
    assert.equal(result.synthCalls, 2);
    assert.equal(result.fragmentCount, 2);
    assert.equal(result.segmentCacheHits, 0);
    assert.equal(result.httpCalls, 2);
    assert.equal(result.durationSamples, result.pcm.length);
    assert.equal(sumSegmentSamples(result.segments), result.durationSamples);
    assert.equal(result.segments[0]!.id, "s001");
    assert.equal(result.segments[1]!.id, "s002");
    assert.equal(result.segments[0]!.startSample, 0);
    assert.equal(result.segments[1]!.pauseSamples, 0);
    assert.ok(Number.isInteger(result.elapsedMs));

    assert.equal(result.wavPath, chapterAudioPath(cacheDir, result.chapterKey, result.sampleRate));
    assert.ok(existsSync(result.wavPath));
    const parsed = parseWav(readFileSync(result.wavPath));
    assert.equal(parsed.pcm.length, result.durationSamples);
    assert.deepEqual(parsed.pcm, result.pcm);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("章缓存命中：第二次 0 次 HTTP，0 次合成", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(SEGMENT_SAMPLES), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const input = {
      chapterId: "ch01",
      text: "天空是蓝的。不是因为反射海洋。",
      voice: VOICE,
    };
    const first = await synthesizeChapter(input, { client, cacheDir, useGpuLock: false });
    const callsAfterFirst = server.requests.length;

    const second = await synthesizeChapter(input, { client, cacheDir, useGpuLock: false });
    assert.equal(server.requests.length, callsAfterFirst);
    assert.equal(second.httpCalls, 0);
    assert.equal(second.synthCalls, 0);
    assert.equal(second.fragmentCount, 0);
    assert.equal(second.chapterKey, first.chapterKey);
    assert.deepEqual(second.pcm, first.pcm);
    assert.deepEqual(second.segments, first.segments);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("删掉章缓存后仍命中段缓存：0 次 HTTP，重拼账本一致", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(SEGMENT_SAMPLES), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const input = { chapterId: "ch01", text: "天空是蓝的。不是因为反射海洋。", voice: VOICE };
    const first = await synthesizeChapter(input, { client, cacheDir, useGpuLock: false });

    rmSync(path.join(cacheDir, "chapters"), { recursive: true, force: true });
    const callsBefore = server.requests.length;

    const second = await synthesizeChapter(input, { client, cacheDir, useGpuLock: false });
    assert.equal(server.requests.length, callsBefore);
    assert.equal(second.httpCalls, 0);
    assert.equal(second.synthCalls, 0);
    assert.equal(second.fragmentCount, 0);
    assert.equal(second.segmentCacheHits, 2);
    assert.deepEqual(second.segments, first.segments);
    assert.deepEqual(second.pcm, first.pcm);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("只跑 dirty：改第 2 句只合成 s002", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(SEGMENT_SAMPLES), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    await synthesizeChapter(
      { chapterId: "ch01", text: "天空是蓝的。不是因为反射海洋。", voice: VOICE },
      { client, cacheDir, useGpuLock: false },
    );
    const callsBefore = server.requests.length;

    const changed = await synthesizeChapter(
      { chapterId: "ch01", text: "天空是蓝的。而是瑞利散射。", voice: VOICE },
      { client, cacheDir, useGpuLock: false },
    );

    assert.equal(changed.synthCalls, 1);
    assert.equal(changed.fragmentCount, 1);
    assert.equal(changed.segmentCacheHits, 1);
    assert.equal(changed.httpCalls, 1);
    assert.deepEqual(changed.dirtySegmentIds, ["s002"]);
    assert.equal(server.requests.length, callsBefore + 1);
    assert.equal(server.requests.at(-1)!.body["text"], "而是瑞利散射。");
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("55 段：Σ(end-start+pause) === durationSamples === pcm.length，误差 0", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(SEGMENT_SAMPLES), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const text = "天空是蓝的。".repeat(55);
    const result = await synthesizeChapter(
      { chapterId: "ch01", text, voice: VOICE },
      { client, cacheDir, useGpuLock: false },
    );

    assert.equal(result.segments.length, 55);
    assert.equal(result.durationSamples, result.pcm.length);
    assert.equal(sumSegmentSamples(result.segments), result.durationSamples);
    assert.equal(result.segments[54]!.pauseSamples, 0);

    let direct = 0;
    for (const segment of result.segments) {
      direct += segment.endSample - segment.startSample + segment.pauseSamples;
    }
    assert.equal(direct - result.durationSamples, 0);

    // 同一句重复 55 次是同一个 segmentKey：只进一次 GPU。
    assert.equal(result.synthCalls, 1);
    assert.equal(result.fragmentCount, 1);
    assert.equal(result.httpCalls, 1);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("空文本在进 GPU 前报错", async () => {
  const cacheDir = tempCache();
  const client = new GsvClient({ baseUrl: "http://127.0.0.1:1", attemptTimeoutMs: 100 });
  try {
    await assert.rejects(
      () =>
        synthesizeChapter(
          { chapterId: "ch01", text: "", voice: VOICE },
          { client, cacheDir, useGpuLock: false },
        ),
      /chapter\.text/,
    );
    assert.equal(client.httpCalls, 0);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("按 emotion 路由参考音：同文本不同 ref 不合并缓存，请求体带对应 ref", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(SEGMENT_SAMPLES), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  const neutral: SynthVoice = {
    ...VOICE,
    voiceVersion: "sha256:neutral",
    refAudioPath: "D:/gpt-sovits/neutral.wav",
    promptText: "中性参考。",
  };
  const serious: SynthVoice = {
    ...VOICE,
    voiceVersion: "sha256:serious",
    refAudioPath: "D:/gpt-sovits/serious.wav",
    promptText: "严肃参考。",
  };

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await synthesizeChapter(
      {
        chapterId: "ch01",
        text: "天空是蓝的。天空是蓝的。",
        voice: neutral,
        voiceRefs: { neutral, serious },
        emotionFor: (_text, index) => (index === 0 ? "neutral" : "serious"),
      },
      { client, cacheDir, useGpuLock: false },
    );

    assert.deepEqual(result.refIds, ["neutral", "serious"]);
    assert.equal(result.synthCalls, 2);
    assert.notEqual(result.segmentKeys[0], result.segmentKeys[1]);
    assert.equal(server.requests[0]!.body["ref_audio_path"], neutral.refAudioPath);
    assert.equal(server.requests[0]!.body["prompt_text"], neutral.promptText);
    assert.equal(server.requests[1]!.body["ref_audio_path"], serious.refAudioPath);
    assert.equal(server.requests[1]!.body["prompt_text"], serious.promptText);

    // 同一个 plan 再跑一次：章缓存命中，0 次 HTTP。
    const callsAfterFirst = server.requests.length;
    const second = await synthesizeChapter(
      {
        chapterId: "ch01",
        text: "天空是蓝的。天空是蓝的。",
        voice: neutral,
        voiceRefs: { neutral, serious },
        emotionFor: (_text, index) => (index === 0 ? "neutral" : "serious"),
      },
      { client, cacheDir, useGpuLock: false },
    );
    assert.equal(server.requests.length, callsAfterFirst);
    assert.equal(second.httpCalls, 0);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("emotion 没有对应参考音：进 GPU 前报 PIPELINE_REF_MISSING", async () => {
  const cacheDir = tempCache();
  const client = new GsvClient({ baseUrl: "http://127.0.0.1:1", attemptTimeoutMs: 100 });
  try {
    await assert.rejects(
      () =>
        synthesizeChapter(
          {
            chapterId: "ch01",
            text: "天空是蓝的。",
            voice: VOICE,
            voiceRefs: { neutral: VOICE },
            emotionFor: () => "serious",
          },
          { client, cacheDir, useGpuLock: false },
        ),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.equal(error.code, "PIPELINE_REF_MISSING");
        return true;
      },
    );
    assert.equal(client.httpCalls, 0);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("截断兜底：同一 seed 四级都过短 → seed+1 重试后成功", async () => {
  // 前 5 次请求（level 0/1/2/3）都回 250ms；第 6 次（seed+1, level 0）回 4s。
  const server = await startMockServer((_request, response, index) => {
    sendWav(response, tone(index <= 4 ? 8_000 : 4 * SAMPLE_RATE), SAMPLE_RATE);
  });
  const cacheDir = tempCache();
  const seeds: number[] = [];

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await synthesizeChapter(
      {
        chapterId: "ch01",
        text: "真正拉开差距的是你敢不敢停下来。",
        voice: VOICE,
      },
      {
        client,
        cacheDir,
        useGpuLock: false,
        onProgress: (event) => {
          if (event.type === "segment-done") seeds.push(event.seed);
        },
      },
    );

    assert.equal(result.segments.length, 1);
    assert.equal(result.httpCalls, 6);
    assert.deepEqual(result.levelCounts, { "0": 1 });
    assert.deepEqual(seeds, [20261130]);
    assert.equal(server.requests[5]!.body["seed"], 20261130);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("软切接缝：模型没停够时补到 200ms，不双重停顿", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(2 * SAMPLE_RATE), SAMPLE_RATE);
  });
  const cacheDir = tempCache();

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await synthesizeChapter(
      {
        chapterId: "ch01",
        text: "这是前半句大约有二十个字需要慢慢说，这是后半句也有二十个字需要慢慢说。",
        voice: VOICE,
      },
      { client, cacheDir, useGpuLock: false },
    );

    assert.equal(result.segments.length, 2);
    assert.equal(result.segments[0]!.pauseKind, "，");
    assert.equal(result.segments[0]!.pauseAfterMs, 200);
    assert.equal(result.segments[0]!.pauseSamples, 6_400);
    assert.equal(result.segments[1]!.startSample, 2 * SAMPLE_RATE + 6_400);
    assert.equal(result.durationSamples, 2 * 2 * SAMPLE_RATE + 6_400);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("句内长静音压缩：1s 逗号停顿压到 300ms", async () => {
  // 5s 音频，第 2s 起 1s 静音；文本带逗号，所以不会被复读检测拦。
  const server = await startMockServer((_request, response) => {
    sendWav(
      response,
      gappedTone(5 * SAMPLE_RATE, 2 * SAMPLE_RATE, SAMPLE_RATE),
      SAMPLE_RATE,
    );
  });
  const cacheDir = tempCache();
  const progress: Array<{ compressedPauses: number; removedPauseSamples: number }> = [];

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await synthesizeChapter(
      {
        chapterId: "ch01",
        text: "这是一句，带逗号的文本。",
        voice: VOICE,
      },
      {
        client,
        cacheDir,
        useGpuLock: false,
        onProgress: (event) => {
          if (event.type === "segment-done") {
            progress.push({
              compressedPauses: event.compressedPauses,
              removedPauseSamples: event.removedPauseSamples,
            });
          }
        },
      },
    );

    assert.equal(result.segments.length, 1);
    assert.equal(result.durationSamples, 5 * SAMPLE_RATE - 24_000);
    assert.deepEqual(progress, [
      { compressedPauses: 1, removedPauseSamples: 24_000 },
    ]);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});
