import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_GSV_PARAMS,
  TtsRuntimeError,
  VOICE_VERSION_ALGORITHM,
  assertSameRole,
  assertWeightJsonConsistent,
  encodeWav,
  hashFileSha256,
  resolveVoiceProfile,
  roleOfWeightsFile,
  type VoiceProfileSpec,
} from "../src/index.js";

/** 真实发生过的错配：GPT=Firefly，SoVITS=SliverWolf（v2 指向 v2Pro 权重）。 */
const BUGGY_WEIGHT_JSON = {
  GPT: {
    v2: "GPT_weights/Firefly-e15.ckpt",
    v1: "GPT_weights/Firefly-e15.ckpt",
  },
  SoVITS: {
    v2: "SoVITS_weights_v2Pro/SliverWolf_e4_s80.pth",
    v1: "SoVITS_weights/Firefly_e12_s1404.pth",
  },
};

function writeConfig(
  dir: string,
  options: {
    version?: string;
    device?: string;
    isHalf?: string;
    t2s: string;
    vits: string;
    suffix?: string;
  },
): string {
  const configPath = path.join(dir, `tts_infer.test${options.suffix ?? ""}.yaml`);
  const yaml = [
    "custom:",
    `  version: ${options.version ?? "v2"}`,
    `  device: ${options.device ?? "cuda"}`,
    `  is_half: ${options.isHalf ?? "true"}`,
    `  t2s_weights_path: ${options.t2s.replace(/\\/g, "/")}`,
    `  vits_weights_path: ${options.vits.replace(/\\/g, "/")}`,
    "",
  ].join("\n");
  writeFileSync(configPath, yaml, "utf8");
  return configPath;
}

test("roleOfWeightsFile：从权重文件名提取角色", () => {
  assert.equal(roleOfWeightsFile("GPT_weights/Firefly-e15.ckpt"), "firefly");
  assert.equal(roleOfWeightsFile("SoVITS_weights/Firefly_e12_s1404.pth"), "firefly");
  assert.equal(roleOfWeightsFile("GPT_weights_v2Pro/SliverWolf-e15.ckpt"), "sliverwolf");
  assert.equal(roleOfWeightsFile("SoVITS_weights_v2Pro/SliverWolf_e8_s160.pth"), "sliverwolf");
});

test("跨角色错配的 weight.json 必须被拒绝", () => {
  assert.throws(
    () => assertWeightJsonConsistent(BUGGY_WEIGHT_JSON),
    (error: unknown) => {
      assert.ok(error instanceof TtsRuntimeError);
      assert.equal(error.code, "VOICE_ROLE_MISMATCH");
      return true;
    },
  );
});

test("修复后的 weight.json：v1/v2 都是 Firefly，v2Pro 是 SliverWolf", () => {
  const roles = assertWeightJsonConsistent({
    GPT: {
      v2: "GPT_weights/Firefly-e15.ckpt",
      v1: "GPT_weights/Firefly-e15.ckpt",
      v2Pro: "GPT_weights_v2Pro/SliverWolf-e15.ckpt",
    },
    SoVITS: {
      v2: "SoVITS_weights/Firefly_e12_s1404.pth",
      v1: "SoVITS_weights/Firefly_e12_s1404.pth",
      v2Pro: "SoVITS_weights_v2Pro/SliverWolf_e8_s160.pth",
    },
  });
  assert.deepEqual(roles, { v1: "firefly", v2: "firefly", v2Pro: "sliverwolf" });
});

test("assertSameRole：同角色返回角色名，跨角色抛错", () => {
  assert.equal(
    assertSameRole("a/Firefly-e15.ckpt", "b/Firefly_e12_s1404.pth"),
    "firefly",
  );
  assert.throws(() => assertSameRole("a/Firefly-e15.ckpt", "b/SliverWolf_e8_s160.pth"), /同一角色/);
});

test("resolveVoiceProfile：configHash/权重哈希进 voiceVersion，改配置或权重即换版本", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-voice-"));
  try {
    const gptPath = path.join(dir, "Firefly-e15.ckpt");
    const sovitsPath = path.join(dir, "Firefly_e12_s1404.pth");
    const refPath = path.join(dir, "ref.wav");
    writeFileSync(gptPath, "gpt-weights");
    writeFileSync(sovitsPath, "sovits-weights");

    const pcm = new Int16Array(320);
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = i % 2 === 0 ? 1_000 : -1_000;
    writeFileSync(refPath, encodeWav(pcm, 32_000));

    const configPath = writeConfig(dir, { t2s: gptPath, vits: sovitsPath });
    const profile: VoiceProfileSpec = {
      profileId: "vp_firefly",
      role: "Firefly",
      engineVariant: "v2",
      configPath,
      gptWeightsPath: gptPath,
      sovitsWeightsPath: sovitsPath,
      refAudioPath: refPath,
      promptText: "测试参考。",
      promptLang: "zh",
      textLang: "zh",
    };

    const first = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.match(first.voiceVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal(first.configHash, `sha256:${hashFileSha256(configPath)}`);
    assert.equal(first.hashes.gpt.sha256, hashFileSha256(gptPath));
    assert.equal(first.refAudioSampleRate, 32_000);
    assert.equal(first.engineBuild, "20250604-nvidia50");
    assert.equal(VOICE_VERSION_ALGORITHM, "tts-voice.v2");

    const second = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.equal(second.voiceVersion, first.voiceVersion);

    // 权重变一字节 → 换版本。
    writeFileSync(gptPath, "gpt-weights-changed");
    const changedWeights = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.notEqual(changedWeights.voiceVersion, first.voiceVersion);

    // 配置变一字节（加注释）→ configHash 变 → 换版本。
    writeFileSync(
      configPath,
      `${[
        "custom:",
        "  version: v2",
        "  device: cuda",
        "  is_half: true",
        `  t2s_weights_path: ${gptPath.replace(/\\/g, "/")}`,
        `  vits_weights_path: ${sovitsPath.replace(/\\/g, "/")}`,
        "# comment",
        "",
      ].join("\n")}`,
      "utf8",
    );
    const changedConfig = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.notEqual(changedConfig.voiceVersion, changedWeights.voiceVersion);
    assert.notEqual(changedConfig.configHash, first.configHash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveVoiceProfile：GPT/SoVITS 跨角色直接拒绝", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-voice-"));
  try {
    const gptPath = path.join(dir, "Firefly-e15.ckpt");
    const sovitsPath = path.join(dir, "SliverWolf_e8_s160.pth");
    const refPath = path.join(dir, "ref.wav");
    writeFileSync(gptPath, "gpt");
    writeFileSync(sovitsPath, "sovits");

    const pcm = new Int16Array(320).fill(1_000);
    writeFileSync(refPath, encodeWav(pcm, 32_000));
    const configPath = writeConfig(dir, { t2s: gptPath, vits: sovitsPath });

    assert.throws(
      () =>
        resolveVoiceProfile(
          {
            profileId: "vp_bad",
            role: "bad",
            engineVariant: "v2",
            configPath,
            gptWeightsPath: gptPath,
            sovitsWeightsPath: sovitsPath,
            refAudioPath: refPath,
            promptText: "x",
            promptLang: "zh",
            textLang: "zh",
          },
          DEFAULT_GSV_PARAMS,
        ),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.equal(error.code, "VOICE_ROLE_MISMATCH");
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveVoiceProfile：device=cpu 或 is_half=false 的配置直接拒绝", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-voice-"));
  try {
    const gptPath = path.join(dir, "Firefly-e15.ckpt");
    const sovitsPath = path.join(dir, "Firefly_e12_s1404.pth");
    const refPath = path.join(dir, "ref.wav");
    writeFileSync(gptPath, "gpt");
    writeFileSync(sovitsPath, "sovits");
    writeFileSync(refPath, encodeWav(new Int16Array(320).fill(1_000), 32_000));

    const configPath = writeConfig(dir, { t2s: gptPath, vits: sovitsPath, device: "cpu" });
    assert.throws(
      () =>
        resolveVoiceProfile(
          {
            profileId: "vp_firefly",
            role: "Firefly",
            engineVariant: "v2",
            configPath,
            gptWeightsPath: gptPath,
            sovitsWeightsPath: sovitsPath,
            refAudioPath: refPath,
            promptText: "x",
            promptLang: "zh",
            textLang: "zh",
          },
          DEFAULT_GSV_PARAMS,
        ),
      /device=cuda/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
