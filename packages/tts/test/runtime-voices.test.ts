import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_GSV_PARAMS,
  TtsRuntimeError,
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

test("resolveVoiceProfile：内容哈希稳定，改一个字节即换 voiceVersion", () => {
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

    const profile: VoiceProfileSpec = {
      profileId: "vp_firefly",
      role: "Firefly",
      gptWeightsPath: gptPath,
      sovitsWeightsPath: sovitsPath,
      refAudioPath: refPath,
      promptText: "测试参考。",
      promptLang: "zh",
      textLang: "zh",
    };

    const first = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.match(first.voiceVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal(first.hashes.gpt.sha256, hashFileSha256(gptPath));
    assert.equal(first.refAudioSampleRate, 32_000);

    const second = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.equal(second.voiceVersion, first.voiceVersion);

    writeFileSync(gptPath, "gpt-weights-changed");
    const changed = resolveVoiceProfile(profile, DEFAULT_GSV_PARAMS);
    assert.notEqual(changed.voiceVersion, first.voiceVersion);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveVoiceProfile：GPT/SoVITS 跨角色直接拒绝（不读 155MB 权重之外的东西）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-voice-"));
  try {
    const gptPath = path.join(dir, "Firefly-e15.ckpt");
    const sovitsPath = path.join(dir, "SliverWolf_e8_s160.pth");
    const refPath = path.join(dir, "ref.wav");
    writeFileSync(gptPath, "gpt");
    writeFileSync(sovitsPath, "sovits");

    const pcm = new Int16Array(320).fill(1_000);
    writeFileSync(refPath, encodeWav(pcm, 32_000));

    assert.throws(
      () =>
        resolveVoiceProfile(
          {
            profileId: "vp_bad",
            role: "bad",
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
