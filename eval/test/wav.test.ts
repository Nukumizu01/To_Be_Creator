import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { encodeWav } from "@video/tts";

import { writeWav } from "../src/render/wav.js";

test("eval 占位 wav：44 字节头 / PCM16 / mono / 采样率 / data size 与 @video/tts 一致", () => {
  const samples = Int16Array.from([0, 1, -1, 32_767, -32_768]);
  const bytes = encodeWav(samples, 32_000);
  const buffer = Buffer.from(bytes);

  assert.equal(bytes.length, 44 + samples.length * 2);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.readUInt32LE(4), 36 + samples.length * 2);
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE");
  assert.equal(buffer.readUInt16LE(20), 1);
  assert.equal(buffer.readUInt16LE(22), 1);
  assert.equal(buffer.readUInt32LE(24), 32_000);
  assert.equal(buffer.readUInt32LE(28), 64_000);
  assert.equal(buffer.readUInt16LE(34), 16);
  assert.equal(buffer.readUInt32LE(40), samples.length * 2);
});

test("eval writeWav：落盘字节与 encodeWav 完全一致，空 PCM 仍是 44 字节头", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "eval-wav-"));
  try {
    const samples = Int16Array.from([0, 1, -1]);
    const file = path.join(dir, "voice.wav");
    writeWav(file, samples, 16_000);
    assert.deepEqual(readFileSync(file), Buffer.from(encodeWav(samples, 16_000)));

    const empty = path.join(dir, "empty.wav");
    writeWav(empty, new Int16Array(0), 16_000);
    const emptyBytes = readFileSync(empty);
    assert.equal(emptyBytes.length, 44);
    assert.equal(emptyBytes.readUInt32LE(40), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
