import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_GSV_PARAMS,
  TtsRuntimeError,
  encodeWav,
  loadRefCatalog,
  refVoicesOf,
  resolveVoiceProfile,
  type VoiceProfileSpec,
} from "../src/index.js";

function writeConfig(
  dir: string,
  options: { t2s: string; vits: string; suffix?: string },
): string {
  const configPath = path.join(dir, `tts_infer.test${options.suffix ?? ""}.yaml`);
  const yaml = [
    "custom:",
    "  version: v2",
    "  device: cuda",
    "  is_half: true",
    `  t2s_weights_path: ${options.t2s.replace(/\\/g, "/")}`,
    `  vits_weights_path: ${options.vits.replace(/\\/g, "/")}`,
    "",
  ].join("\n");
  writeFileSync(configPath, yaml, "utf8");
  return configPath;
}

function writeRef(filePath: string, samples = 320): string {
  const pcm = new Int16Array(samples);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = i % 2 === 0 ? 1_000 : -1_000;
  writeFileSync(filePath, encodeWav(pcm, 32_000));
  return filePath;
}

function baseProfile(
  dir: string,
  refs: VoiceProfileSpec["refs"],
): VoiceProfileSpec {
  const gptPath = path.join(dir, "Firefly-e15.ckpt");
  const sovitsPath = path.join(dir, "Firefly_e12_s1404.pth");
  writeFileSync(gptPath, "gpt-weights");
  writeFileSync(sovitsPath, "sovits-weights");
  const configPath = writeConfig(dir, { t2s: gptPath, vits: sovitsPath });
  const defaultRef = refs?.neutral;
  if (defaultRef === undefined) throw new Error("test profile 需要 neutral");
  return {
    profileId: "vp_firefly",
    role: "Firefly",
    engineVariant: "v2",
    configPath,
    gptWeightsPath: gptPath,
    sovitsWeightsPath: sovitsPath,
    refAudioPath: defaultRef.path,
    promptText: defaultRef.promptText,
    promptLang: "zh",
    textLang: "zh",
    defaultRef: "neutral",
    refs,
  };
}

test("loadRefCatalog：解析 defaultRef 与绝对/相对路径", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-refs-"));
  try {
    const neutral = writeRef(path.join(dir, "neutral.wav"));
    const serious = writeRef(path.join(dir, "serious.wav"));
    const catalogPath = path.join(dir, "refs.json");
    writeFileSync(
      catalogPath,
      JSON.stringify({
        defaultRef: "neutral",
        refs: {
          neutral: { file: neutral, promptText: "中性。" },
          serious: { file: serious, promptText: "严肃。" },
        },
      }),
      "utf8",
    );

    const catalog = loadRefCatalog(catalogPath);
    assert.equal(catalog.defaultRef, "neutral");
    assert.equal(catalog.refs.neutral?.path, neutral);
    assert.equal(catalog.refs.serious?.path, serious);
    assert.equal(catalog.refs.serious?.promptText, "严肃。");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadRefCatalog：未知情绪 / 缺 defaultRef 直接拒绝", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-refs-"));
  try {
    const neutral = writeRef(path.join(dir, "neutral.wav"));
    const badEmotion = path.join(dir, "bad-emotion.json");
    writeFileSync(
      badEmotion,
      JSON.stringify({
        defaultRef: "neutral",
        refs: {
          neutral: { file: neutral, promptText: "中性。" },
          angry: { file: neutral, promptText: "愤怒。" },
        },
      }),
      "utf8",
    );
    assert.throws(
      () => loadRefCatalog(badEmotion),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.equal(error.code, "VOICE_PROFILE_INVALID");
        return true;
      },
    );

    const missingDefault = path.join(dir, "missing-default.json");
    writeFileSync(
      missingDefault,
      JSON.stringify({
        defaultRef: "neutral",
        refs: { serious: { file: neutral, promptText: "严肃。" } },
      }),
      "utf8",
    );
    assert.throws(() => loadRefCatalog(missingDefault), /defaultRef=neutral/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveVoiceProfile：每条参考音独立版本，默认 ref 继承 voiceVersion", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-refs-"));
  try {
    const neutral = writeRef(path.join(dir, "neutral.wav"));
    const serious = writeRef(path.join(dir, "serious.wav"));
    const profile = baseProfile(dir, {
      neutral: { path: neutral, promptText: "中性。" },
      serious: { path: serious, promptText: "严肃。" },
    });

    const first = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.equal(first.defaultRef, "neutral");
    assert.equal(first.voiceVersion, first.refVersions.neutral);
    assert.notEqual(first.refVersions.serious, first.refVersions.neutral);
    assert.equal(first.refs.neutral?.sha256, first.hashes.refAudio.sha256);
    assert.equal(first.refs.serious?.sampleRate, 32_000);
    assert.equal(first.refs.serious?.durationSamples, 320);
    assert.equal(first.refs.serious?.peak, 1_000);

    // 改 serious 参考音：只换 serious 的版本，neutral 不动。
    writeRef(serious, 640);
    const second = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.equal(second.refVersions.neutral, first.refVersions.neutral);
    assert.notEqual(second.refVersions.serious, first.refVersions.serious);
    assert.equal(second.voiceVersion, first.voiceVersion);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveVoiceProfile：defaultRef 没有参考音直接拒绝", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-refs-"));
  try {
    const serious = writeRef(path.join(dir, "serious.wav"));
    const profile = baseProfile(dir, {
      neutral: { path: serious, promptText: "占位。" },
      serious: { path: serious, promptText: "严肃。" },
    });
    const broken: VoiceProfileSpec = { ...profile, defaultRef: "sad" };
    assert.throws(
      () => resolveVoiceProfile(broken, DEFAULT_GSV_PARAMS),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.equal(error.code, "VOICE_PROFILE_INVALID");
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refVoicesOf：emotion → SynthVoice，voiceVersion 用该参考音自己的版本", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-refs-"));
  try {
    const neutral = writeRef(path.join(dir, "neutral.wav"));
    const serious = writeRef(path.join(dir, "serious.wav"));
    const profile = baseProfile(dir, {
      neutral: { path: neutral, promptText: "中性。" },
      serious: { path: serious, promptText: "严肃。" },
    });
    const resolved = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    const voices = refVoicesOf(resolved);

    assert.deepEqual(Object.keys(voices).sort(), ["neutral", "serious"]);
    assert.equal(voices.neutral?.voiceVersion, resolved.refVersions.neutral);
    assert.equal(voices.serious?.voiceVersion, resolved.refVersions.serious);
    assert.equal(voices.serious?.refAudioPath, serious);
    assert.equal(voices.serious?.promptText, "严肃。");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
