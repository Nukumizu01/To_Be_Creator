import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runBatch,
  type BatchExecuteContext,
  type BatchExecuteResult,
  type BatchItem,
  type BatchProgress,
} from "../src/lib/batch.js";

/**
 * 批任务入口（Phase 1-5）：
 *   pnpm --filter @video/agent batch -- --file tasks.jsonl
 *   pnpm --filter @video/agent batch -- --file tasks.json --base http://127.0.0.1:8788
 *
 * tasks 支持 JSON 数组或 JSONL；每项 `{ "id"?: "case-01", "input": "一句话需求" }`。
 * 顺序驱动 discuss → brief → outline → await_render；默认在 await_render 记为
 * interrupted（需要 worker 出片），传 --wait-render-ms 可等成片。
 *
 * 历史写到 apps/agent/out/batch/<batchId>/{history.json,progress.jsonl}。
 */

const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  return value !== undefined && !value.startsWith("--") ? value : fallback;
}

const file = arg("file", "");
if (!file) throw new Error("缺少 --file <tasks.jsonl|tasks.json>");
const base = arg("base", "http://127.0.0.1:8788").replace(/\/$/u, "");
const waitRenderMs = Number(arg("wait-render-ms", "0"));
const outDir = path.resolve(AGENT_DIR, arg("out", path.join("out", "batch")));

interface RunResult {
  status: "interrupt" | "completed" | "aborted" | "insufficient";
  message?: string;
  interrupt?: { kind: string; jobId?: string };
  thread: { id: string; status: string; lastError?: string };
}

interface ThreadSnapshot {
  status: "draft" | "rendering" | "done";
  lastError?: string;
}

function requestJson<T>(method: "GET" | "POST", target: string, body?: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const url = new URL(`${base}${target}`);
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: payload
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`${method} ${target} → ${res.statusCode} ${text}`));
            return;
          }
          try {
            resolve((text ? JSON.parse(text) : undefined) as T);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    // 一次 outline 确认会串 TTS + 对齐 + 多批画面，不能套 undici 的 5 分钟超时。
    req.setTimeout(0);
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitForRender(threadId: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const snapshot = await requestJson<ThreadSnapshot>("GET", `/threads/${threadId}`);
    if (snapshot.status === "done") return;
    if (snapshot.lastError) throw new Error(`渲染失败：${snapshot.lastError}`);
  }
  throw new Error(`渲染超时（${timeoutMs}ms）`);
}

async function drive(item: BatchItem, ctx: BatchExecuteContext): Promise<BatchExecuteResult> {
  ctx.reportStage("thread");
  let result = await requestJson<RunResult>("POST", "/threads", { input: item.input });
  const threadId = result.thread.id;

  for (let step = 0; step < 12; step += 1) {
    const kind = result.interrupt?.kind;
    if (!kind) {
      if (result.status === "aborted") {
        throw new Error(result.message ?? result.thread.lastError ?? "Agent 运行失败");
      }
      return { threadId, status: "completed" };
    }
    ctx.reportStage(kind);
    if (kind === "discuss") {
      result = await requestJson<RunResult>("POST", `/threads/${threadId}/resume`, {
        resume: {
          kind: "discuss",
          text: "开始生成",
          start: true,
          idempotencyKey: `batch_${threadId}_discuss`,
        },
      });
      continue;
    }
    if (kind === "confirm_brief") {
      result = await requestJson<RunResult>("POST", `/threads/${threadId}/resume`, {
        resume: { kind: "brief", approved: true, idempotencyKey: `batch_${threadId}_brief` },
      });
      continue;
    }
    if (kind === "confirm_outline") {
      result = await requestJson<RunResult>("POST", `/threads/${threadId}/resume`, {
        resume: { kind: "outline", approved: true, idempotencyKey: `batch_${threadId}_outline` },
      });
      continue;
    }
    if (kind === "await_render") {
      if (waitRenderMs <= 0) return { threadId, status: "interrupted", interrupt: result.interrupt };
      await waitForRender(threadId, waitRenderMs);
      return { threadId, status: "completed" };
    }
    return { threadId, status: "interrupted", interrupt: result.interrupt };
  }
  throw new Error("超过最大 resume 次数（12）");
}

function loadItems(filePath: string): BatchItem[] {
  const text = readFileSync(filePath, "utf8").trim();
  if (!text) return [];
  const raw: unknown = text.startsWith("[")
    ? JSON.parse(text)
    : text
        .split(/\r?\n/u)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line));
  if (!Array.isArray(raw)) throw new Error("tasks 文件必须是 JSON 数组或 JSONL");
  return raw.map((entry, index) => {
    if (typeof entry === "string" && entry.trim()) return { input: entry.trim() };
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`第 ${index + 1} 项不是对象或字符串`);
    }
    const record = entry as Record<string, unknown>;
    if (typeof record["input"] !== "string" || !record["input"].trim()) {
      throw new Error(`第 ${index + 1} 项缺少 input`);
    }
    return {
      ...(typeof record["id"] === "string" && record["id"].trim()
        ? { id: record["id"].trim() }
        : {}),
      input: record["input"].trim(),
    };
  });
}

const items = loadItems(path.resolve(file));
const progress: BatchProgress[] = [];
const batch = await runBatch(items, drive, {
  onProgress: (event) => {
    progress.push(event);
    const label = `[${event.index + 1}/${event.total}] ${event.itemId} ${event.status}`;
    console.log(`${label}${event.threadId ? ` ${event.threadId}` : ""}${event.message ? ` ${event.message}` : ""}`);
  },
});

const batchDir = path.join(outDir, batch.batchId);
mkdirSync(batchDir, { recursive: true });
writeFileSync(
  path.join(batchDir, "history.json"),
  `${JSON.stringify(batch, null, 2)}\n`,
  "utf8",
);
writeFileSync(
  path.join(batchDir, "progress.jsonl"),
  progress.map((event) => JSON.stringify(event)).join("\n") + "\n",
  "utf8",
);

console.log(
  `batch ${batch.batchId}: ${batch.completed} completed / ${batch.interrupted} interrupted / ${batch.failed} failed / ${batch.total} total (${Math.round(batch.durationMs / 1000)}s)`,
);
console.log(`history: ${path.relative(AGENT_DIR, batchDir)}`);
process.exitCode = batch.failed > 0 ? 1 : 0;
