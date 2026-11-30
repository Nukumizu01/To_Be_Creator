/**
 * 启动握手：确认“实际加载的引擎”就是 profile 声明的那一套。
 *
 * api_v2 没有 `/health`，但启动时会打印 `TTS Config` 块：
 *
 *   device              : cuda
 *   is_half             : True
 *   version             : v2
 *   t2s_weights_path    : ...\GPT_weights\Firefly-e15.ckpt
 *   vits_weights_path   : ...\SoVITS_weights\Firefly_e12_s1404.pth
 *
 * 握手解析这段日志，并把 device / is_half / version / 权重路径与
 * 仓库配置 + profile 逐项比对。任何不一致（含 CUDA 不可用后的 CPU 回退）
 * 都 fail-fast，不允许“先跑起来再说”。
 */

import path from "node:path";

import { loadGsvEngineConfig, type GsvEngineConfig } from "./config.js";
import { TtsRuntimeError } from "./errors.js";
import { GSV_ENGINE_BUILD, engineRoot } from "./paths.js";
import type { EngineVariant, FileFingerprint, ResolvedVoiceProfile } from "./voices.js";

export interface GsvStartupInfo {
  readonly started: boolean;
  readonly device?: string;
  readonly isHalf?: boolean;
  readonly version?: string;
  readonly t2sWeightsPath?: string;
  readonly vitsWeightsPath?: string;
  /** TTS_Config 发现 CUDA 不可用并降级到 CPU。 */
  readonly cudaFallback: boolean;
}

export interface GsvHandshake {
  readonly profileId: string;
  readonly engineBuild: string;
  readonly engineVariant: EngineVariant;
  readonly device: string;
  readonly isHalf: boolean;
  readonly configPath: string;
  readonly configHash: string;
  readonly gpt: FileFingerprint;
  readonly sovits: FileFingerprint;
}

function parseConfigBlock(logText: string): Record<string, string> {
  const lines = logText.split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes("TTS Config"));
  if (start < 0) return {};

  const values: Record<string, string> = {};
  let sawDash = false;
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.includes("TTS Config")) continue;
    if (/^-{10,}/.test(line.trim())) {
      if (sawDash) break;
      sawDash = true;
      continue;
    }
    const match = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(line.trim());
    if (match === null) {
      if (sawDash && line.trim().length === 0) continue;
      continue;
    }
    values[match[1]!] = match[2]!.trim();
  }
  return values;
}

/** 从 api_v2 启动日志解析“实际加载了什么”。 */
export function parseGsvStartup(logText: string): GsvStartupInfo {
  const block = parseConfigBlock(logText);
  const isHalfRaw = block["is_half"];
  const isHalf =
    isHalfRaw === undefined
      ? undefined
      : isHalfRaw.toLowerCase() === "true"
        ? true
        : isHalfRaw.toLowerCase() === "false"
          ? false
          : undefined;

  return {
    started: /Uvicorn running on http/i.test(logText),
    device: block["device"],
    isHalf,
    version: block["version"],
    t2sWeightsPath: block["t2s_weights_path"],
    vitsWeightsPath: block["vits_weights_path"],
    cudaFallback: /CUDA is not available|set device to CPU/i.test(logText),
  };
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

/** 启动日志里的权重路径可能是相对引擎根目录的，先展开成绝对路径再比。 */
function normalizeActual(value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(engineRoot(), value);
}

/** 期望握手：配置 + 权重指纹 + engineBuild。 */
export function expectedHandshake(voice: ResolvedVoiceProfile): GsvHandshake {
  const config = loadGsvEngineConfig(voice.configPath);
  return {
    profileId: voice.profileId,
    engineBuild: GSV_ENGINE_BUILD,
    engineVariant: voice.engineVariant,
    device: config.device,
    isHalf: config.isHalf,
    configPath: config.configPath,
    configHash: config.configHash,
    gpt: voice.hashes.gpt,
    sovits: voice.hashes.sovits,
  };
}

export interface VerifyHandshakeOptions {
  /** 比对启动日志；缺省用一个空 log（仅校验本地 profile）。 */
  readonly startup?: GsvStartupInfo;
  /** 启动日志原文，用于错误消息。 */
  readonly logTail?: string;
}

/**
 * 校验实际启动状态；不一致抛 `GSV_HANDSHAKE_MISMATCH`。
 * 返回可直接落盘的 health JSON。
 */
export function verifyHandshake(
  expected: GsvHandshake,
  options: VerifyHandshakeOptions = {},
): GsvHandshake {
  const startup = options.startup;
  if (startup === undefined) {
    throw new TtsRuntimeError("GSV_HANDSHAKE_MISMATCH", "缺少启动日志，无法握手", {
      profileId: expected.profileId,
    });
  }

  const mismatches: string[] = [];
  if (!startup.started) mismatches.push("日志里没有 `Uvicorn running on http`");
  if (startup.cudaFallback) mismatches.push("TTS_Config 检测到 CUDA 不可用并回退 CPU");
  if (startup.device !== expected.device) {
    mismatches.push(`device：期望 ${expected.device}，实际 ${startup.device ?? "(缺失)"}`);
  }
  if (startup.device !== "cuda") {
    mismatches.push(`device 必须是 cuda（实际 ${startup.device ?? "(缺失)"}），不允许静默回退 CPU`);
  }
  if (startup.isHalf !== expected.isHalf || startup.isHalf !== true) {
    mismatches.push(`is_half：期望 true，实际 ${String(startup.isHalf)}`);
  }
  if (startup.version !== expected.engineVariant) {
    mismatches.push(
      `version：期望 ${expected.engineVariant}，实际 ${startup.version ?? "(缺失)"}`,
    );
  }
  if (
    startup.t2sWeightsPath === undefined ||
    !samePath(normalizeActual(startup.t2sWeightsPath), expected.gpt.path)
  ) {
    mismatches.push(
      `GPT 权重：期望 ${expected.gpt.path}，实际 ${startup.t2sWeightsPath ?? "(缺失)"}`,
    );
  }
  if (
    startup.vitsWeightsPath === undefined ||
    !samePath(normalizeActual(startup.vitsWeightsPath), expected.sovits.path)
  ) {
    mismatches.push(
      `SoVITS 权重：期望 ${expected.sovits.path}，实际 ${startup.vitsWeightsPath ?? "(缺失)"}`,
    );
  }

  if (mismatches.length > 0) {
    throw new TtsRuntimeError(
      "GSV_HANDSHAKE_MISMATCH",
      `GPT-SoVITS 启动握手失败：\n- ${mismatches.join("\n- ")}`,
      {
        profileId: expected.profileId,
        mismatches,
        logTail: options.logTail?.slice(-2_000),
      },
    );
  }

  return expected;
}

/** 给 CLI/health 文件用的稳定输出。 */
export function handshakeJson(handshake: GsvHandshake): Record<string, unknown> {
  return {
    profileId: handshake.profileId,
    engineBuild: handshake.engineBuild,
    version: handshake.engineVariant,
    device: handshake.device,
    is_half: handshake.isHalf,
    configPath: handshake.configPath,
    configHash: handshake.configHash,
    gpt: { path: handshake.gpt.path, bytes: handshake.gpt.bytes, sha256: handshake.gpt.sha256 },
    sovits: {
      path: handshake.sovits.path,
      bytes: handshake.sovits.bytes,
      sha256: handshake.sovits.sha256,
    },
  };
}

export type { GsvEngineConfig };
