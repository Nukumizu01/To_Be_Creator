import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseSpec } from "../src/index.js";
import {
  AUDIO_FIXTURE_FRAMES,
  AUDIO_FIXTURE_SAMPLES,
  AUDIO_FIXTURE_SAMPLE_RATE,
  BGM_FIXTURE_PATH,
  VOICE_FIXTURE_PATH,
  encodePcm16Wav,
  renderBgmFixture,
  renderVoiceFixture,
} from "../scripts/audio-fixtures.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = resolve(ROOT, "fixtures");
const ASSETS_FILE = resolve(FIXTURES, "assets.json");
const SPEC_FILE = resolve(FIXTURES, "valid", "spec-1ch-60s.json");

interface WavInfo {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataBytes: number;
  samples: number;
}

function readWav(file: string): WavInfo {
  const bytes = readFileSync(file);
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF", `${file}: 缺 RIFF`);
  assert.equal(bytes.toString("ascii", 8, 12), "WAVE", `${file}: 缺 WAVE`);
  assert.equal(bytes.toString("ascii", 12, 16), "fmt ", `${file}: 缺 fmt`);
  assert.equal(bytes.toString("ascii", 36, 40), "data", `${file}: 缺 data`);

  const dataBytes = bytes.readUInt32LE(40);
  assert.equal(bytes.length, 44 + dataBytes, `${file}: 文件长度与 data 声明不一致`);

  const channels = bytes.readUInt16LE(22);
  return {
    audioFormat: bytes.readUInt16LE(20),
    channels,
    sampleRate: bytes.readUInt32LE(24),
    bitsPerSample: bytes.readUInt16LE(34),
    dataBytes,
    samples: dataBytes / 2 / channels,
  };
}

test("音频 fixture：assets.json 是 sha256 → 相对路径，且每个文件都存在", () => {
  const manifest = JSON.parse(readFileSync(ASSETS_FILE, "utf8")) as Record<string, string>;
  const entries = Object.entries(manifest);
  assert.ok(entries.length >= 2, "至少应有 demo-15s.wav 与 demo-bgm-15s.wav 两条");

  for (const [key, relative] of entries) {
    assert.match(key, /^sha256:[a-f0-9]{64}$/, `非法 asset key: ${key}`);
    assert.equal(isAbsolute(relative), false, `路径必须是 relative: ${relative}`);
    assert.equal(relative.includes(".."), false, `路径不许越出 fixtures/: ${relative}`);

    const file = resolve(FIXTURES, relative);
    assert.ok(existsSync(file), `assets.json 指向不存在的文件: ${relative}`);

    const actual = `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
    assert.equal(actual, key, `${relative}: 内容 hash 与 key 不一致（fixture 漂了，重跑 fixtures:audio）`);
  }

  assert.ok(Object.values(manifest).includes(VOICE_FIXTURE_PATH), "assets.json 缺人声 fixture");
  assert.ok(Object.values(manifest).includes(BGM_FIXTURE_PATH), "assets.json 缺 BGM fixture");
});

test("assets.json 结构锁定：扁平 sha256 → 相对路径，不承载元数据", () => {
  const manifest: unknown = JSON.parse(readFileSync(ASSETS_FILE, "utf8"));
  assert.equal(typeof manifest, "object");
  assert.notEqual(manifest, null);
  assert.equal(Array.isArray(manifest), false, "assets.json 必须是对象，不是数组");

  for (const [key, value] of Object.entries(manifest as Record<string, unknown>)) {
    assert.match(key, /^sha256:[a-f0-9]{64}$/);
    assert.equal(
      typeof value,
      "string",
      `assets.json 只允许 sha256 → 相对路径；${key} 的值不是字符串`,
    );
  }
});

test("人声 fixture：32k / mono / 16bit / 精确 480000 样本（15s @ 30fps）", () => {
  const info = readWav(resolve(FIXTURES, VOICE_FIXTURE_PATH));
  assert.equal(info.audioFormat, 1, "必须是 PCM");
  assert.equal(info.channels, 1, "必须 mono");
  assert.equal(info.sampleRate, AUDIO_FIXTURE_SAMPLE_RATE);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.samples, AUDIO_FIXTURE_SAMPLES);
  assert.equal(
    info.samples,
    (AUDIO_FIXTURE_FRAMES * AUDIO_FIXTURE_SAMPLE_RATE) / 30,
    "480000 必须由 450 帧 × 32000 / 30 精确得出",
  );
});

test("BGM fixture：与 demo-15s.wav 同格式、同样本数", () => {
  const info = readWav(resolve(FIXTURES, BGM_FIXTURE_PATH));
  assert.equal(info.audioFormat, 1);
  assert.equal(info.channels, 1);
  assert.equal(info.sampleRate, AUDIO_FIXTURE_SAMPLE_RATE);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.samples, AUDIO_FIXTURE_SAMPLES);
});

test("音频 fixture 可复现：生成器输出与入库字节完全一致", () => {
  const spec = parseSpec(JSON.parse(readFileSync(SPEC_FILE, "utf8")));
  const generated: Array<[string, Int16Array]> = [
    [VOICE_FIXTURE_PATH, renderVoiceFixture(spec)],
    [BGM_FIXTURE_PATH, renderBgmFixture()],
  ];

  for (const [relative, samples] of generated) {
    const bytes = encodePcm16Wav(samples, AUDIO_FIXTURE_SAMPLE_RATE, 1);
    const checkedIn = readFileSync(resolve(FIXTURES, relative));
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      createHash("sha256").update(checkedIn).digest("hex"),
      `${relative}: 重新生成的字节与入库文件不一致`,
    );
  }
});
