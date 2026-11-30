import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  WAV_HEADER_BYTES,
  WavFormatError,
  encodeWav,
  parseWav,
  writeWav,
} from "../src/index.js";

const SAMPLE_RATE = 32_000;

test("wav 头：44 字节、RIFF/PCM/mono/16-bit，字段逐个对齐", () => {
  const pcm = new Int16Array([0, 1, -1, 32_767, -32_768, 1_234]);
  const encoded = encodeWav(pcm, SAMPLE_RATE);
  const buffer = Buffer.from(encoded);
  const dataSize = pcm.length * 2;

  assert.ok(encoded instanceof Uint8Array);
  assert.equal(encoded.length, WAV_HEADER_BYTES + dataSize);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.readUInt32LE(4), 36 + dataSize);
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE");
  assert.equal(buffer.toString("ascii", 12, 16), "fmt ");
  assert.equal(buffer.readUInt32LE(16), 16);
  assert.equal(buffer.readUInt16LE(20), 1);
  assert.equal(buffer.readUInt16LE(22), 1);
  assert.equal(buffer.readUInt32LE(24), SAMPLE_RATE);
  assert.equal(buffer.readUInt32LE(28), SAMPLE_RATE * 2);
  assert.equal(buffer.readUInt16LE(32), 2);
  assert.equal(buffer.readUInt16LE(34), 16);
  assert.equal(buffer.toString("ascii", 36, 40), "data");
  assert.equal(buffer.readUInt32LE(40), dataSize);

  for (let i = 0; i < pcm.length; i += 1) {
    assert.equal(buffer.readInt16LE(WAV_HEADER_BYTES + i * 2), pcm[i]);
  }
});

test("wav 往返：编码 → 解析，样本一个不差", () => {
  const pcm = new Int16Array(1_000);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = (i * 7919) % 60_000 - 30_000;

  const parsed = parseWav(encodeWav(pcm, SAMPLE_RATE));
  assert.equal(parsed.sampleRate, SAMPLE_RATE);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.deepEqual(parsed.pcm, pcm);
});

test("writeWav：自动建目录并落盘，读回一致", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-wav-"));
  try {
    const filePath = path.join(dir, "nested", "chapter.wav");
    const pcm = new Int16Array([3, -3, 9, -9]);
    writeWav(filePath, pcm, SAMPLE_RATE);

    const parsed = parseWav(readFileSync(filePath));
    assert.deepEqual(parsed.pcm, pcm);
    assert.equal(parsed.sampleRate, SAMPLE_RATE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseWav：data 后面多字节 → 拒绝（疑似多 fragment 拼接）", () => {
  const valid = encodeWav(new Int16Array([1, 2, 3]), SAMPLE_RATE);
  const withTrailing = Buffer.concat([valid, Buffer.from([0, 0])]);

  assert.throws(
    () => parseWav(withTrailing),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_TRAILING_BYTES",
  );
});

test("parseWav：dataSize=0（流式头）→ 拒绝", () => {
  const broken = Buffer.from(encodeWav(new Int16Array([1, 2, 3]), SAMPLE_RATE));
  broken.writeUInt32LE(0, 40);
  broken.writeUInt32LE(36, 4);

  assert.throws(
    () => parseWav(broken.subarray(0, WAV_HEADER_BYTES)),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_EMPTY_DATA",
  );
});

test("parseWav：立体声 / 8-bit → 拒绝", () => {
  const stereo = Buffer.from(encodeWav(new Int16Array([1, 2, 3, 4]), SAMPLE_RATE));
  stereo.writeUInt16LE(2, 22);
  assert.throws(
    () => parseWav(stereo),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_UNSUPPORTED_FORMAT",
  );

  const eightBit = Buffer.from(encodeWav(new Int16Array([1, 2, 3, 4]), SAMPLE_RATE));
  eightBit.writeUInt16LE(8, 34);
  assert.throws(
    () => parseWav(eightBit),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_UNSUPPORTED_FORMAT",
  );
});

test("parseWav：两个 data chunk → 拒绝", () => {
  const pcm = new Int16Array([1, 2, 3, 4]);
  const first = Buffer.from(encodeWav(pcm, SAMPLE_RATE));
  // 在文件尾部再贴一个完整 data chunk，并同步 RIFF 长度。
  const extra = Buffer.alloc(8 + 4);
  extra.write("data", 0, "ascii");
  extra.writeUInt32LE(4, 4);
  extra.writeInt16LE(7, 8);
  extra.writeInt16LE(8, 10);

  const combined = Buffer.concat([first, extra]);
  combined.writeUInt32LE(combined.length - 8, 4);

  assert.throws(
    () => parseWav(combined),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_MULTIPLE_DATA",
  );
});

test("encodeWav：拒绝空采样率区间外的值与非 Int16Array", () => {
  assert.throws(() => encodeWav(new Int16Array([1]), 7_999), /sampleRate/);
  assert.throws(() => encodeWav(new Int16Array([1]), 192_001), /sampleRate/);
  assert.throws(
    () => encodeWav(new Float32Array([0.1]) as unknown as Int16Array, SAMPLE_RATE),
    /Int16Array/,
  );
});

test("encodeWav：同 PCM 同采样率 → 字节完全相同（纯函数）", () => {
  const pcm = new Int16Array(1_000);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = (i * 7919) % 60_000 - 30_000;

  const first = encodeWav(pcm, SAMPLE_RATE);
  const second = encodeWav(Int16Array.from(pcm), SAMPLE_RATE);
  assert.deepEqual(Buffer.from(first), Buffer.from(second));

  // 输入不被修改。
  assert.equal(pcm[0], (0 * 7919) % 60_000 - 30_000);
});

test("encodeWav：空 PCM → 合法 44 字节头（dataSize=0），parseWav 拒绝空数据", () => {
  const encoded = encodeWav(new Int16Array(0), SAMPLE_RATE);
  const buffer = Buffer.from(encoded);

  assert.equal(encoded.length, WAV_HEADER_BYTES);
  assert.equal(buffer.readUInt32LE(4), 36);
  assert.equal(buffer.readUInt32LE(40), 0);
  assert.throws(
    () => parseWav(encoded),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_EMPTY_DATA",
  );
});

test("parseWav：奇数 data 长度 → 拒绝（16-bit PCM 必须是偶数）", () => {
  const pcm = new Int16Array([1, 2]);
  const buffer = Buffer.from(encodeWav(pcm, SAMPLE_RATE));
  // 手工把 data 声明成 3 字节、文件也补到 3 字节，模拟损坏文件。
  const broken = Buffer.concat([buffer.subarray(0, WAV_HEADER_BYTES), Buffer.from([0, 0, 0])]);
  broken.writeUInt32LE(39, 4);
  broken.writeUInt32LE(3, 40);

  assert.throws(
    () => parseWav(broken),
    (error: unknown) =>
      error instanceof WavFormatError && error.code === "WAV_UNSUPPORTED_FORMAT",
  );
});
