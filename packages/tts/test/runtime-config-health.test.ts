import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  TtsRuntimeError,
  expectedHandshake,
  loadGsvEngineConfig,
  parseGsvConfigYaml,
  parseGsvStartup,
  verifyHandshake,
  type ResolvedVoiceProfile,
} from "../src/index.js";

const ENGINE = "D:\\Soft\\GPT-SoVITS\\GPT-SoVITS-v2pro-20250604-nvidia50";

function startupLog(options: {
  device?: string;
  isHalf?: string;
  version?: string;
  t2s?: string;
  vits?: string;
  fallback?: boolean;
}): string {
  return [
    "---------------------------------------------TTS Config---------------------------------------------",
    `device              : ${options.device ?? "cuda"}`,
    `is_half             : ${options.isHalf ?? "True"}`,
    `version             : ${options.version ?? "v2"}`,
    `t2s_weights_path    : ${options.t2s ?? `${ENGINE}\\GPT_weights\\Firefly-e15.ckpt`}`,
    `vits_weights_path   : ${options.vits ?? `${ENGINE}\\SoVITS_weights\\Firefly_e12_s1404.pth`}`,
    "bert_base_path      : GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large",
    "cnhuhbert_base_path : GPT_SoVITS/pretrained_models/chinese-hubert-base",
    "----------------------------------------------------------------------------------------------------",
    ...(options.fallback ? ["Warning: CUDA is not available, set device to CPU."] : []),
    "INFO:     Uvicorn running on http://127.0.0.1:9880 (Press CTRL+C to quit)",
    "",
  ].join("\n");
}

function fakeVoice(configPath: string): ResolvedVoiceProfile {
  return {
    profileId: "vp_firefly",
    role: "Firefly",
    engineVariant: "v2",
    configPath,
    gptWeightsPath: `${ENGINE}\\GPT_weights\\Firefly-e15.ckpt`,
    sovitsWeightsPath: `${ENGINE}\\SoVITS_weights\\Firefly_e12_s1404.pth`,
    refAudioPath: "D:\\ref.wav",
    promptText: "x",
    promptLang: "zh",
    textLang: "zh",
    engineBuild: "20250604-nvidia50",
    voiceVersion: "sha256:test",
    configHash: "sha256:test",
    refAudioSampleRate: 32_000,
    hashes: {
      gpt: {
        path: `${ENGINE}\\GPT_weights\\Firefly-e15.ckpt`,
        bytes: 1,
        sha256: "gpt",
      },
      sovits: {
        path: `${ENGINE}\\SoVITS_weights\\Firefly_e12_s1404.pth`,
        bytes: 1,
        sha256: "sovits",
      },
      refAudio: { path: "D:\\ref.wav", bytes: 1, sha256: "ref" },
    },
    defaultRef: "neutral",
    refs: {
      neutral: {
        emotion: "neutral",
        path: "D:\\ref.wav",
        promptText: "x",
        version: "sha256:test",
        sha256: "ref",
        sampleRate: 32_000,
        durationSamples: 320,
        peak: 1_000,
      },
    },
    refVersions: { neutral: "sha256:test" },
  };
}

test("parseGsvConfigYaml：custom 优先，缺失时退回顶层", () => {
  const custom = parseGsvConfigYaml(
    [
      "custom:",
      "  version: v2Pro",
      "  device: cuda",
      "  is_half: true",
      "  t2s_weights_path: GPT_weights_v2Pro/SliverWolf-e15.ckpt",
      "  vits_weights_path: SoVITS_weights_v2Pro/SliverWolf_e8_s160.pth",
      "version: v2",
      "device: cpu",
      "",
    ].join("\n"),
  );
  assert.equal(custom.version, "v2Pro");
  assert.equal(custom.device, "cuda");
  assert.equal(custom.isHalf, true);
  assert.equal(custom.t2sWeightsPath, "GPT_weights_v2Pro/SliverWolf-e15.ckpt");

  const top = parseGsvConfigYaml(
    [
      "version: v2",
      "device: cuda",
      "is_half: true",
      "t2s_weights_path: a.ckpt",
      "vits_weights_path: b.pth",
      "",
    ].join("\n"),
  );
  assert.equal(top.version, "v2");
  assert.equal(top.t2sWeightsPath, "a.ckpt");
});

test("loadGsvEngineConfig：相对路径按引擎根展开，configHash 是文件字节", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-config-"));
  try {
    const configPath = path.join(dir, "tts_infer.firefly.yaml");
    const text = [
      "custom:",
      "  version: v2",
      "  device: cuda",
      "  is_half: true",
      "  t2s_weights_path: GPT_weights/Firefly-e15.ckpt",
      "  vits_weights_path: SoVITS_weights/Firefly_e12_s1404.pth",
      "",
    ].join("\n");
    writeFileSync(configPath, text, "utf8");

    const config = loadGsvEngineConfig(configPath, "D:\\engine");
    assert.equal(config.t2sWeightsPath, "D:\\engine\\GPT_weights\\Firefly-e15.ckpt");
    assert.match(config.configHash, /^sha256:[a-f0-9]{64}$/);

    const again = loadGsvEngineConfig(configPath, "D:\\engine");
    assert.equal(again.configHash, config.configHash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseGsvStartup：解析 device/version/权重，识别 CUDA 回退", () => {
  const info = parseGsvStartup(startupLog({}));
  assert.equal(info.started, true);
  assert.equal(info.device, "cuda");
  assert.equal(info.isHalf, true);
  assert.equal(info.version, "v2");
  assert.equal(info.cudaFallback, false);

  const fallback = parseGsvStartup(startupLog({ device: "cpu", fallback: true }));
  assert.equal(fallback.device, "cpu");
  assert.equal(fallback.cudaFallback, true);
});

test("verifyHandshake：一致时返回握手；CPU 回退/权重不符/未启动均 fail-fast", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tts-health-"));
  try {
    const configPath = path.join(dir, "tts_infer.firefly.yaml");
    writeFileSync(
      configPath,
      [
        "custom:",
        "  version: v2",
        "  device: cuda",
        "  is_half: true",
        `  t2s_weights_path: ${`${ENGINE}\\GPT_weights\\Firefly-e15.ckpt`.replace(/\\/g, "/")}`,
        `  vits_weights_path: ${`${ENGINE}\\SoVITS_weights\\Firefly_e12_s1404.pth`.replace(/\\/g, "/")}`,
        "",
      ].join("\n"),
      "utf8",
    );

    const expected = expectedHandshake(fakeVoice(configPath));
    assert.equal(verifyHandshake(expected, { startup: parseGsvStartup(startupLog({})) }), expected);
    assert.equal(
      verifyHandshake(expected, {
        startup: parseGsvStartup(
          startupLog({
            t2s: "GPT_weights/Firefly-e15.ckpt",
            vits: "SoVITS_weights/Firefly_e12_s1404.pth",
          }),
        ),
      }),
      expected,
      "相对引擎根目录的日志路径也要能对上",
    );

    assert.throws(
      () =>
        verifyHandshake(expected, {
          startup: parseGsvStartup(startupLog({ device: "cpu", fallback: true })),
        }),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.equal(error.code, "GSV_HANDSHAKE_MISMATCH");
        assert.match(error.message, /回退 CPU|必须 cuda/);
        return true;
      },
    );

    assert.throws(
      () =>
        verifyHandshake(expected, {
          startup: parseGsvStartup(
            startupLog({ t2s: `${ENGINE}\\GPT_weights_v2Pro\\SliverWolf-e15.ckpt` }),
          ),
        }),
      (error: unknown) => {
        assert.ok(error instanceof TtsRuntimeError);
        assert.match(error.message, /GPT 权重/);
        return true;
      },
    );

    assert.throws(
      () => verifyHandshake(expected, { startup: parseGsvStartup("not ready") }),
      /没有 `Uvicorn running/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
