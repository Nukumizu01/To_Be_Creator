import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  GsvClient,
  chapterAudioPath,
  parseWav,
  sumSegmentSamples,
  synthesizeChapter,
  type SynthVoice,
} from "../src/index.js";
import { sendWav, startMockServer, tone } from "./runtime-mock-server.js";

const SAMPLE_RATE = 32_000;
const SEGMENT_SAMPLES = 3_200;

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
