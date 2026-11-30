/**
 * 素材（内容寻址）。
 *
 * 身份 = 内容哈希：`assetId = sha256:<64 hex>`，与 `@video/spec` 的 AssetId 同格式。
 * 存储复用 `StorageAdapter`，哈希复用 `storage/hash.ts` —— 本模块不自己实现两者。
 */

/** 与 packages/spec/src/primitives.ts 的 AssetKindSchema 对齐（不 import，避免跨包依赖）。 */
export type AssetKind = "image" | "audio" | "video" | "font";

export interface ResolvedAsset {
  /** 存储键（三端一致，可直接给 StorageAdapter） */
  key: string;
  contentType: string;
  size: number;
  /** 仅 local：可直接给 ffmpeg / 文件系统用的绝对路径 */
  localPath?: string;
}

export interface AssetMeta {
  assetId: string;
  kind: AssetKind;
  contentType: string;
  size: number;
  createdAt: number;
  filename?: string;
}

export class AssetError extends Error {
  override readonly name: string = "AssetError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class InvalidAssetIdError extends AssetError {
  override readonly name = "InvalidAssetIdError";
  constructor(assetId: string) {
    super("INVALID_ASSET_ID", `assetId 必须是 sha256:<64 位小写 hex>，收到: ${assetId}`);
  }
}

export class AssetNotFoundError extends AssetError {
  override readonly name = "AssetNotFoundError";
  constructor(assetId: string) {
    super("ASSET_NOT_FOUND", `素材不存在: ${assetId}`);
  }
}
