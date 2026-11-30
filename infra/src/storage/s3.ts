/**
 * S3 兼容存储：同一份实现同时服务 Cloudflare R2（region=auto）与
 * 阿里云 OSS（S3 兼容端点，region=oss-cn-*）。
 *
 * 差异只在配置（endpoint / region / 凭据），代码路径完全一致 —— 这正是
 * design-v1.0 §16「同一套渲染镜像，只换存储与凭据」的落点。
 */
import {
  type ListOptions,
  type ListResult,
  type PutOptions,
  type SignedUrlOptions,
  type StorageAdapter,
  type StorageObject,
  ObjectNotFoundError,
  StorageError,
  assertValidKey,
  encodeKeyPath,
  toBytes,
} from "./types.js";
import { type AwsCredentials, presignUrl, sha256Hex, signRequest } from "./sigv4.js";
import { parseListObjectsV2 } from "./xml.js";

export interface S3StorageOptions {
  kind: "r2" | "oss";
  /** 形如 https://<account>.r2.cloudflarestorage.com 或 https://oss-cn-hangzhou.aliyuncs.com */
  endpoint: string;
  bucket: string;
  region: string;
  credentials: AwsCredentials;
  /** true = <endpoint>/<bucket>/<key>（R2/OSS 都支持）；false = <bucket>.<endpoint>/<key> */
  forcePathStyle?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export class S3CompatibleStorage implements StorageAdapter {
  readonly kind: "r2" | "oss";
  readonly #endpoint: URL;
  readonly #bucket: string;
  readonly #region: string;
  readonly #credentials: AwsCredentials;
  readonly #forcePathStyle: boolean;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;

  constructor(options: S3StorageOptions) {
    this.kind = options.kind;
    this.#endpoint = new URL(options.endpoint);
    this.#bucket = options.bucket;
    this.#region = options.region;
    this.#credentials = options.credentials;
    this.#forcePathStyle = options.forcePathStyle ?? true;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
    this.#now = options.now ?? (() => new Date());

    if (!this.#endpoint.protocol.startsWith("http")) {
      throw new StorageError("BAD_ENDPOINT", `endpoint 必须是 http(s): ${options.endpoint}`);
    }
  }

  async put(key: string, body: Uint8Array | string, options: PutOptions = {}): Promise<StorageObject> {
    assertValidKey(key);
    const bytes = toBytes(body);
    const headers: Record<string, string> = {
      "content-type": options.contentType ?? "application/octet-stream",
      "content-length": String(bytes.byteLength),
    };
    if (options.cacheControl) headers["cache-control"] = options.cacheControl;
    for (const [name, value] of Object.entries(options.metadata ?? {})) {
      headers[`x-amz-meta-${name.toLowerCase()}`] = value;
    }

    const response = await this.#send("PUT", this.#objectUrl(key), { body: bytes, headers });
    if (!response.ok) throw await this.#error("PUT_FAILED", key, response);

    const etag = (response.headers.get("etag") ?? "").replace(/^"|"$/g, "");
    return {
      key,
      size: bytes.byteLength,
      etag: etag || sha256Hex(bytes),
      contentType: headers["content-type"],
      lastModified: this.#now().getTime(),
    };
  }

  async get(key: string): Promise<Uint8Array> {
    assertValidKey(key);
    const response = await this.#send("GET", this.#objectUrl(key), {});
    if (response.status === 404) throw new ObjectNotFoundError(key);
    if (!response.ok) throw await this.#error("GET_FAILED", key, response);
    return new Uint8Array(await response.arrayBuffer());
  }

  async head(key: string): Promise<StorageObject | null> {
    assertValidKey(key);
    const response = await this.#send("HEAD", this.#objectUrl(key), {});
    if (response.status === 404) return null;
    if (!response.ok) throw await this.#error("HEAD_FAILED", key, response);

    const size = Number(response.headers.get("content-length") ?? "0");
    const lastModified = Date.parse(response.headers.get("last-modified") ?? "") || this.#now().getTime();
    return {
      key,
      size,
      etag: (response.headers.get("etag") ?? "").replace(/^"|"$/g, ""),
      contentType: response.headers.get("content-type") ?? undefined,
      lastModified,
    };
  }

  async delete(key: string): Promise<boolean> {
    assertValidKey(key);
    const response = await this.#send("DELETE", this.#objectUrl(key), {});
    if (response.status === 404) return false;
    if (!response.ok) throw await this.#error("DELETE_FAILED", key, response);
    return true;
  }

  async list(options: ListOptions = {}): Promise<ListResult> {
    const limit = Math.min(Math.max(1, options.limit ?? 1000), 1000);
    const url = this.#bucketUrl();
    url.searchParams.set("list-type", "2");
    url.searchParams.set("max-keys", String(limit));
    if (options.prefix) url.searchParams.set("prefix", options.prefix);
    if (options.cursor) url.searchParams.set("continuation-token", options.cursor);

    const response = await this.#send("GET", url, {});
    if (!response.ok) throw await this.#error("LIST_FAILED", options.prefix ?? "", response);

    const parsed = parseListObjectsV2(await response.text());
    return {
      objects: parsed.objects.map((object) => ({
        key: object.key,
        size: object.size,
        etag: object.etag,
        lastModified: object.lastModified,
      })),
      ...(parsed.truncated && parsed.nextToken ? { cursor: parsed.nextToken } : {}),
    };
  }

  async signedUrl(key: string, options: SignedUrlOptions = {}): Promise<string> {
    assertValidKey(key);
    const headers: Record<string, string> = {};
    if (options.method === "PUT" && options.contentType) headers["content-type"] = options.contentType;
    return presignUrl({
      method: options.method ?? "GET",
      url: this.#objectUrl(key).toString(),
      expiresIn: options.expiresIn ?? 3600,
      headers,
      region: this.#region,
      service: "s3",
      credentials: this.#credentials,
      now: this.#now(),
    });
  }

  #objectUrl(key: string): URL {
    const url = this.#bucketUrl();
    url.pathname = `${url.pathname.replace(/\/$/, "")}/${encodeKeyPath(key)}`;
    return url;
  }

  #bucketUrl(): URL {
    const url = new URL(this.#endpoint.toString());
    if (this.#forcePathStyle) {
      url.pathname = `${url.pathname.replace(/\/$/, "")}/${this.#bucket}`;
    } else {
      url.host = `${this.#bucket}.${url.host}`;
    }
    return url;
  }

  async #send(
    method: string,
    url: URL,
    init: { body?: Uint8Array; headers?: Record<string, string> },
  ): Promise<Response> {
    const signed = signRequest({
      method,
      url: url.toString(),
      headers: init.headers,
      body: init.body,
      region: this.#region,
      service: "s3",
      credentials: this.#credentials,
      now: this.#now(),
    });

    // host 由 fetch 自己写，不手动传（签名里仍然包含它）。
    const { host: _host, ...headers } = signed.headers;
    try {
      return await this.#fetch(url, {
        method,
        headers,
        body: init.body,
      });
    } catch (error) {
      throw new StorageError("NETWORK", `请求 ${method} ${url.pathname} 失败: ${(error as Error).message}`);
    }
  }

  async #error(code: string, key: string, response: Response): Promise<StorageError> {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 500);
    } catch {
      detail = "<no body>";
    }
    const mapped = response.status === 403 ? "ACCESS_DENIED" : code;
    return new StorageError(mapped, `${mapped} ${response.status} ${key} ${detail}`, response.status);
  }
}
