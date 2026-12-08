/**
 * live producer（Phase 2-7）：通过已启动的 M1 API 跑真实 LLM/TTS/align。
 *
 * 不在 eval 进程里重复实现管线：
 *   POST /threads → 自动 resume discuss/brief/outline
 *   → await_render（渲染不是评测必需，Spec 已 validated）
 *   → GET /threads/:id/spec 取完整 VideoSpec
 *
 * 前置：Agent API、GPT-SoVITS、align sidecar 三个服务在线，且 API 已配置 LLM。
 */

import { request as httpRequest } from "node:http";
import { parseSpec, type VideoSpec } from "@video/spec";
import type { GoldenCase, ProducedArtifact } from "../types.js";

export const LIVE_VERSION = "live@http";

export interface LiveProducerOptions {
  apiBaseUrl?: string;
  ttsBaseUrl?: string;
  alignBaseUrl?: string;
  readyTimeoutMs?: number;
}

export class LiveProducerNotReadyError extends Error {
  readonly details: string[];
  constructor(details: string[]) {
    super(
      [
        "producer=live 未就绪，不会静默回退 stub：",
        ...details,
        "启动 Agent API + GPT-SoVITS(:9880) + align(:8787) 后重跑；",
        "live 基线不得用 stub 结果替代。",
      ].join("\n"),
    );
    this.name = "LiveProducerNotReadyError";
    this.details = details;
  }
}

function apiBase(options: LiveProducerOptions): string {
  return (options.apiBaseUrl ?? process.env["AGENT_API_BASE_URL"] ?? "http://127.0.0.1:8788").replace(
    /\/$/u,
    "",
  );
}

function ttsBase(options: LiveProducerOptions): string {
  return (options.ttsBaseUrl ?? process.env["AGENT_TTS_BASE_URL"] ?? "http://127.0.0.1:9880").replace(
    /\/$/u,
    "",
  );
}

function alignBase(options: LiveProducerOptions): string {
  return (
    options.alignBaseUrl ?? process.env["AGENT_ALIGN_BASE_URL"] ?? "http://127.0.0.1:8787"
  ).replace(/\/$/u, "");
}

async function reachable(url: string, timeoutMs: number): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

export async function assertLiveReady(options: LiveProducerOptions = {}): Promise<void> {
  const timeout = options.readyTimeoutMs ?? 3_000;
  const checks: Array<{ label: string; url: string }> = [
    { label: "Agent API", url: `${apiBase(options)}/me` },
    { label: "GPT-SoVITS", url: ttsBase(options) },
    { label: "align", url: alignBase(options) },
  ];
  const results = await Promise.all(
    checks.map(async (check) => ({ ...check, ok: await reachable(check.url, timeout) })),
  );
  const down = results.filter((item) => !item.ok);
  if (down.length > 0) {
    throw new LiveProducerNotReadyError(down.map((item) => `${item.label} 不可达：${item.url}`));
  }
}

interface RunResult {
  status: "interrupt" | "completed" | "aborted" | "insufficient";
  message?: string;
  interrupt?: { kind: string };
  thread: {
    id: string;
    status: string;
    lastError?: string;
    messages: Array<{ usage?: { tokensIn: number; tokensOut: number; credits: number } }>;
  };
}

function requestJson<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const target = new URL(url);
    const payload = body === undefined ? null : JSON.stringify(body);
    const request = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: payload
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((response.statusCode ?? 500) >= 400) {
            reject(new Error(`${method} ${url} → ${response.statusCode} ${text}`));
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
    // 一次 outline 确认会串 TTS + 对齐 + 多批画面，不能套 5 分钟超时。
    request.setTimeout(0);
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function usageOf(messages: RunResult["thread"]["messages"]): ProducedArtifact["usage"] {
  const usage = messages.reduce(
    (sum, message) => {
      if (!message.usage) return sum;
      sum.tokensIn += message.usage.tokensIn;
      sum.tokensOut += message.usage.tokensOut;
      sum.credits += message.usage.credits;
      return sum;
    },
    { tokensIn: 0, tokensOut: 0, credits: 0 },
  );
  return usage.tokensIn + usage.tokensOut > 0 ? usage : null;
}

export async function produceLive(
  caseItem: GoldenCase,
  options: LiveProducerOptions = {},
): Promise<ProducedArtifact> {
  const started = Date.now();
  const base = apiBase(options);
  let result = await requestJson<RunResult>("POST", `${base}/threads`, {
    input: caseItem.input,
  });
  const threadId = result.thread.id;
  const notes = [`thread=${threadId}`, `producer=${LIVE_VERSION}`];

  for (let step = 0; step < 10; step += 1) {
    const kind = result.interrupt?.kind;
    if (!kind) {
      if (result.status === "aborted") {
        throw new Error(result.message ?? result.thread.lastError ?? "Agent 运行失败");
      }
      break;
    }
    if (kind === "discuss") {
      result = await requestJson<RunResult>("POST", `${base}/threads/${threadId}/resume`, {
        resume: {
          kind: "discuss",
          text: "开始生成",
          start: true,
          idempotencyKey: `eval_${caseItem.id}_${threadId}_discuss`,
        },
      });
      continue;
    }
    if (kind === "confirm_brief") {
      result = await requestJson<RunResult>("POST", `${base}/threads/${threadId}/resume`, {
        resume: {
          kind: "brief",
          approved: true,
          edits: {
            topic: caseItem.title,
            durationSec: caseItem.brief.targetSeconds,
            tone: caseItem.brief.tone,
            audience: caseItem.brief.audience,
          },
          idempotencyKey: `eval_${caseItem.id}_${threadId}_brief`,
        },
      });
      continue;
    }
    if (kind === "confirm_outline") {
      result = await requestJson<RunResult>("POST", `${base}/threads/${threadId}/resume`, {
        resume: {
          kind: "outline",
          approved: true,
          idempotencyKey: `eval_${caseItem.id}_${threadId}_outline`,
        },
      });
      continue;
    }
    if (kind === "await_render") {
      break;
    }
    throw new Error(`未知 interrupt：${kind}`);
  }

  const raw = await requestJson<VideoSpec>("GET", `${base}/threads/${threadId}/spec`);
  const spec = parseSpec(raw);
  notes.push(`shots=${spec.chapters[0]?.shots.length ?? 0}`);

  return {
    caseId: caseItem.id,
    producer: LIVE_VERSION,
    spec,
    usage: usageOf(result.thread.messages),
    producerMs: Date.now() - started,
    notes,
  };
}
