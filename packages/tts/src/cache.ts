/**
 * 缓存键：内容寻址，sha256:<64 hex>，与 spec.AssetId 同格式。
 *
 * design §7.3：
 * ```
 * segmentKey = sha256(text + voiceVersion + 参数 + trimPolicy)
 * chapterKey = sha256(segmentKeys + PAUSE_TABLE_VERSION)
 * ```
 * 这里额外把**表内容指纹**也塞进 chapterKey：只升版本号却忘了改指纹、
 * 或直接替换表对象，都会让键变掉。改表即缓存失效，不靠人记得升版本。
 *
 * assetKey 是 PCM 的内容哈希（含采样率/声道/样本数头），
 * 用于“音频一旦生成即内容寻址存盘，渲染永不重新合成”。
 */

import { createHash } from "node:crypto";

import { ASSET_ID_PATTERN, canonicalJson, contentHash, type AssetId } from "@video/spec";

import {
  PAUSE_TABLE,
  PAUSE_TABLE_VERSION,
  pauseTableFingerprint,
  type PauseTable,
} from "./pause-table.js";
import {
  TRIM_POLICY_VERSION,
  resolveTrimPolicy,
  type ResolvedTrimPolicy,
  type TrimPolicy,
} from "./trim.js";

export const SEGMENT_KEY_VERSION = "tts-segment-key.v1";
export const CHAPTER_KEY_VERSION = "tts-chapter-key.v1";
export const ASSET_KEY_VERSION = "tts-int16-asset.v1";

export interface SegmentKeyInput {
  /** 这一段真正送进模型的文本（切句后的 text，不是整篇稿子）。 */
  readonly text: string;
  /** 音色版本 = 权重 + 参考音频 + 参数 + 引擎构建的哈希。 */
  readonly voiceVersion: string;
  /** 合成参数（cut0 / fragment_interval / repetition_penalty / seed …）。 */
  readonly params: unknown;
  /** 裁剪策略；不同 trimPolicy 产出不同音频，必须是键的一部分。 */
  readonly trimPolicy?: TrimPolicy | ResolvedTrimPolicy;
}

function assertNonEmpty(name: string, value: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new RangeError(`${name} 不能为空`);
  }
}

/**
 * 段缓存键：同一句 + 同一音色 + 同一参数 + 同一裁剪策略 → 同一个键。
 * 任一变化都会换键（含 trimPolicy 的默认值补齐）。
 */
export function segmentKey(input: SegmentKeyInput): AssetId {
  assertNonEmpty("segmentKey.text", input.text);
  assertNonEmpty("segmentKey.voiceVersion", input.voiceVersion);
  const trimPolicy = resolveTrimPolicy(input.trimPolicy ?? {});
  return contentHash({
    v: SEGMENT_KEY_VERSION,
    text: input.text,
    voiceVersion: input.voiceVersion,
    params: input.params,
    trimPolicy,
  });
}

export interface AssetKeyFormat {
  readonly sampleRate: number;
  /** 默认单声道；立体声要求样本数是偶数。 */
  readonly channels?: 1 | 2;
}

/**
 * PCM 内容哈希。字节序显式写 little-endian，不依赖宿主机的 TypedArray 内存布局。
 */
export function assetKey(samples: Int16Array, format: AssetKeyFormat): AssetId {
  if (!(samples instanceof Int16Array)) {
    throw new TypeError("assetKey 只接受 Int16Array");
  }
  const { sampleRate, channels = 1 } = format;
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError(`sampleRate 必须是 8000–192000 的整数，实际 ${String(sampleRate)}`);
  }
  if (channels !== 1 && channels !== 2) {
    throw new RangeError(`channels 只支持 1 或 2，实际 ${String(channels)}`);
  }
  if (samples.length % channels !== 0) {
    throw new RangeError(`样本数 ${samples.length} 不能被声道数 ${channels} 整除`);
  }

  const hash = createHash("sha256");
  hash.update(
    canonicalJson({
      v: ASSET_KEY_VERSION,
      sampleRate,
      channels,
      sampleCount: samples.length,
    }),
    "utf8",
  );
  hash.update("\n", "utf8");

  // 分块转 LE，避免为长音频一次性分配 2× 内存。
  const chunkSamples = 16_384;
  const chunk = Buffer.allocUnsafe(chunkSamples * 2);
  for (let offset = 0; offset < samples.length; offset += chunkSamples) {
    const count = Math.min(chunkSamples, samples.length - offset);
    for (let i = 0; i < count; i += 1) {
      chunk.writeInt16LE(samples[offset + i]!, i * 2);
    }
    hash.update(chunk.subarray(0, count * 2));
  }

  return `sha256:${hash.digest("hex")}`;
}

export interface ChapterKeyOptions {
  readonly pauseTable?: PauseTable;
  readonly pauseTableVersion?: string;
}

/**
 * 章缓存键：段键列表 + 停顿表版本 + 停顿表内容指纹。
 * 段顺序有意义（同一批段换个顺序就是另一条时间轴）。
 */
export function chapterKey(
  segmentKeys: readonly AssetId[],
  options: ChapterKeyOptions = {},
): AssetId {
  for (const [index, key] of segmentKeys.entries()) {
    if (!ASSET_ID_PATTERN.test(key)) {
      throw new RangeError(`segmentKeys[${index}] 不是 sha256:<64 hex>：${String(key)}`);
    }
  }
  const pauseTableVersion = options.pauseTableVersion ?? PAUSE_TABLE_VERSION;
  assertNonEmpty("chapterKey.pauseTableVersion", pauseTableVersion);

  return contentHash({
    v: CHAPTER_KEY_VERSION,
    segmentKeys: [...segmentKeys],
    pauseTableVersion,
    pauseTableFingerprint: pauseTableFingerprint(options.pauseTable ?? PAUSE_TABLE),
    trimPolicyVersion: TRIM_POLICY_VERSION,
  });
}
