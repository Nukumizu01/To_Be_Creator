/**
 * 生成音频 fixtures 与 assets.json。
 *
 *   pnpm --filter @video/spec fixtures:audio
 *
 * 产物（相对 packages/spec/fixtures/）：
 *   audio/demo-15s.wav       15s 人声占位轨，32k / mono / 16bit / 480000 样本
 *   audio/demo-bgm-15s.wav   15s BGM 占位轨，同格式
 *   assets.json              sha256:<hex> → 相对路径（不实现通用 resolver）
 *
 * 这里只负责「内容寻址清单」；assetId → 存储路径的解析归 infra（render ISSUE #3）。
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSpec } from "../src/parse.js";
import {
  AUDIO_FIXTURE_FRAMES,
  AUDIO_FIXTURE_SAMPLES,
  BGM_FIXTURE_PATH,
  VOICE_FIXTURE_PATH,
  encodePcm16Wav,
  renderBgmFixture,
  renderVoiceFixture,
  AUDIO_FIXTURE_SAMPLE_RATE,
} from "./audio-fixtures.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES_DIR = resolve(ROOT, "fixtures");
const SPEC_FILE = resolve(FIXTURES_DIR, "valid", "spec-1ch-60s.json");

const spec = parseSpec(JSON.parse(readFileSync(SPEC_FILE, "utf8")));

const fixtures = [
  { path: VOICE_FIXTURE_PATH, samples: renderVoiceFixture(spec) },
  { path: BGM_FIXTURE_PATH, samples: renderBgmFixture() },
] as const;

const manifest: Record<string, string> = {};

for (const fixture of fixtures) {
  if (fixture.samples.length !== AUDIO_FIXTURE_SAMPLES) {
    throw new Error(
      `${fixture.path} 样本数 ${fixture.samples.length} ≠ ${AUDIO_FIXTURE_SAMPLES}`,
    );
  }
  const bytes = encodePcm16Wav(fixture.samples, AUDIO_FIXTURE_SAMPLE_RATE, 1);
  const file = resolve(FIXTURES_DIR, fixture.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  const key = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  manifest[key] = fixture.path;
  console.log(
    `${fixture.path}\n  ${AUDIO_FIXTURE_FRAMES} 帧 @30fps / ${fixture.samples.length} 样本 / 32k mono 16bit\n  ${key}`,
  );
}

const sorted = Object.fromEntries(Object.keys(manifest).sort().map((key) => [key, manifest[key]!]));
writeFileSync(
  resolve(FIXTURES_DIR, "assets.json"),
  `${JSON.stringify(sorted, null, 2)}\n`,
  "utf8",
);
console.log("assets.json 已更新");
