/**
 * 音色 profile：把「角色 → 配置 + 权重 + 参考音库 + 提示文本」钉成一份可校验的记录。
 *
 * 五条硬约束：
 * 1. **同角色校验**：weight.json 曾经出现 GPT=Firefly + SoVITS=SliverWolf 的跨角色错配，
 *    解析 profile 和读 weight.json 时都必须先比对角色名，错配直接抛错。
 * 2. **配置一致**：profile 必须与 `packages/tts/config/tts_infer.<profile>.yaml` 的
 *    version / device / is_half / t2s / vits 完全一致；配置本身也是缓存键的一部分。
 * 3. **每个参考音独立版本**：`voiceVersion = 默认参考音的 refVersion`；
 *    `refVersions[emotion]` 各自包含该参考音频的哈希 + promptText，
 *    换哪条参考音就只失效哪条参考音的段缓存。
 * 4. **默认参考音必须存在**：`refs[defaultRef]` 缺失直接拒绝，不做静默回退。
 * 5. **CUDA 不许静默回退**：config 必须是 cuda + half；真正是否回退由启动握手检查。
 *
 * 参考音清单在 `packages/tts/config/refs.<profile>.json`，音频文件在
 * `D:\Soft\GPT-SoVITS`（不 vendor 进仓库）；可用 `GSV_ENGINE_ROOT` / `GSV_DATA_ROOT` 覆盖。
 */

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import path from "node:path";

import { contentHash } from "@video/spec";

import { PACKAGE_CONFIG_DIR, gsvConfigPath, loadGsvEngineConfig } from "./config.js";
import { EMOTIONS, isEmotion, type Emotion } from "./emotion.js";
import { TtsRuntimeError } from "./errors.js";
import type { SynthVoice } from "./gsv.js";
import { GSV_ENGINE_BUILD, dataRoot, engineRoot } from "./paths.js";
import { cacheParamsOf, type GsvBaseParams } from "./params.js";
import { parseWav } from "./wav.js";

export { dataRoot, engineRoot };

export const VOICE_VERSION_ALGORITHM = "tts-voice.v2";

export type GsvLanguage = "zh" | "all_zh" | "en" | "ja" | "auto";
export type EngineVariant = "v2" | "v2Pro";

export interface VoiceRefSpec {
  /** 绝对路径，或相对 `GSV_DATA_ROOT` 的路径（由 `loadRefCatalog` 解析）。 */
  readonly path: string;
  /** 必须与参考音频逐字一致，含标点。 */
  readonly promptText: string;
}

export interface VoiceProfileSpec {
  /** spec.Voice.profileId 的唯一来源（vp_xxx）。 */
  readonly profileId: string;
  /** 角色名，用于 GPT/SoVITS 同角色校验。 */
  readonly role: string;
  /** 引擎版本块：Firefly=v2，SliverWolf=v2Pro。 */
  readonly engineVariant: EngineVariant;
  /** 仓库内启动配置（`packages/tts/config/...`）。 */
  readonly configPath: string;
  readonly gptWeightsPath: string;
  readonly sovitsWeightsPath: string;
  /** 默认参考音（等价于 `refs[defaultRef]`），保留给旧调用方。 */
  readonly refAudioPath: string;
  readonly promptText: string;
  readonly promptLang: GsvLanguage;
  readonly textLang: GsvLanguage;
  /** 默认参考音的情绪键；缺省 `neutral`。 */
  readonly defaultRef?: Emotion;
  /** 情绪 → 参考音；缺省只含 `neutral`（由 refAudioPath/promptText 构造）。 */
  readonly refs?: Partial<Record<Emotion, VoiceRefSpec>>;
}

export interface FileFingerprint {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface VoiceHashReport {
  readonly gpt: FileFingerprint;
  readonly sovits: FileFingerprint;
  readonly refAudio: FileFingerprint;
}

export interface ResolvedVoiceRef extends VoiceRefSpec {
  readonly emotion: Emotion;
  /** 只包含这一条参考音的版本哈希。 */
  readonly version: string;
  readonly sha256: string;
  readonly sampleRate: number;
  /** 采样点数；毫秒是派生量。 */
  readonly durationSamples: number;
  /** 绝对峰值（int16）；接近 32768 说明可能削波。 */
  readonly peak: number;
}

export interface ResolvedVoiceProfile extends VoiceProfileSpec {
  readonly engineBuild: string;
  /** 默认参考音的 refVersion；旧调用方只认这个字段。 */
  readonly voiceVersion: string;
  readonly configHash: string;
  readonly refAudioSampleRate: number;
  readonly hashes: VoiceHashReport;
  readonly defaultRef: Emotion;
  readonly refs: Partial<Record<Emotion, ResolvedVoiceRef>>;
  readonly refVersions: Partial<Record<Emotion, string>>;
}

/**
 * 从文件名提取角色名：
 * `Firefly-e15.ckpt` → `firefly`；`Firefly_e12_s1404.pth` → `firefly`；
 * `SliverWolf_e8_s160.pth` → `sliverwolf`。
 */
export function roleOfWeightsFile(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath));
  const match = /^([A-Za-z][A-Za-z0-9]*?)[-_]e\d+/i.exec(base);
  return (match?.[1] ?? base).toLowerCase();
}

/** GPT 与 SoVITS 必须同角色；这是 weight.json 错配的运行时闸门。 */
export function assertSameRole(gptWeightsPath: string, sovitsWeightsPath: string): string {
  const gptRole = roleOfWeightsFile(gptWeightsPath);
  const sovitsRole = roleOfWeightsFile(sovitsWeightsPath);
  if (gptRole !== sovitsRole) {
    throw new TtsRuntimeError(
      "VOICE_ROLE_MISMATCH",
      `GPT 与 SoVITS 不是同一角色：GPT=${path.basename(gptWeightsPath)}（${gptRole}） / ` +
        `SoVITS=${path.basename(sovitsWeightsPath)}（${sovitsRole}）`,
      { gptRole, sovitsRole, gptWeightsPath, sovitsWeightsPath },
    );
  }
  return gptRole;
}

export interface WeightJson {
  readonly GPT: Readonly<Record<string, string>>;
  readonly SoVITS: Readonly<Record<string, string>>;
}

/**
 * 校验 weight.json 里每个版本的 GPT/SoVITS 是否同角色。
 * 返回逐版本的角色表，供 CLI 打印。
 */
export function assertWeightJsonConsistent(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", "weight.json 顶层必须是对象");
  }
  const record = value as Record<string, unknown>;
  const gpt = record["GPT"];
  const sovits = record["SoVITS"];
  if (typeof gpt !== "object" || gpt === null || typeof sovits !== "object" || sovits === null) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", "weight.json 必须同时有 GPT / SoVITS 对象");
  }

  const roles: Record<string, string> = {};
  for (const [version, gptPath] of Object.entries(gpt as Record<string, unknown>)) {
    const sovitsPath = (sovits as Record<string, unknown>)[version];
    if (sovitsPath === undefined) continue;
    if (typeof gptPath !== "string" || typeof sovitsPath !== "string") {
      throw new TtsRuntimeError(
        "VOICE_PROFILE_INVALID",
        `weight.json 的 ${version} 版本路径必须是字符串`,
      );
    }
    roles[version] = assertSameRole(gptPath, sovitsPath);
  }
  return roles;
}

export interface RefCatalog {
  readonly defaultRef: Emotion;
  readonly refs: Partial<Record<Emotion, VoiceRefSpec>>;
}

function parseCatalogEntry(
  catalogPath: string,
  emotion: string,
  value: unknown,
): VoiceRefSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单 ${catalogPath} 的 ${emotion} 必须是对象`,
      { catalogPath, emotion },
    );
  }
  const record = value as Record<string, unknown>;
  const file = record["file"];
  const promptText = record["promptText"];
  if (typeof file !== "string" || file.trim().length === 0) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单 ${catalogPath} 的 ${emotion}.file 必须是非空字符串`,
      { catalogPath, emotion },
    );
  }
  if (typeof promptText !== "string" || promptText.trim().length === 0) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单 ${catalogPath} 的 ${emotion}.promptText 必须是非空字符串`,
      { catalogPath, emotion },
    );
  }
  return {
    path: path.isAbsolute(file) ? file : path.join(dataRoot(), file),
    promptText,
  };
}

/**
 * 读参考音清单。`file` 可以写绝对路径，也可以写相对 `GSV_DATA_ROOT` 的路径；
 * `defaultRef` 必须指向清单里真实存在的一条。
 */
export function loadRefCatalog(catalogPath: string): RefCatalog {
  if (!existsSync(catalogPath)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单不存在：${catalogPath}`,
      { catalogPath },
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(catalogPath, "utf8")) as unknown;
  } catch (error) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单不是合法 JSON：${catalogPath}`,
      { catalogPath },
      error,
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单顶层必须是对象：${catalogPath}`,
      { catalogPath },
    );
  }

  const record = raw as Record<string, unknown>;
  const rawRefs = record["refs"];
  if (typeof rawRefs !== "object" || rawRefs === null || Array.isArray(rawRefs)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单 ${catalogPath} 缺少 refs 对象`,
      { catalogPath },
    );
  }

  const refs: Partial<Record<Emotion, VoiceRefSpec>> = {};
  for (const [emotion, value] of Object.entries(rawRefs as Record<string, unknown>)) {
    if (!isEmotion(emotion)) {
      throw new TtsRuntimeError(
        "VOICE_PROFILE_INVALID",
        `参考音清单 ${catalogPath} 含未知情绪：${emotion}`,
        { catalogPath, emotion },
      );
    }
    refs[emotion] = parseCatalogEntry(catalogPath, emotion, value);
  }

  const rawDefault = record["defaultRef"] ?? "neutral";
  if (!isEmotion(rawDefault)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单 ${catalogPath} 的 defaultRef 不是已知情绪：${String(rawDefault)}`,
      { catalogPath, defaultRef: rawDefault },
    );
  }
  if (refs[rawDefault] === undefined) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `参考音清单 ${catalogPath} 缺少 defaultRef=${rawDefault} 对应的参考音`,
      { catalogPath, defaultRef: rawDefault },
    );
  }

  return { defaultRef: rawDefault, refs };
}

function silverWolfRefAudio(): { path: string; promptText: string } {
  const root = path.join(dataRoot(), "DATA", "SliverWolf");
  const listPath = path.join(root, "asr_opt", "slicer_opt.list");
  if (!existsSync(listPath)) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `银狼转写列表不存在：${listPath}`, { listPath });
  }
  const line = readFileSync(listPath, "utf8")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  if (line === undefined) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `银狼转写列表是空的：${listPath}`, { listPath });
  }
  const parts = line.split("|");
  const relative = parts[0];
  const promptText = parts[3];
  if (relative === undefined || promptText === undefined) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `银狼转写行格式不对：${line}`, { line });
  }
  const fileName = relative.split(/[\\/]/).pop();
  if (fileName === undefined) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `银狼转写行没有文件名：${line}`, { line });
  }
  return { path: path.join(root, "slicer_opt", fileName), promptText };
}

/** 流萤：v2 权重（GPT_weights / SoVITS_weights），32kHz；参考音按情绪取清单。 */
export function fireflyProfile(): VoiceProfileSpec {
  const catalogPath = path.join(PACKAGE_CONFIG_DIR, "refs.firefly.json");
  const catalog = loadRefCatalog(catalogPath);
  const defaultRef = catalog.refs[catalog.defaultRef];
  if (defaultRef === undefined) {
    // loadRefCatalog 已保证；这里只收窄类型。
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `流萤参考音清单缺少 defaultRef=${catalog.defaultRef}`,
      { catalogPath },
    );
  }
  return {
    profileId: "vp_firefly",
    role: "Firefly",
    engineVariant: "v2",
    configPath: gsvConfigPath("firefly"),
    gptWeightsPath: path.join(engineRoot(), "GPT_weights", "Firefly-e15.ckpt"),
    sovitsWeightsPath: path.join(engineRoot(), "SoVITS_weights", "Firefly_e12_s1404.pth"),
    refAudioPath: defaultRef.path,
    promptText: defaultRef.promptText,
    promptLang: "zh",
    textLang: "zh",
    defaultRef: catalog.defaultRef,
    refs: catalog.refs,
  };
}

/** 银狼：v2Pro 权重，按 design §7.1 固定 e15 / e8_s160。 */
export function silverWolfProfile(): VoiceProfileSpec {
  const ref = silverWolfRefAudio();
  return {
    profileId: "vp_silverwolf",
    role: "SliverWolf",
    engineVariant: "v2Pro",
    configPath: gsvConfigPath("silverwolf"),
    gptWeightsPath: path.join(engineRoot(), "GPT_weights_v2Pro", "SliverWolf-e15.ckpt"),
    sovitsWeightsPath: path.join(engineRoot(), "SoVITS_weights_v2Pro", "SliverWolf_e8_s160.pth"),
    refAudioPath: ref.path,
    promptText: ref.promptText,
    promptLang: "zh",
    textLang: "zh",
    // 银狼的 29 条还没按情绪策展；先保留单条作为 neutral 占位。
    defaultRef: "neutral",
    refs: { neutral: { path: ref.path, promptText: ref.promptText } },
  };
}

export function getVoiceProfile(name: "firefly" | "silverwolf"): VoiceProfileSpec {
  return name === "firefly" ? fireflyProfile() : silverWolfProfile();
}

const HASH_CACHE = new Map<string, string>();

/** 流式 SHA-256，不把 155MB 权重读进内存。缓存只按 path+size+mtime 命中。 */
export function hashFileSha256(filePath: string): string {
  if (!existsSync(filePath)) {
    throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `文件不存在：${filePath}`, { filePath });
  }
  const stat = statSync(filePath);
  const cacheKey = `${filePath}|${stat.size}|${Math.trunc(stat.mtimeMs)}`;
  const cached = HASH_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;

  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(filePath, "r");
  try {
    for (;;) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  const digest = hash.digest("hex");
  HASH_CACHE.set(cacheKey, digest);
  return digest;
}

function fingerprint(filePath: string): FileFingerprint {
  const bytes = statSync(filePath).size;
  return { path: filePath, bytes, sha256: hashFileSha256(filePath) };
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

/**
 * 解析 profile：校验文件存在、配置一致、GPT/SoVITS 同角色、参考音频可读，
 * 并算出 `voiceVersion`（configHash + 权重哈希 + 参数 + engineBuild）。
 */
export function resolveVoiceProfile(
  profile: VoiceProfileSpec,
  baseParams: GsvBaseParams,
): ResolvedVoiceProfile {
  const config = loadGsvEngineConfig(profile.configPath);

  if (config.version !== profile.engineVariant) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `配置 version=${config.version} 与 profile ${profile.profileId} 要求的 ${profile.engineVariant} 不一致`,
      { profileId: profile.profileId, configPath: profile.configPath },
    );
  }
  if (config.device !== "cuda" || !config.isHalf) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `生产配置必须是 device=cuda + is_half=true（当前 ${config.device} / ${String(config.isHalf)}），` +
        `不允许静默回退 CPU`,
      { profileId: profile.profileId, configPath: profile.configPath },
    );
  }
  if (!samePath(config.t2sWeightsPath, profile.gptWeightsPath)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `配置 GPT 权重与 profile 不一致：${config.t2sWeightsPath} ≠ ${profile.gptWeightsPath}`,
      { profileId: profile.profileId },
    );
  }
  if (!samePath(config.vitsWeightsPath, profile.sovitsWeightsPath)) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `配置 SoVITS 权重与 profile 不一致：${config.vitsWeightsPath} ≠ ${profile.sovitsWeightsPath}`,
      { profileId: profile.profileId },
    );
  }

  for (const [label, filePath] of [
    ["GPT 权重", profile.gptWeightsPath],
    ["SoVITS 权重", profile.sovitsWeightsPath],
  ] as const) {
    if (!existsSync(filePath)) {
      throw new TtsRuntimeError("VOICE_PROFILE_INVALID", `${label}不存在：${filePath}`, {
        profileId: profile.profileId,
        filePath,
      });
    }
  }

  const refSpecs: Partial<Record<Emotion, VoiceRefSpec>> =
    profile.refs ?? {
      neutral: { path: profile.refAudioPath, promptText: profile.promptText },
    };
  for (const key of Object.keys(refSpecs)) {
    if (!isEmotion(key)) {
      throw new TtsRuntimeError(
        "VOICE_PROFILE_INVALID",
        `profile ${profile.profileId} 含未知情绪：${key}`,
        { profileId: profile.profileId, emotion: key },
      );
    }
  }
  const defaultRef = profile.defaultRef ?? "neutral";
  if (!isEmotion(defaultRef) || refSpecs[defaultRef] === undefined) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `profile ${profile.profileId} 的 defaultRef=${String(defaultRef)} 没有对应参考音`,
      { profileId: profile.profileId, defaultRef },
    );
  }

  const role = assertSameRole(profile.gptWeightsPath, profile.sovitsWeightsPath);
  const gpt = fingerprint(profile.gptWeightsPath);
  const sovits = fingerprint(profile.sovitsWeightsPath);

  const refs: Partial<Record<Emotion, ResolvedVoiceRef>> = {};
  const refVersions: Partial<Record<Emotion, string>> = {};
  let defaultRefFingerprint: FileFingerprint | null = null;

  for (const emotion of EMOTIONS) {
    const spec = refSpecs[emotion];
    if (spec === undefined) continue;
    if (!existsSync(spec.path)) {
      throw new TtsRuntimeError(
        "VOICE_PROFILE_INVALID",
        `参考音频（${emotion}）不存在：${spec.path}`,
        { profileId: profile.profileId, emotion, filePath: spec.path },
      );
    }
    if (spec.promptText.trim().length === 0) {
      throw new TtsRuntimeError(
        "VOICE_PROFILE_INVALID",
        `参考音频（${emotion}）的 promptText 为空`,
        { profileId: profile.profileId, emotion, filePath: spec.path },
      );
    }

    const refAudio = fingerprint(spec.path);
    const refWav = parseWav(readFileSync(spec.path));
    let peak = 0;
    for (const sample of refWav.pcm) {
      const amplitude = Math.abs(sample);
      if (amplitude > peak) peak = amplitude;
    }
    const version = contentHash({
      v: VOICE_VERSION_ALGORITHM,
      profileId: profile.profileId,
      role,
      engineBuild: GSV_ENGINE_BUILD,
      configHash: config.configHash,
      gptSha256: gpt.sha256,
      sovitsSha256: sovits.sha256,
      // 默认参考音沿用旧口径（不带 refId），非默认参考音加 refId 防止版本撞车。
      ...(emotion === defaultRef ? {} : { refId: emotion }),
      refAudioSha256: refAudio.sha256,
      refAudioSampleRate: refWav.sampleRate,
      promptText: spec.promptText,
      promptLang: profile.promptLang,
      textLang: profile.textLang,
      params: cacheParamsOf(baseParams),
    });

    refs[emotion] = {
      emotion,
      path: spec.path,
      promptText: spec.promptText,
      version,
      sha256: refAudio.sha256,
      sampleRate: refWav.sampleRate,
      durationSamples: refWav.pcm.length,
      peak,
    };
    refVersions[emotion] = version;
    if (emotion === defaultRef) defaultRefFingerprint = refAudio;
  }

  const defaultResolved = refs[defaultRef];
  if (defaultResolved === undefined || defaultRefFingerprint === null) {
    throw new TtsRuntimeError(
      "VOICE_PROFILE_INVALID",
      `profile ${profile.profileId} 的默认参考音解析失败`,
      { profileId: profile.profileId, defaultRef },
    );
  }

  return {
    ...profile,
    engineBuild: GSV_ENGINE_BUILD,
    voiceVersion: defaultResolved.version,
    configHash: config.configHash,
    refAudioSampleRate: defaultResolved.sampleRate,
    hashes: { gpt, sovits, refAudio: defaultRefFingerprint },
    defaultRef,
    refs,
    refVersions,
  };
}

/**
 * 把已解析的 profile 摊平成 `emotion → SynthVoice`，直接给 pipeline 的 `voiceRefs`。
 * 每条 voice 的 `voiceVersion` 是**该参考音自己的版本**，所以换 ref 自动换段缓存键。
 */
export function refVoicesOf(
  voice: ResolvedVoiceProfile,
): Partial<Record<Emotion, SynthVoice>> {
  const out: Partial<Record<Emotion, SynthVoice>> = {};
  for (const emotion of EMOTIONS) {
    const ref = voice.refs[emotion];
    if (ref === undefined) continue;
    out[emotion] = {
      profileId: voice.profileId,
      voiceVersion: ref.version,
      refAudioPath: ref.path,
      promptText: ref.promptText,
      promptLang: voice.promptLang,
      textLang: voice.textLang,
    };
  }
  return out;
}
