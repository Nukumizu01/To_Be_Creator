/**
 * 本地磁盘存储（开发 / 单机渲染）。
 *
 * key 直接映射到 <root>/<key>；写入先落 .tmp 再 rename，避免半截文件被下游读到。
 * etag = sha256(body)，和 R2/OSS 的 ETag 语义一致（内容哈希）。
 * signedUrl 返回 file:// URL（仅本机可用），不是网络地址 —— 这是 local 与云端的
 * 唯一行为差异，调用方不要把它当成可分享链接。
 */
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256Hex } from "./hash.js";
import {
  type ListOptions,
  type ListResult,
  type PutOptions,
  type SignedUrlOptions,
  type StorageAdapter,
  type StorageObject,
  InvalidStorageKeyError,
  ObjectNotFoundError,
  StorageError,
  assertValidKey,
  toBytes,
} from "./types.js";

export interface LocalStorageOptions {
  root: string;
  /** 默认 application/octet-stream */
  contentType?: string;
}

export class LocalStorage implements StorageAdapter {
  readonly kind = "local" as const;
  readonly root: string;

  constructor(options: LocalStorageOptions) {
    this.root = resolve(options.root);
  }

  async put(key: string, body: Uint8Array | string, options: PutOptions = {}): Promise<StorageObject> {
    assertValidKey(key);
    const bytes = toBytes(body);
    const target = this.#path(key);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temp, bytes);
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw new StorageError("PUT_FAILED", `写入失败: ${key} (${(error as Error).message})`);
    }
    return {
      key,
      size: bytes.byteLength,
      etag: etagOf(bytes),
      contentType: options.contentType,
      lastModified: Date.now(),
    };
  }

  async get(key: string): Promise<Uint8Array> {
    assertValidKey(key);
    try {
      return new Uint8Array(await readFile(this.#path(key)));
    } catch (error) {
      if (isNotFound(error)) throw new ObjectNotFoundError(key);
      throw new StorageError("GET_FAILED", `读取失败: ${key} (${(error as Error).message})`);
    }
  }

  async head(key: string): Promise<StorageObject | null> {
    assertValidKey(key);
    try {
      const info = await stat(this.#path(key));
      const bytes = await readFile(this.#path(key));
      return {
        key,
        size: info.size,
        etag: etagOf(new Uint8Array(bytes)),
        lastModified: Math.floor(info.mtimeMs),
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw new StorageError("HEAD_FAILED", `读取元数据失败: ${key} (${(error as Error).message})`);
    }
  }

  async delete(key: string): Promise<boolean> {
    assertValidKey(key);
    try {
      await rm(this.#path(key));
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw new StorageError("DELETE_FAILED", `删除失败: ${key} (${(error as Error).message})`);
    }
  }

  async list(options: ListOptions = {}): Promise<ListResult> {
    const prefix = options.prefix ?? "";
    if (prefix) assertValidKey(prefix.endsWith("/") ? `${prefix}_` : prefix); // 只校验，不要求存在
    const limit = Math.min(Math.max(1, options.limit ?? 1000), 1000);

    let entries: string[];
    try {
      entries = await readdir(this.root, { recursive: true, withFileTypes: true }).then((items) =>
        items
          .filter((item) => item.isFile() && !item.name.endsWith(".tmp"))
          .map((item) => {
            const parent = (item as unknown as { parentPath?: string }).parentPath ?? "";
            return join(parent, item.name).slice(this.root.length + 1).split(sep).join("/");
          }),
      );
    } catch (error) {
      if (isNotFound(error)) return { objects: [] };
      throw new StorageError("LIST_FAILED", `列目录失败: ${(error as Error).message}`);
    }

    const sorted = entries.filter((key) => key.startsWith(prefix)).sort();
    const start = options.cursor ? sorted.findIndex((key) => key > options.cursor!) : 0;
    if (start === -1) return { objects: [] };
    const page = sorted.slice(start, start + limit);
    const objects: StorageObject[] = [];
    for (const key of page) {
      const info = await this.head(key);
      if (info) objects.push(info);
    }
    const next = start + limit < sorted.length ? page[page.length - 1] : undefined;
    return next ? { objects, cursor: next } : { objects };
  }

  async signedUrl(key: string, options: SignedUrlOptions = {}): Promise<string> {
    assertValidKey(key);
    const info = await this.head(key);
    if (!info && options.method !== "PUT") throw new ObjectNotFoundError(key);
    return pathToFileURL(this.#path(key)).toString();
  }

  /** 绝对路径（不检查存在性；assets 解析与 ffmpeg 用）。 */
  localPath(key: string): string {
    assertValidKey(key);
    return this.#path(key);
  }

  /** 流式读取（渲染器读大文件用，不进内存） */
  createReadStream(key: string) {
    assertValidKey(key);
    return createReadStream(this.#path(key));
  }

  #path(key: string): string {
    const target = resolve(join(this.root, key));
    if (target !== this.root && !target.startsWith(this.root + sep)) {
      throw new InvalidStorageKeyError(key, "越出 root");
    }
    return target;
  }
}

/** 内容哈希即 ETag（与 R2/OSS 的 ETag 语义一致）。 */
export function etagOf(bytes: Uint8Array): string {
  return sha256Hex(bytes);
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT";
}
