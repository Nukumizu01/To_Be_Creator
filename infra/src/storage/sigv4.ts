/**
 * AWS Signature V4（R2 / OSS 的 S3 兼容接口都用它）。
 *
 * 只实现 v1 需要的两种用法：
 *   - 请求头签名（put/get/head/delete/list）
 *   - 预签名 URL（前端直传/直下）
 * 未实现：chunked 上传、STS、multipart。
 *
 * 正确性由 test/storage.test.ts 里的 AWS 官方测试向量锁死：
 *   GET https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08
 *   -> 5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7
 */
import { createHash, createHmac } from "node:crypto";
import { rfc3986 } from "./types.js";

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface SigningContext {
  region: string;
  service: string;
  credentials: AwsCredentials;
  /** 注入测试时间；默认 new Date() */
  now?: Date;
}

export interface SignRequestInput extends SigningContext {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  /**
   * 是否把 x-amz-content-sha256 放进 signed headers。
   * S3 语义为 true（默认）；IAM 官方测试向量为 false。
   */
  signPayloadHeader?: boolean;
}

export interface SignedRequest {
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  amzDate: string;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function amzDate(date: Date): { short: string; full: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { short: iso.slice(0, 8), full: iso };
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

export function signingKey(
  secretAccessKey: string,
  shortDate: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, shortDate);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

/** 把 URL 的 path + query 变成 canonical uri / query。 */
export function canonicalUriAndQuery(url: URL): { uri: string; query: string } {
  // AWS: 每段独立编码；已编码的 %XX 不应二次编码，这里用 decode 再 encode 保证稳定。
  const uri =
    url.pathname
      .split("/")
      .map((segment) => {
        try {
          return rfc3986(decodeURIComponent(segment));
        } catch {
          return rfc3986(segment);
        }
      })
      .join("/") || "/";

  const pairs: [string, string][] = [];
  for (const [key, value] of url.searchParams) {
    pairs.push([rfc3986(key), rfc3986(value)]);
  }
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  const query = pairs.map(([key, value]) => `${key}=${value}`).join("&");
  return { uri, query };
}

export function signRequest(input: SignRequestInput): SignedRequest {
  const url = new URL(input.url);
  const date = input.now ?? new Date();
  const { short, full } = amzDate(date);
  const payloadHash = sha256Hex(input.body ?? "");

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value.trim();
  }
  headers["host"] = url.host;
  headers["x-amz-date"] = full;
  if (input.signPayloadHeader !== false) headers["x-amz-content-sha256"] = payloadHash;
  if (input.credentials.sessionToken) headers["x-amz-security-token"] = input.credentials.sessionToken;

  const signedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");
  const { uri, query } = canonicalUriAndQuery(url);

  const canonicalRequest = [
    input.method.toUpperCase(),
    uri,
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${short}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", full, scope, sha256Hex(canonicalRequest)].join("\n");
  const key = signingKey(input.credentials.secretAccessKey, short, input.region, input.service);
  const signature = createHmac("sha256", key).update(stringToSign, "utf8").digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    headers: { ...headers, authorization },
    canonicalRequest,
    stringToSign,
    signature,
    amzDate: full,
  };
}

export interface PresignInput extends SigningContext {
  method: "GET" | "PUT";
  url: string;
  expiresIn?: number;
  /** 参与签名的额外响应头（如 PUT 的 content-type） */
  headers?: Record<string, string>;
}

/** 预签名 URL（query string 签名，payload 用 UNSIGNED-PAYLOAD）。 */
export function presignUrl(input: PresignInput): string {
  const url = new URL(input.url);
  const date = input.now ?? new Date();
  const { short, full } = amzDate(date);
  const expires = Math.min(Math.max(1, Math.floor(input.expiresIn ?? 3600)), 7 * 24 * 3600);
  const scope = `${short}/${input.region}/${input.service}/aws4_request`;

  const extraHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    extraHeaders[name.toLowerCase()] = value.trim();
  }
  const signedHeaderNames = ["host", ...Object.keys(extraHeaders)].sort();
  const host = url.host;
  const headerValues: Record<string, string> = { host, ...extraHeaders };

  const credential = `${input.credentials.accessKeyId}/${scope}`;
  const queryPairs: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", credential],
    ["X-Amz-Date", full],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", signedHeaderNames.join(";")],
  ];
  if (input.credentials.sessionToken) queryPairs.push(["X-Amz-Security-Token", input.credentials.sessionToken]);

  const existing: [string, string][] = [];
  for (const [key, value] of url.searchParams) existing.push([key, value]);
  const allPairs = [...existing, ...queryPairs].map(
    ([key, value]) => [rfc3986(key), rfc3986(value)] as [string, string],
  );
  allPairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));

  const canonicalQuery = allPairs.map(([key, value]) => `${key}=${value}`).join("&");
  const { uri } = canonicalUriAndQuery(url);
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headerValues[name]!.trim()}\n`).join("");

  const canonicalRequest = [
    input.method,
    uri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaderNames.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", full, scope, sha256Hex(canonicalRequest)].join("\n");
  const key = signingKey(input.credentials.secretAccessKey, short, input.region, input.service);
  const signature = createHmac("sha256", key).update(stringToSign, "utf8").digest("hex");

  url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
  return url.toString();
}
