import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_GSV_PARAMS,
  GsvClient,
  GsvError,
  RETRY_LADDER,
  detectRepetition,
  detectTruncation,
  encodeWav,
  splitForRetry,
  type SynthVoice,
} from "../src/index.js";
import {
  gappedTone,
  sendJson,
  sendWav,
  sleep,
  startMockServer,
  tone,
} from "./runtime-mock-server.js";

const SAMPLE_RATE = 32_000;

const VOICE: SynthVoice = {
  profileId: "vp_test",
  voiceVersion: "sha256:test",
  refAudioPath: "D:/gpt-sovits/ref.wav",
  promptText: "参考文本",
  promptLang: "zh",
  textLang: "zh",
};

test("1 fragment：按 api_v2 字段发请求，返回 int16", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, Int16Array.from([0, 1, -1, 32_767, -32_768, 1_234]), SAMPLE_RATE);
  });
  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await client.synthesize({ text: "你好。", voice: VOICE });

    assert.equal(result.fragmentCount, 1);
    assert.equal(result.sampleRate, SAMPLE_RATE);
    assert.equal(result.level, 0);
    assert.equal(result.levelName, "base");
    assert.equal(result.httpCalls, 1);
    assert.equal(result.attempts.length, 1);
    assert.deepEqual(
      [...result.pcm],
      [0, 1, -1, 32_767, -32_768, 1_234],
    );

    const body = server.requests[0]!.body;
    assert.equal(body["text"], "你好。");
    assert.equal(body["text_lang"], "zh");
    assert.equal(body["prompt_lang"], "zh");
    assert.equal(body["ref_audio_path"], VOICE.refAudioPath);
    assert.equal(body["text_split_method"], "cut0");
    assert.equal(body["fragment_interval"], 0);
    assert.equal(body["batch_size"], 1);
    assert.equal(body["repetition_penalty"], 1.35);
    assert.equal(body["media_type"], "wav");
    assert.equal(body["streaming_mode"], 0);
    assert.equal(body["speed_factor"], 1);
  } finally {
    await server.close();
  }
});

test("重复：第 1 级判定复读 → 第 2 级 penalty/温度重试后成功", async () => {
  const server = await startMockServer((_request, response, index) => {
    if (index === 0) {
      // 9 个字，5s 音频，中间 1s 静音：典型复读特征。
      sendWav(response, gappedTone(5 * SAMPLE_RATE, SAMPLE_RATE, SAMPLE_RATE), SAMPLE_RATE);
      return;
    }
    sendWav(response, tone(16_000), SAMPLE_RATE);
  });

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await client.synthesize({ text: "这是一句测试文本。", voice: VOICE });

    assert.equal(result.level, 1);
    assert.equal(result.levelName, "penalty-temperature");
    assert.equal(result.httpCalls, 2);
    assert.equal(result.repetitionSuspected, false);
    assert.equal(result.attempts.length, 2);
    assert.equal(result.attempts[0]!.repetition, true);
    assert.equal(result.attempts[0]!.ok, false);
    assert.equal(result.attempts[1]!.ok, true);

    assert.equal(server.requests[1]!.body["repetition_penalty"], 1.5);
    assert.equal(server.requests[1]!.body["temperature"], 0.7);
  } finally {
    await server.close();
  }
});

test("超时：单次超时走完四级阶梯，最终 GSV_TIMEOUT 且 retryable=false", async () => {
  const server = await startMockServer(async (_request, response) => {
    await sleep(400);
    if (!response.destroyed) sendWav(response, tone(1_000), SAMPLE_RATE);
  });

  try {
    const client = new GsvClient({
      baseUrl: server.url,
      attemptTimeoutMs: 40,
      totalTimeoutMs: 5_000,
    });

    await assert.rejects(
      () => client.synthesize({ text: "超时测试。", voice: VOICE }),
      (error: unknown) => {
        assert.ok(error instanceof GsvError);
        assert.equal(error.code, "GSV_TIMEOUT");
        assert.equal(error.retryable, false);
        assert.equal(error.attempts.length, 4);
        for (const attempt of error.attempts) {
          assert.equal(attempt.errorCode, "GSV_TIMEOUT");
        }
        return true;
      },
    );
    assert.equal(client.httpCalls, 4);
  } finally {
    await server.close();
  }
});

test("400 参数错误：不消耗重试阶梯", async () => {
  const server = await startMockServer((_request, response) => {
    sendJson(response, 400, { message: "text_lang is required" });
  });
  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    await assert.rejects(
      () => client.synthesize({ text: "参数错误。", voice: VOICE }),
      (error: unknown) => {
        assert.ok(error instanceof GsvError);
        assert.equal(error.code, "GSV_HTTP_ERROR");
        assert.equal(error.retryable, false);
        assert.equal(error.status, 400);
        return true;
      },
    );
    assert.equal(client.httpCalls, 1);
  } finally {
    await server.close();
  }
});

test("400 tts failed：属于可重试的生成失败", async () => {
  const server = await startMockServer((_request, response) => {
    sendJson(response, 400, { message: "tts failed", Exception: "CUDA out of memory" });
  });
  try {
    const client = new GsvClient({
      baseUrl: server.url,
      attemptTimeoutMs: 2_000,
      maxLevel: 1,
    });
    await assert.rejects(
      () => client.synthesize({ text: "生成失败。", voice: VOICE }),
      (error: unknown) => {
        assert.ok(error instanceof GsvError);
        assert.equal(error.code, "GSV_HTTP_ERROR");
        assert.equal(error.retryable, false, "阶梯走完后对外不再可重试");
        assert.equal(error.attempts.length, 2);
        return true;
      },
    );
    assert.equal(client.httpCalls, 2);
  } finally {
    await server.close();
  }
});

test("响应多出字节 → GSV_FRAGMENT_MISMATCH", async () => {
  const server = await startMockServer((_request, response) => {
    const body = Buffer.concat([encodeWav(tone(1_000), SAMPLE_RATE), Buffer.from([1, 2])]);
    response.writeHead(200, { "content-type": "audio/wav" });
    response.end(body);
  });

  try {
    const client = new GsvClient({
      baseUrl: server.url,
      attemptTimeoutMs: 2_000,
      maxLevel: 0,
    });
    await assert.rejects(
      () => client.synthesize({ text: "多片段。", voice: VOICE }),
      (error: unknown) => {
        assert.ok(error instanceof GsvError);
        assert.equal(error.code, "GSV_FRAGMENT_MISMATCH");
        return true;
      },
    );
  } finally {
    await server.close();
  }
});

test("采样率不一致：直接报 GSV_SAMPLE_RATE_MISMATCH，不重试", async () => {
  const server = await startMockServer((_request, response) => {
    sendWav(response, tone(1_000), 16_000);
  });
  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    await assert.rejects(
      () => client.synthesize({ text: "采样率。", voice: VOICE }),
      (error: unknown) => {
        assert.ok(error instanceof GsvError);
        assert.equal(error.code, "GSV_SAMPLE_RATE_MISMATCH");
        assert.equal(error.retryable, false);
        return true;
      },
    );
    assert.equal(client.httpCalls, 1);
  } finally {
    await server.close();
  }
});

test("第 3 级句内再切：前两级都复读后，切成两块分别合成", async () => {
  const server = await startMockServer((_request, response, index) => {
    if (index < 2) {
      sendWav(response, gappedTone(5 * SAMPLE_RATE, SAMPLE_RATE, SAMPLE_RATE), SAMPLE_RATE);
      return;
    }
    sendWav(response, tone(16_000), SAMPLE_RATE);
  });

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await client.synthesize({
      text: "第一句话在这里。第二句话也在这里。",
      voice: VOICE,
    });

    assert.equal(result.level, 2);
    assert.equal(result.levelName, "resplit");
    assert.equal(result.httpCalls, 4);
    assert.equal(server.requests[2]!.body["text"], "第一句话在这里。");
    assert.equal(server.requests[3]!.body["text"], "第二句话也在这里。");
    for (const request of server.requests.slice(2)) {
      assert.equal(request.body["text_split_method"], "cut0");
      assert.equal(request.body["fragment_interval"], 0);
    }
  } finally {
    await server.close();
  }
});

test("四级阶梯：顺序固定，最后一级 speed 0.95", () => {
  assert.deepEqual(
    RETRY_LADDER.map((step) => step.name),
    ["base", "penalty-temperature", "resplit", "speed-0.95"],
  );
  assert.equal(RETRY_LADDER[1]!.repetitionPenalty, 1.5);
  assert.equal(RETRY_LADDER[1]!.temperature, 0.7);
  assert.equal(RETRY_LADDER[2]!.resplit, true);
  assert.equal(RETRY_LADDER[3]!.speedFactor, 0.95);
});

test("detectRepetition：正常短句不误判，段内长静音/超长判复读", () => {
  const normal = detectRepetition(tone(1_600), SAMPLE_RATE, "你好。");
  assert.equal(normal.suspected, false);

  const gapped = detectRepetition(
    gappedTone(3 * SAMPLE_RATE, SAMPLE_RATE, SAMPLE_RATE),
    SAMPLE_RATE,
    "这是一句测试文本。",
  );
  assert.equal(gapped.suspected, true);
  assert.ok(gapped.maxInternalGapSamples >= SAMPLE_RATE);

  const overlong = detectRepetition(
    tone(5 * SAMPLE_RATE),
    SAMPLE_RATE,
    "这是四个字。",
  );
  assert.equal(overlong.suspected, true);
});

test("detectRepetition：文本里有逗号时，句内长停顿不误判为复读", () => {
  const gapped = detectRepetition(
    gappedTone(5 * SAMPLE_RATE, SAMPLE_RATE, SAMPLE_RATE),
    SAMPLE_RATE,
    "这是一句，带逗号的文本。",
  );
  assert.equal(gapped.suspected, false);
});

test("detectTruncation：16 字只回 520ms 判截断，正常 4s 不判", () => {
  const text = "真正拉开差距的是你敢不敢停下来。";
  const short = detectTruncation(tone(16_640), SAMPLE_RATE, text);
  assert.equal(short.suspected, true);

  const normal = detectTruncation(tone(4 * SAMPLE_RATE), SAMPLE_RATE, text);
  assert.equal(normal.suspected, false);

  // 语气词太短，不误伤。
  const interjection = detectTruncation(tone(500), SAMPLE_RATE, "嗯。");
  assert.equal(interjection.suspected, false);
});

test("截断：第 1 级只回 520ms → 第 2 级重试后成功", async () => {
  const server = await startMockServer((_request, response, index) => {
    if (index === 0) {
      sendWav(response, tone(16_640), SAMPLE_RATE);
      return;
    }
    sendWav(response, tone(4 * SAMPLE_RATE), SAMPLE_RATE);
  });

  try {
    const client = new GsvClient({ baseUrl: server.url, attemptTimeoutMs: 2_000 });
    const result = await client.synthesize({
      text: "真正拉开差距的是你敢不敢停下来。",
      voice: VOICE,
    });

    assert.equal(result.level, 1);
    assert.equal(result.levelName, "penalty-temperature");
    assert.equal(result.truncationSuspected, false);
    assert.equal(result.attempts[0]!.ok, false);
    assert.equal(result.attempts[0]!.truncated, true);
    assert.equal(result.attempts[1]!.ok, true);
    assert.equal(result.httpCalls, 2);
  } finally {
    await server.close();
  }
});

test("splitForRetry：无标点按 code point 对半切，拼回原文", () => {
  const text = "一二三四五六七八九十一二三四五六七八九十";
  const pieces = splitForRetry(text);
  assert.equal(pieces.length, 2);
  assert.equal(pieces.join(""), text);
  assert.equal([...pieces[0]!].length, 10);
  assert.equal([...pieces[1]!].length, 10);
});

test("splitForRetry：有标点时按标点合并到 ≤16 字，拼回原文", () => {
  const text = "第一句话在这里。第二句话也在这里。第三句。";
  const pieces = splitForRetry(text);
  assert.ok(pieces.length >= 2);
  assert.equal(pieces.join(""), text);
  for (const piece of pieces) {
    assert.ok(piece.length > 0);
  }
});

test("默认参数：三条固定项不可被覆盖", () => {
  assert.equal(DEFAULT_GSV_PARAMS.textSplitMethod, "cut0");
  assert.equal(DEFAULT_GSV_PARAMS.fragmentInterval, 0);
  assert.equal(DEFAULT_GSV_PARAMS.batchSize, 1);
  assert.equal(DEFAULT_GSV_PARAMS.repetitionPenalty, 1.35);
});
