/**
 * 测试用 S3 兼容服务：验证请求路径/签名头/往返语义，不联网。
 * storage.test.ts 与 assets.test.ts 共用（避免两套 mock 漂移）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { sha256Hex } from "../src/storage/hash.js";

export interface MockS3Object {
  body: Uint8Array;
  contentType: string;
}

export interface MockS3Request {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body?: Uint8Array;
}

export interface MockS3 {
  endpoint: string;
  requests: MockS3Request[];
  objects: Map<string, MockS3Object>;
  close: () => Promise<void>;
}

export function startMockS3(bucket: string): Promise<MockS3> {
  const objects = new Map<string, MockS3Object>();
  const requests: MockS3Request[] = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: new Uint8Array(body),
      });

      const path = decodeURIComponent(url.pathname);
      const key = path.split("/").slice(2).join("/");

      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const contents = [...objects.entries()]
          .filter(([objectKey]) => objectKey.startsWith(prefix))
          .map(
            ([objectKey, object]) =>
              `<Contents><Key>${escapeXml(objectKey)}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified>` +
              `<ETag>"${sha256Hex(object.body)}"</ETag><Size>${object.body.byteLength}</Size></Contents>`,
          )
          .join("");
        const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`;
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(xml);
        return;
      }

      if (req.method === "PUT") {
        objects.set(key, {
          body: new Uint8Array(body),
          contentType: String(req.headers["content-type"] ?? ""),
        });
        res.writeHead(200, { etag: `"${sha256Hex(new Uint8Array(body))}"` });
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
          etag: `"${sha256Hex(object.body)}"`,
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
        res.writeHead(200, {
          "content-length": String(object.body.byteLength),
          "content-type": object.contentType,
        });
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

  return new Promise<MockS3>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        endpoint: `http://127.0.0.1:${port}`,
        requests,
        objects,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
