/**
 * AssetStore：putAsset / resolveAsset / assetPath。
 *
 * 布局（内容寻址，先写对象后写元数据）：
 *   assets/sha256/<前2位>/<64 hex>            ← 原始字节
 *   assets/sha256/<前2位>/<64 hex>.meta.json   ← {kind, contentType, size, ...}
 *
 * 同一份字节 = 同一个 assetId = 同一个 key；重复上传不重复占用空间。
 * 元数据由第一个写入者定义（内容相同则 contentType 也应相同；不同则保留首个）。
 */
import { sha256Hex } from "../storage/hash.js";
import type { StorageAdapter, SignedUrlOptions } from "../storage/types.js";
import {
  type AssetKind,
  type AssetMeta,
  type ResolvedAsset,
  AssetError,
  AssetNotFoundError,
  InvalidAssetIdError,
} from "./types.js";

const ASSET_ID_RE = /^sha256:([a-f0-9]{64})$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const KEY_PREFIX = "assets/sha256";
const META_SUFFIX = ".meta.json";
const FALLBACK_CONTENT_TYPE = "application/octet-stream";

const KIND_CONTENT_TYPES: Record<AssetKind, string> = {
  image: "image/png",
  audio: "audio/wav",
  video: "video/mp4",
  font: "font/ttf",
};

const EXTENSION_CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
};

export interface PutAssetOptions {
  contentType?: string;
  /** 仅用于推断 contentType，不进 key（内容寻址不依赖文件名） */
  filename?: string;
  now?: number;
}

export class AssetStore {
  readonly #storage: StorageAdapter;

  constructor(storage: StorageAdapter) {
    this.#storage = storage;
  }

  get storage(): StorageAdapter {
    return this.#storage;
  }

  /**
   * 写入素材，返回内容寻址 id（`sha256:<hex>`）。
   * 已存在则直接返回同一 id（不覆盖元数据）。
   */
  async putAsset(bytes: Uint8Array, kind: AssetKind, options: PutAssetOptions = {}): Promise<string> {
    assertKind(kind);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new AssetError("EMPTY_ASSET", "素材不能为空");
    }

    const hash = sha256Hex(bytes);
    const key = assetKeyForHash(hash);
    const assetId = `sha256:${hash}`;

    // 元数据已存在 = 这份内容已经完整入库，直接幂等返回。
    if (await this.#storage.head(metaKeyFor(key))) return assetId;

    const contentType =
      options.contentType ?? inferContentType(kind, options.filename) ?? KIND_CONTENT_TYPES[kind];
    await this.#storage.put(key, bytes, { contentType });

    const meta: AssetMeta = {
      assetId,
      kind,
      contentType,
      size: bytes.byteLength,
      createdAt: options.now ?? Date.now(),
      ...(options.filename ? { filename: options.filename } : {}),
    };
    await this.#storage.put(metaKeyFor(key), JSON.stringify(meta), {
      contentType: "application/json",
    });

    return assetId;
  }

  /** assetId → {key, contentType, size, localPath?}。 */
  async resolveAsset(assetId: string): Promise<ResolvedAsset> {
    const key = this.assetPath(assetId);
    const head = await this.#storage.head(key);
    if (!head) throw new AssetNotFoundError(assetId);

    const meta = await this.#readMeta(key);
    if (meta && meta.size !== head.size) {
      throw new AssetError(
        "ASSET_SIZE_MISMATCH",
        `素材元数据与对象大小不一致: ${assetId}（meta=${meta.size}, object=${head.size}）`,
      );
    }

    const localPath = this.#storage.localPath?.(key);
    return {
      key,
      contentType: meta?.contentType ?? FALLBACK_CONTENT_TYPE,
      size: head.size,
      ...(localPath ? { localPath } : {}),
    };
  }

  /** assetId → 存储键（纯函数，不查存储）。 */
  assetPath(assetId: string): string {
    return assetKeyForHash(parseAssetId(assetId));
  }

  async exists(assetId: string): Promise<boolean> {
    return (await this.#storage.head(this.assetPath(assetId))) !== null;
  }

  async getBytes(assetId: string): Promise<Uint8Array> {
    return this.#storage.get(this.assetPath(assetId));
  }

  async readMeta(assetId: string): Promise<AssetMeta | null> {
    return this.#readMeta(this.assetPath(assetId));
  }

  async signedUrl(assetId: string, options: SignedUrlOptions = {}): Promise<string> {
    return this.#storage.signedUrl(this.assetPath(assetId), options);
  }

  async #readMeta(key: string): Promise<AssetMeta | null> {
    const metaKey = metaKeyFor(key);
    if (!(await this.#storage.head(metaKey))) return null;
    const bytes = await this.#storage.get(metaKey);
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as AssetMeta;
    } catch {
      throw new AssetError("ASSET_META_CORRUPT", `素材元数据损坏: ${metaKey}`);
    }
  }
}

export function parseAssetId(assetId: string): string {
  const match = ASSET_ID_RE.exec(assetId);
  if (!match) throw new InvalidAssetIdError(assetId);
  return match[1]!;
}

export function assetKeyForHash(hash: string): string {
  if (!HASH_RE.test(hash)) throw new InvalidAssetIdError(`sha256:${hash}`);
  return `${KEY_PREFIX}/${hash.slice(0, 2)}/${hash}`;
}

export function assetIdForHash(hash: string): string {
  if (!HASH_RE.test(hash)) throw new InvalidAssetIdError(`sha256:${hash}`);
  return `sha256:${hash}`;
}

function metaKeyFor(key: string): string {
  return `${key}${META_SUFFIX}`;
}

function assertKind(kind: string): asserts kind is AssetKind {
  if (!(kind in KIND_CONTENT_TYPES)) {
    throw new AssetError("BAD_ASSET_KIND", `未知素材类型: ${kind}（image | audio | video | font）`);
  }
}

export function inferContentType(kind: AssetKind, filename?: string): string | undefined {
  if (!filename) return undefined;
  const extension = filename.split(".").pop()?.toLowerCase();
  if (!extension) return undefined;
  const byExtension = EXTENSION_CONTENT_TYPES[extension];
  if (!byExtension) return undefined;
  // 只接受与 kind 同族的扩展名，避免把 .png 当 audio 传进来。
  if (!byExtension.startsWith(`${kind}/`)) return undefined;
  return byExtension;
}
