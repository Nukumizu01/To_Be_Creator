/**
 * 测试用 mock GPT-SoVITS HTTP server。
 *
 * 只实现 api_v2 的 `POST /tts` 行为：读 JSON body、回 wav / JSON。
 * 每个请求都记账，用来断言“缓存命中 0 调用”和重试次数。
 */

import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { encodeWav } from "../src/runtime/wav.js";

export interface MockRequestRecord {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, unknown>;
}

export interface MockServer {
  readonly url: string;
  readonly requests: readonly MockRequestRecord[];
  close(): Promise<void>;
}

export type MockHandler = (
  request: MockRequestRecord,
  response: ServerResponse,
  index: number,
) => void | Promise<void>;

export async function startMockServer(handler: MockHandler): Promise<MockServer> {
  const requests: MockRequestRecord[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> = {};
      try {
        body = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = { raw };
      }
      const record: MockRequestRecord = {
        method: req.method ?? "",
        url: req.url ?? "",
        body,
      };
      requests.push(record);
      void Promise.resolve(handler(record, res, requests.length - 1)).catch(() => {
        res.destroy();
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** 确定性方波：整数幅值，trim 不会把它当静音。 */
export function tone(length: number, amplitude = 10_000): Int16Array {
  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    pcm[i] = i % 40 < 20 ? amplitude : -amplitude;
  }
  return pcm;
}

/** 中间挖掉一段静音的“复读”样本。 */
export function gappedTone(
  length: number,
  gapStart: number,
  gapLength: number,
  amplitude = 10_000,
): Int16Array {
  const pcm = tone(length, amplitude);
  pcm.fill(0, gapStart, gapStart + gapLength);
  return pcm;
}

export function sendWav(
  response: ServerResponse,
  pcm: Int16Array,
  sampleRate = 32_000,
): void {
  const body = encodeWav(pcm, sampleRate);
  response.writeHead(200, {
    "content-type": "audio/wav",
    "content-length": String(body.length),
  });
  response.end(body);
}

export function sendJson(
  response: ServerResponse,
  status: number,
  value: Record<string, unknown>,
): void {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(body.length),
  });
  response.end(body);
}

export { sleep };
