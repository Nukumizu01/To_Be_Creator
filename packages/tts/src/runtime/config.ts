/**
 * 读仓库内的 GPT-SoVITS 启动配置（`packages/tts/config/tts_infer.<profile>.yaml`）。
 *
 * 只解析 `TTS_Config` 用到的 7 个键，不引入 YAML 依赖：
 * `custom:` 优先，缺失时退回顶层键（与 api_v2.py 的 TTS_Config 行为一致）。
 * 权重路径相对**引擎根目录**解析；配置文件的字节哈希进 `voiceVersion`。
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TtsRuntimeError } from "./errors.js";
import { engineRoot } from "./paths.js";

export const PACKAGE_CONFIG_DIR = fileURLToPath(new URL("../../config/", import.meta.url));

export interface GsvConfigValues {
  readonly version: string;
  readonly device: string;
  readonly isHalf: boolean;
  readonly t2sWeightsPath: string;
  readonly vitsWeightsPath: string;
  readonly bertBasePath: string;
  readonly cnhuhbertBasePath: string;
}

export interface GsvEngineConfig extends GsvConfigValues {
  readonly configPath: string;
  /** `sha256:<64 hex>`，配置文件原始字节。 */
  readonly configHash: string;
}

export function gsvConfigPath(profile: "firefly" | "silverwolf"): string {
  return path.join(PACKAGE_CONFIG_DIR, `tts_infer.${profile}.yaml`);
}

function parseScalar(raw: string): string {
  let value = raw.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return value;
}

function stripComment(line: string): string {
  const index = line.indexOf("#");
  return index >= 0 ? line.slice(0, index) : line;
}

function parseBool(name: string, raw: string): boolean {
  const value = raw.toLowerCase();
  if (value === "true") return true;
  if (value === "false") return false;
  throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `配置 ${name} 必须是 true/false，实际 ${raw}`);
}

/**
 * 解析 `custom:` 块（优先）或顶层键。
 * 支持 `key: value` 与缩进两格；忽略注释与其它版本块（v1/v2/v2Pro…）。
 */
export function parseGsvConfigYaml(text: string): GsvConfigValues {
  const topLevel = new Map<string, string>();
  const blocks = new Map<string, Map<string, string>>();
  let currentBlock: string | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const withoutComment = stripComment(rawLine);
    if (withoutComment.trim().length === 0) continue;

    const indent = withoutComment.length - withoutComment.trimStart().length;
    const line = withoutComment.trim();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();

    if (indent === 0) {
      if (value.length === 0) {
        currentBlock = key;
        blocks.set(key, new Map());
      } else {
        currentBlock = null;
        topLevel.set(key, parseScalar(value));
      }
      continue;
    }

    if (currentBlock !== null) {
      blocks.get(currentBlock)!.set(key, parseScalar(value));
    }
  }

  const values = blocks.get("custom") ?? topLevel;
  const required = [
    "version",
    "device",
    "is_half",
    "t2s_weights_path",
    "vits_weights_path",
  ] as const;
  for (const key of required) {
    if (!values.has(key)) {
      throw new TtsRuntimeError(
        "VOICE_PROFILE_INVALID",
        `配置缺少 ${key}（custom 或顶层）`,
      );
    }
  }

  return {
    version: values.get("version")!,
    device: values.get("device")!,
    isHalf: parseBool("is_half", values.get("is_half")!),
    t2sWeightsPath: values.get("t2s_weights_path")!,
    vitsWeightsPath: values.get("vits_weights_path")!,
    bertBasePath: values.get("bert_base_path") ?? "",
    cnhuhbertBasePath: values.get("cnhuhbert_base_path") ?? "",
  };
}

function resolveEnginePath(value: string, root: string): string {
  return path.isAbsolute(value) ? value : path.resolve(root, value);
}

/** 读取并解析配置文件；路径按引擎根目录展开。 */
export function loadGsvEngineConfig(
  configPath: string,
  root: string = engineRoot(),
): GsvEngineConfig {
  let bytes: Buffer;
  try {
    bytes = readFileSync(configPath);
  } catch (error) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `读不到 GPT-SoVITS 配置：${configPath}`,
      { configPath },
      error,
    );
  }

  const parsed = parseGsvConfigYaml(bytes.toString("utf8"));
  return {
    ...parsed,
    t2sWeightsPath: resolveEnginePath(parsed.t2sWeightsPath, root),
    vitsWeightsPath: resolveEnginePath(parsed.vitsWeightsPath, root),
    configPath,
    configHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
}
