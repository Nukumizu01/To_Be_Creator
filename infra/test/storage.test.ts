import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { LocalStorage } from "../src/storage/local.js";
import { S3CompatibleStorage } from "../src/storage/s3.js";
import { createStorage, storageFromEnv } from "../src/storage/factory.js";
import { signRequest, presignUrl } from "../src/storage/sigv4.js";
import { ObjectNotFoundError, StorageError, assertValidKey } from "../src/storage/types.js";
import { parseListObjectsV2 } from "../src/storage/xml.js";
import { tempDir } from "./helpers.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

test("local：put/get/head/list/delete + 原子写（无 .tmp 残留）", async () => {
  const root = tempDir("vibe-storage-");
  const storage = new LocalStorage({ root });

  try {
    const put = await storage.put("proj/a.txt", "hello 世界", { contentType: "text/plain" });
    assert.equal(put.size, encoder.encode("hello 世界").byteLength);
    assert.equal(put.etag, sha256("hello 世界"));

    assert.equal(decoder.decode(await storage.get("proj/a.txt")), "hello 世界");
    const head = await storage.head("proj/a.txt");
    assert.equal(head?.size, put.size);
    assert.equal(head?.etag, put.etag);

    await storage.put("proj/b/c.mp4", new Uint8Array([1, 2, 3]));
    await storage.put("other/d.txt", "x");

    const first = await storage.list({ prefix: "proj/", limit: 1 });
    assert.equal(first.objects.length, 1);
    assert.equal(first.objects[0]!.key, "proj/a.txt");
    assert.ok(first.cursor, "还有下一页必须给 cursor");

    const second = await storage.list({ prefix: "proj/", limit: 1, cursor: first.cursor });
    assert.equal(second.objects.length, 1);
    assert.equal(second.objects[0]!.key, "proj/b/c.mp4");
    assert.equal(second.cursor, undefined);

    assert.equal(await storage.delete("proj/a.txt"), true);
    assert.equal(await storage.delete("proj/a.txt"), false);
    assert.equal(await storage.head("proj/a.txt"), null);
    await assert.rejects(() => storage.get("proj/a.txt"), ObjectNotFoundError);

    const url = await storage.signedUrl("proj/b/c.mp4");
    assert.match(url, /^file:\/\//);
  } finally {
    await storage.delete("proj/b/c.mp4");
    await storage.delete("other/d.txt");
  }
});

test("key 规则：拒绝路径穿越/绝对路径/反斜杠/空段", () => {
  for (const bad of ["../etc/passwd", "/abs", "a\\b", "a//b", "a/../b", "", "a/./b", "x".repeat(300)]) {
    assert.throws(() => assertValidKey(bad), /非法存储键/);
  }
  assert.doesNotThrow(() => assertValidKey("chapters/ch01/audio.wav"));
});

test("SigV4 官方测试向量：IAM ListUsers", () => {
  const signed = signRequest({
    method: "GET",
    url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    region: "us-east-1",
    service: "iam",
    credentials: {
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    },
    now: new Date("2015-08-30T12:36:00Z"),
    signPayloadHeader: false,
  });

  assert.equal(signed.signature, "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  assert.match(signed.headers["authorization"]!, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/iam\/aws4_request/);
  assert.match(signed.headers["authorization"]!, /SignedHeaders=content-type;host;x-amz-date/);
});

test("预签名 URL：包含签名四件套且有效期受限", () => {
  const url = presignUrl({
    method: "PUT",
    url: "https://acc.r2.cloudflarestorage.com/bucket/proj/a.txt",
    headers: { "content-type": "image/png" },
    expiresIn: 600,
    region: "auto",
    service: "s3",
    credentials: { accessKeyId: "key", secretAccessKey: "secret" },
    now: new Date("2026-01-01T00:00:00Z"),
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "600");
  assert.match(parsed.searchParams.get("X-Amz-Credential")!, /\/auto\/s3\/aws4_request$/);
  assert.equal(parsed.searchParams.get("X-Amz-SignedHeaders"), "content-type;host");
  assert.match(parsed.searchParams.get("X-Amz-Signature")!, /^[0-9a-f]{64}$/);
});

interface MockObject {
  body: Uint8Array;
  contentType: string;
}

function startMockS3(bucket: string) {
  const objects = new Map<string, MockObject>();
  const requests: { method: string; url: string; headers: IncomingMessage["headers"]; body?: Uint8Array }[] = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: new Uint8Array(body) });

      const path = decodeURIComponent(url.pathname);
      const key = path.split("/").slice(2).join("/");

      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const contents = [...objects.entries()]
          .filter(([objectKey]) => objectKey.startsWith(prefix))
          .map(
            ([objectKey, object]) =>
              `<Contents><Key>${escapeXml(objectKey)}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified>` +
              `<ETag>"${sha256(object.body)}"</ETag><Size>${object.body.byteLength}</Size></Contents>`,
          )
          .join("");
        const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`;
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(xml);
        return;
      }

      if (req.method === "PUT") {
        objects.set(key, { body: new Uint8Array(body), contentType: String(req.headers["content-type"] ?? "") });
        res.writeHead(200, { etag: `"${sha256(new Uint8Array(body))}"` });
        res.end();
        return;
      }

      const object = objects.get(key);
      if (req.method === "HEAD") {
        if (!object) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "content-length": String(object.body.byteLength),
          etag: `"${sha256(object.body)}"`,
          "last-modified": "Thu, 01 Jan 2026 00:00:00 GMT",
          "content-type": object.contentType,
        });
        res.end();
        return;
      }

      if (req.method === "GET") {
        if (!object) {
          res.writeHead(404, { "content-type": "application/xml" });
          res.end("<Error><Code>NoSuchKey</Code></Error>");
          return;
        }
        res.writeHead(200, { "content-length": String(object.body.byteLength), "content-type": object.contentType });
        res.end(Buffer.from(object.body));
        return;
      }

      if (req.method === "DELETE") {
        if (!object) {
          res.writeHead(404);
          res.end();
          return;
        }
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });
  });

  return new Promise<{
    endpoint: string;
    requests: typeof requests;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        endpoint: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

test("S3 兼容适配器：真实 HTTP 往返（PUT/GET/HEAD/LIST/DELETE）+ 请求已签名", async () => {
  const mock = await startMockS3("bucket");
  const storage = new S3CompatibleStorage({
    kind: "r2",
    endpoint: mock.endpoint,
    bucket: "bucket",
    region: "auto",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
  });

  try {
    const body = encoder.encode("渲染产物 01");
    const put = await storage.put("proj/final 1.mp4", body, { contentType: "video/mp4" });
    assert.equal(put.size, body.byteLength);
    assert.equal(put.etag, sha256(body));

    assert.equal(decoder.decode(await storage.get("proj/final 1.mp4")), "渲染产物 01");

    const head = await storage.head("proj/final 1.mp4");
    assert.equal(head?.size, body.byteLength);
    assert.equal(head?.contentType, "video/mp4");
    assert.equal(head?.lastModified, Date.parse("2026-01-01T00:00:00Z"));

    const list = await storage.list({ prefix: "proj/" });
    assert.equal(list.objects.length, 1);
    assert.equal(list.objects[0]!.key, "proj/final 1.mp4");
    assert.equal(list.cursor, undefined);

    await storage.list({ prefix: "proj/", cursor: "token-1" });
    assert.ok(
      mock.requests.some((request) => request.url.includes("continuation-token=token-1")),
      "cursor 必须映射到 continuation-token",
    );

    assert.equal(await storage.head("proj/missing.mp4"), null);
    await assert.rejects(() => storage.get("proj/missing.mp4"), ObjectNotFoundError);
    assert.equal(await storage.delete("proj/missing.mp4"), false);
    assert.equal(await storage.delete("proj/final 1.mp4"), true);

    for (const request of mock.requests) {
      const authorization = request.headers["authorization"];
      assert.match(
        String(authorization),
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=/,
      );
      assert.match(String(request.headers["x-amz-content-sha256"]), /^[0-9a-f]{64}$/);
      assert.equal(request.headers["host"], `127.0.0.1:${new URL(mock.endpoint).port}`);
    }

    const signed = await storage.signedUrl("proj/final 1.mp4", { method: "PUT", expiresIn: 900, contentType: "video/mp4" });
    assert.match(signed, /X-Amz-Signature=[0-9a-f]{64}/);
    assert.match(signed, /X-Amz-Expires=900/);
    assert.match(signed, /proj\/final%201.mp4/);
  } finally {
    await mock.close();
  }
});

test("S3 适配器：403 映射为 ACCESS_DENIED", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(403);
    res.end("<Error><Code>AccessDenied</Code></Error>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  const storage = new S3CompatibleStorage({
    kind: "oss",
    endpoint: `http://127.0.0.1:${port}`,
    bucket: "b",
    region: "oss-cn-hangzhou",
    credentials: { accessKeyId: "k", secretAccessKey: "s" },
  });

  try {
    await assert.rejects(() => storage.get("a.txt"), (error: unknown) => {
      return error instanceof StorageError && error.code === "ACCESS_DENIED" && error.status === 403;
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("工厂：local / r2 / oss 同一接口，env 缺变量明确报错", () => {
  const local = createStorage({ kind: "local", root: tempDir("vibe-factory-") });
  assert.equal(local.kind, "local");

  const r2 = createStorage({
    kind: "r2",
    accountId: "acc",
    bucket: "b",
    accessKeyId: "k",
    secretAccessKey: "s",
  });
  assert.equal(r2.kind, "r2");

  const oss = createStorage({
    kind: "oss",
    endpoint: "https://oss-cn-hangzhou.aliyuncs.com",
    bucket: "b",
    region: "oss-cn-hangzhou",
    accessKeyId: "k",
    secretAccessKey: "s",
  });
  assert.equal(oss.kind, "oss");

  assert.equal(storageFromEnv({ STORAGE_DRIVER: "local", STORAGE_LOCAL_ROOT: tempDir("vibe-env-") }).kind, "local");
  assert.throws(() => storageFromEnv({ STORAGE_DRIVER: "r2", R2_BUCKET: "b" }), /缺少环境变量 R2_ACCESS_KEY_ID/);
  assert.throws(() => storageFromEnv({ STORAGE_DRIVER: "nope" }), /未知 STORAGE_DRIVER/);
});

test("ListObjectsV2 XML 解析：实体、ETag 引号、截断标记", () => {
  const xml = `<?xml version="1.0"?><ListBucketResult>
    <IsTruncated>true</IsTruncated>
    <NextContinuationToken>next-1</NextContinuationToken>
    <Contents><Key>a&amp;b.mp4</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"abc"</ETag><Size>12</Size></Contents>
  </ListBucketResult>`;
  const parsed = parseListObjectsV2(xml);
  assert.equal(parsed.objects.length, 1);
  assert.equal(parsed.objects[0]!.key, "a&b.mp4");
  assert.equal(parsed.objects[0]!.etag, "abc");
  assert.equal(parsed.objects[0]!.size, 12);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.nextToken, "next-1");
});
