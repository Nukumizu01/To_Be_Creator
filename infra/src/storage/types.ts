/**
 * 存储适配器统一接口。local / R2 / OSS 三个实现必须行为一致（错误类型、返回值）。
 *
 * 为什么不用 SDK：R2 与 OSS 都兼容 S3 协议，用 node:crypto 自己签 SigV4
 * （storage/sigv4.ts）可以三个环境零依赖运行；SDK 只在本机 Windows 上增加安装风险。
 * 代价：multipart / 断点续传没实现（v1 产物 ≤ 数百 MB，单次 PUT 够用）。
 */

export type StorageKind = "local" | "r2" | "oss";

export interface StorageObject {
  key: string;
  size: number;
  etag: string;
  contentType?: string;
  lastModified: number;
}

export interface PutOptions {
  contentType?: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
}

export interface ListOptions {
  prefix?: string;
  limit?: number;
  /** 上一页返回的 cursor（不透明） */
  cursor?: string;
}

export interface ListResult {
  objects: StorageObject[];
  cursor?: string;
}

export interface SignedUrlOptions {
  method?: "GET" | "PUT";
  expiresIn?: number;
  contentType?: string;
}

export interface StorageAdapter {
  readonly kind: StorageKind;
  put(key: string, body: Uint8Array | string, options?: PutOptions): Promise<StorageObject>;
  get(key: string): Promise<Uint8Array>;
  head(key: string): Promise<StorageObject | null>;
  delete(key: string): Promise<boolean>;
  list(options?: ListOptions): Promise<ListResult>;
  signedUrl(key: string, options?: SignedUrlOptions): Promise<string>;
  /** 仅本地实现：返回可直接给 ffmpeg/文件系统用的绝对路径 */
  localPath?(key: string): string;
}

export class StorageError extends Error {
  override readonly name: string = "StorageError";
  readonly code: string;
  constructor(code: string, message: string, readonly status?: number) {
    super(message);
    this.code = code;
  }
}

export class ObjectNotFoundError extends StorageError {
  override readonly name = "ObjectNotFoundError";
  constructor(key: string) {
    super("OBJECT_NOT_FOUND", `对象不存在: ${key}`, 404);
  }
}

export class InvalidStorageKeyError extends StorageError {
  override readonly name = "InvalidStorageKeyError";
  constructor(key: string, reason: string) {
    super("INVALID_KEY", `非法存储键 "${key}"：${reason}`);
  }
}

/**
 * 统一 key 规则（三个实现共用，避免 local 能存 R2 存不了）：
 *   - 相对路径、正斜杠分隔、不允许 `..` / 绝对路径 / 反斜杠 / 控制字符；
 *   - 每段 1..255 字节，总长 ≤ 1024；
 *   - 允许中文等 UTF-8 字符（URL 编码由适配器负责）。
 */
export function assertValidKey(key: string): void {
  if (typeof key !== "string" || key.length === 0) throw new InvalidStorageKeyError(String(key), "空 key");
  if (key.length > 1024) throw new InvalidStorageKeyError(key, "长度超过 1024");
  if (key.startsWith("/")) throw new InvalidStorageKeyError(key, "不允许绝对路径");
  if (key.includes("\\")) throw new InvalidStorageKeyError(key, "不允许反斜杠");
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new InvalidStorageKeyError(key, "包含控制字符");
  for (const segment of key.split("/")) {
    if (segment.length === 0) throw new InvalidStorageKeyError(key, "不允许空路径段");
    if (segment === "." || segment === "..") throw new InvalidStorageKeyError(key, "不允许 . / .. 路径段");
    if (segment.length > 255) throw new InvalidStorageKeyError(key, "路径段超过 255");
  }
}

/** 按段做 RFC3986 编码（保留 `/`），S3 与用签名的路径必须一致。 */
export function encodeKeyPath(key: string): string {
  return key.split("/").map(rfc3986).join("/");
}

export function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function toBytes(body: Uint8Array | string): Uint8Array {
  return typeof body === "string" ? new TextEncoder().encode(body) : body;
}
