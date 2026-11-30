import assert from "node:assert/strict";
import { test } from "node:test";

import { encodeWav as encodePcmWav } from "@video/tts";

import { encodeWav } from "../scripts/wav.js";

test("render demo wav：复用 @video/tts 头，44 字节 / PCM16 / mono / 采样率 / data size", () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const encoded = encodeWav({ sampleRate: 32_000, channels: 1, samples });
  const buffer = Buffer.from(encoded);

  assert.equal(buffer.length, 44 + samples.length * 2);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.readUInt32LE(4), 36 + samples.length * 2);
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE");
  assert.equal(buffer.readUInt16LE(20), 1);
  assert.equal(buffer.readUInt16LE(22), 1);
  assert.equal(buffer.readUInt32LE(24), 32_000);
  assert.equal(buffer.readUInt32LE(28), 32_000 * 2);
  assert.equal(buffer.readUInt16LE(34), 16);
  assert.equal(buffer.readUInt32LE(40), samples.length * 2);
});

test("render demo wav：与 @video/tts 的 PCM16 字节完全一致", () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const expectedPcm = Int16Array.from([0, 16_384, -16_383, 32_767, -32_767]);

  assert.deepEqual(
    Buffer.from(encodeWav({ sampleRate: 32_000, channels: 1, samples })),
    Buffer.from(encodePcmWav(expectedPcm, 32_000)),
  );
});

test("render demo wav：立体声直接拒绝，不偷偷改头", () => {
  assert.throws(
    () => encodeWav({ sampleRate: 32_000, channels: 2, samples: new Float32Array(8) }),
    /单声道/,
  );
});
