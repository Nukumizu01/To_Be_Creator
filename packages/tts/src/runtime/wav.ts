/**
 * PCM → WAV：本仓库**唯一**的生产用 wav 头实现。
 *
 * 背景（对齐 Agent 的 ISSUE #4）：`packages/render/scripts/wav.ts` 与
 * `eval/src/render/wav.ts` 各有一份 44 字节头，都是 demo/评测用、吃 Float32。
 * TTS 的 `concatSegments()` 直接产出 `Int16Array`，不能再复制第三份头。
 * 这里给 Int16 版本；render/eval 应改为依赖 `@video/tts` 导出的 `encodeWav`。
 *
 * 格式固定：RIFF / WAVE / PCM / 单声道 / 16-bit / little-endian。
 * 解析端同样严格：多一个 data 块、data 后面多一截字节，都当成“疑似多 fragment”拒绝。
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { WavFormatError } from "./errors.js";

export const WAV_HEADER_BYTES = 44;
export const WAV_PCM_FORMAT = 1;
export const WAV_CHANNELS = 1;
export const WAV_BITS_PER_SAMPLE = 16;

export interface WavData {
  readonly pcm: Int16Array;
  readonly sampleRate: number;
  readonly channels: 1;
  readonly bitsPerSample: 16;
}

function assertSampleRate(sampleRate: number): void {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError(`sampleRate 必须是 8000–192000 的整数，实际 ${String(sampleRate)}`);
  }
}

function assertPcm(pcm: Int16Array): void {
  if (!(pcm instanceof Int16Array)) {
    throw new TypeError("pcm 必须是 Int16Array（不做 Float32 转换，避免多一层舍入）");
  }
}

/**
 * 编码成 16-bit mono WAV。
 *
 * 头布局与 render/eval 的现有实现逐字节一致：
 * `RIFF | size | WAVE | fmt  | 16 | 1 | channels | sampleRate | byteRate | blockAlign | 16 | data | dataSize`
 */
export function encodeWav(pcm: Int16Array, sampleRate: number): Uint8Array {
  assertPcm(pcm);
  assertSampleRate(sampleRate);

  const dataSize = pcm.length * 2;
  if (dataSize > 0xffff_ffff - 36) {
    throw new RangeError(`PCM 太大，WAV 的 32 位长度装不下：${dataSize} bytes`);
  }

  const buffer = Buffer.alloc(WAV_HEADER_BYTES + dataSize);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(WAV_PCM_FORMAT, 20);
  buffer.writeUInt16LE(WAV_CHANNELS, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * WAV_CHANNELS * 2, 28);
  buffer.writeUInt16LE(WAV_CHANNELS * 2, 32);
  buffer.writeUInt16LE(WAV_BITS_PER_SAMPLE, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);

  // 显式小端逐样本写，不依赖宿主机 TypedArray 内存布局。
  for (let i = 0; i < pcm.length; i += 1) {
    buffer.writeInt16LE(pcm[i]!, WAV_HEADER_BYTES + i * 2);
  }

  // 返回普通 Uint8Array 视图（不是 Buffer），调用方不需要依赖 Node Buffer 类型。
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** 落盘：自动建目录；先写临时文件再 rename，避免半截 wav 被缓存命中。 */
export function writeWav(filePath: string, pcm: Int16Array, sampleRate: number): void {
  const buffer = encodeWav(pcm, sampleRate);
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, buffer);
  try {
    renameSync(tmpPath, filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "EPERM") {
      rmSync(tmpPath, { force: true });
      throw error;
    }
    // Windows：目标已存在时 rename 可能失败；缓存路径是内容寻址，覆盖等价即可。
    rmSync(filePath, { force: true });
    renameSync(tmpPath, filePath);
  }
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i += 1) {
    text += String.fromCharCode(bytes[offset + i]!);
  }
  return text;
}

/**
 * 严格解析单声道 16-bit PCM WAV。
 *
 * 为什么这么严：api_v2 的流式模式会先写一个 **dataSize=0** 的头，再往后追加多段
 * fragment；如果客户端把整段当 wav 收下，会得到“头说 0 样本、后面却有一堆字节”。
 * 这里直接拒绝，正好把“多 fragment”挡在入口。
 */
export function parseWav(bytes: Uint8Array): WavData {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("parseWav 只接受 Uint8Array/Buffer");
  }
  if (bytes.length < WAV_HEADER_BYTES) {
    throw new WavFormatError("WAV_TRUNCATED", `WAV 不足 ${WAV_HEADER_BYTES} 字节：${bytes.length}`);
  }

  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(view, 0, 4) !== "RIFF" || ascii(view, 8, 4) !== "WAVE") {
    throw new WavFormatError("WAV_NOT_RIFF", "不是 RIFF/WAVE 文件");
  }

  const riffSize = view.readUInt32LE(4);
  const declaredTotal = riffSize + 8;
  // 允许末尾一个 0 pad（chunk 奇数长度对齐）。
  const paddedTotal = declaredTotal + 1;
  if (declaredTotal !== view.length && !(paddedTotal === view.length && view[view.length - 1] === 0)) {
    throw new WavFormatError(
      "WAV_TRAILING_BYTES",
      `WAV 头声明 ${declaredTotal} 字节，实际 ${view.length} 字节：疑似多 fragment 拼接或文件被追加`,
    );
  }

  let offset = 12;
  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null =
    null;
  let dataOffset = -1;
  let dataSize = -1;
  let dataChunks = 0;

  while (offset + 8 <= view.length) {
    const chunkId = ascii(view, offset, 4);
    const chunkSize = view.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkStart + chunkSize > view.length) {
      throw new WavFormatError(
        "WAV_TRUNCATED",
        `chunk ${chunkId} 声明 ${chunkSize} 字节，超出文件长度`,
      );
    }

    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw new WavFormatError("WAV_UNSUPPORTED_FORMAT", `fmt chunk 只有 ${chunkSize} 字节`);
      }
      format = {
        audioFormat: view.readUInt16LE(chunkStart),
        channels: view.readUInt16LE(chunkStart + 2),
        sampleRate: view.readUInt32LE(chunkStart + 4),
        bitsPerSample: view.readUInt16LE(chunkStart + 14),
      };
    } else if (chunkId === "data") {
      dataChunks += 1;
      if (dataChunks > 1) {
        throw new WavFormatError("WAV_MULTIPLE_DATA", "WAV 里有多个 data chunk：疑似多 fragment");
      }
      dataOffset = chunkStart;
      dataSize = chunkSize;
    }

    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (format === null) {
    throw new WavFormatError("WAV_UNSUPPORTED_FORMAT", "缺少 fmt chunk");
  }
  if (
    format.audioFormat !== WAV_PCM_FORMAT ||
    format.channels !== WAV_CHANNELS ||
    format.bitsPerSample !== WAV_BITS_PER_SAMPLE
  ) {
    throw new WavFormatError(
      "WAV_UNSUPPORTED_FORMAT",
      `只接受 16-bit mono PCM：format=${format.audioFormat} channels=${format.channels} bits=${format.bitsPerSample}`,
    );
  }
  if (
    !Number.isInteger(format.sampleRate) ||
    format.sampleRate < 8_000 ||
    format.sampleRate > 192_000
  ) {
    throw new WavFormatError(
      "WAV_UNSUPPORTED_FORMAT",
      `WAV 采样率非法：${String(format.sampleRate)}`,
    );
  }

  if (dataOffset < 0) {
    throw new WavFormatError("WAV_EMPTY_DATA", "缺少 data chunk");
  }
  if (dataSize <= 0) {
    throw new WavFormatError("WAV_EMPTY_DATA", `data chunk 长度为 ${dataSize}`);
  }
  if (dataSize % 2 !== 0) {
    throw new WavFormatError("WAV_UNSUPPORTED_FORMAT", `16-bit PCM 的 data 长度必须是偶数：${dataSize}`);
  }
  if (dataOffset + dataSize !== view.length) {
    throw new WavFormatError(
      "WAV_TRAILING_BYTES",
      `data 结束于 ${dataOffset + dataSize}，文件长 ${view.length}：疑似多 fragment 拼接`,
    );
  }

  const pcm = new Int16Array(dataSize >>> 1);
  for (let i = 0; i < pcm.length; i += 1) {
    pcm[i] = view.readInt16LE(dataOffset + i * 2);
  }

  return {
    pcm,
    sampleRate: format.sampleRate,
    channels: 1,
    bitsPerSample: 16,
  };
}
