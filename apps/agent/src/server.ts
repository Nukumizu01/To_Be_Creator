/**
 * M1 API server：node:http + SSE，不引入新框架。
 *
 * 端点与 apps/web/src/lib/api/http.ts 对齐：
 *   GET /me /usage /projects /assets /voices /settings
 *   GET /threads/:id （Accept: text/event-stream 时升级为 SSE）
 *   POST /threads /threads/:id/resume /render/confirm /fix
 *   POST /threads/:id/render/callback（worker 专用，共享 token）
 *
 * 三个确认点由 Agent 图产生；API 只做视图映射、幂等缓存与错误边界。
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import path from "node:path";
import { createAgent, type AgentRuntime, type AgentRunResult } from "./runtime.js";
import { ResumeSchema, type AgentInterrupt, type Resume } from "./contracts.js";
import type { VideoSpec } from "@video/spec";
import { MockLedger, InsufficientCreditsError, type Ledger } from "./ledger/ledger.js";
import {
  HttpAlignTool,
  QueueRenderTool,
  RuntimeTtsTool,
  RuntimeVerifyTool,
  FakeCreativeBriefTool,
} from "./tools/index.js";
import { ThreadStore, newThread, resumeCacheKey, type ThreadRecord } from "./server/store.js";
import { meView, messageUsage, toProject, toSnapshot, toUsageView } from "./server/view.js";
import { openJobStore, type JobStore } from "@video/worker/jobs";
import type {
  ChatMessageView,
  PipelineSettingsView,
  RunResultView,
  ThreadSnapshotView,
  VoiceProfileView,
} from "./server/types.js";

const PORT = Number(process.env["AGENT_PORT"] ?? process.env["PORT"] ?? 8788);
const HOST = process.env["AGENT_HOST"] ?? "127.0.0.1";
const CALLBACK_TOKEN = process.env["WORKER_CALLBACK_TOKEN"] ?? "m1-local-worker";
const M1_DEMO = process.env["AGENT_M1_DEMO"] !== "0";
const LOW_WATER_MARK = 200;

interface Ctx {
  runtime: AgentRuntime;
  ledger: MockLedger;
  store: ThreadStore;
  jobs: JobStore;
  settings: PipelineSettingsView;
  subscribers: Map<string, Set<ServerResponse>>;
}

function newThreadId(): string {
  return `th_${createHash("sha256").update(`${Date.now()}:${Math.random()}`).digest("hex").slice(0, 12)}`;
}

function messageId(): string {
  return `m_${createHash("sha256").update(`${Date.now()}:${Math.random()}`).digest("hex").slice(0, 12)}`;
}

function aiTextFor(result: AgentRunResult): string {
  if (result.status === "aborted") {
    return `这一步没有完成：${result.state.abortDetail ?? result.state.abortReason ?? "未知错误"}`;
  }
  const kind = result.interrupt?.kind;
  if (kind === "confirm_brief") return "我先复述需求。确认后再写大纲。";
  if (kind === "confirm_outline") return "大纲写好了，可以逐节改，也可以直接确认。";
  if (kind === "await_render") return "旁白、对齐和分镜都完成了，正在出片。渲染完我会带回评审结论。";
  return "成片已经完成。";
}

function applyRunResult(ctx: Ctx, thread: ThreadRecord, result: AgentRunResult, events: UsageLike[]): void {
  const state = result.state;
  thread.status = result.interrupt?.kind === "await_render" ? "rendering" : thread.status;
  if (state.renderStatus === "done") {
    thread.status = "rendering";
    thread.renderProgress = 1;
  }
  if (state.renderMp4) {
    const spec = result.spec ?? thread.spec;
    thread.render = {
      threadId: thread.id,
      jobId: state.renderJobId ?? "unknown",
      mp4: state.renderMp4,
      manifest: path.join(path.dirname(state.renderMp4), "manifest.json"),
      timeline: state.renderTimeline,
      width: spec?.size.width ?? 1080,
      height: spec?.size.height ?? 1920,
      fps: spec?.size.fps ?? 30,
    };
  }
  if (result.spec) thread.spec = result.spec;
  thread.brief = (state.brief as ThreadRecord["brief"]) ?? thread.brief;
  thread.outline = (state.outline as ThreadRecord["outline"]) ?? thread.outline;
  thread.issues = state.verifyIssues;
  if (state.verifyScore !== null) {
    thread.critique = { score: state.verifyScore, dimensions: [] };
  }
  thread.lastStage = result.interrupt?.kind === "await_render" ? "review" : "understand";
  if (result.status === "aborted") {
    thread.lastError = result.state.abortDetail ?? result.state.abortReason ?? "运行失败";
  } else {
    delete thread.lastError;
  }

  const message: ChatMessageView = {
    id: messageId(),
    role: "ai",
    text: aiTextFor(result),
    at: Date.now(),
    ...(events.length > 0 ? { usage: messageUsage(events) } : {}),
    ...(result.interrupt
      ? { interrupt: result.interrupt, interruptState: "pending" as const }
      : {}),
  };
  thread.messages.push(message);
  ctx.store.put(thread);
  broadcast(ctx, thread.id);
}

interface UsageLike {
  tokensIn: number;
  tokensOut: number;
  credits: number;
}

function takeUsage(ledger: MockLedger, before: number): UsageLike[] {
  return ledger.listEvents().slice(before).map((event) => ({
    tokensIn: event.tokensIn,
    tokensOut: event.tokensOut,
    credits: event.credits,
  }));
}

function broadcast(ctx: Ctx, threadId: string): void {
  const thread = ctx.store.get(threadId);
  if (!thread) return;
  const payload = `event: snapshot\ndata: ${JSON.stringify(toSnapshot(thread))}\n\n`;
  for (const res of ctx.subscribers.get(threadId) ?? []) {
    res.write(payload);
  }
}

function resultView(thread: ThreadRecord, result: AgentRunResult): RunResultView {
  const insufficient =
    result.status === "aborted" &&
    /积分不足|InsufficientCredits/iu.test(`${result.state.abortReason ?? ""} ${result.state.abortDetail ?? ""}`);
  return {
    status: insufficient ? "insufficient" : result.status,
    ...(result.interrupt ? { interrupt: result.interrupt } : {}),
    ...(result.state.abortReason ? { message: result.state.abortDetail ?? result.state.abortReason } : {}),
    thread: toSnapshot(thread),
  };
}

function parseBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error("请求体超过 2MB"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = `${JSON.stringify(body)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}

/**
 * CORS：前端 fetch 用 `credentials: "include"`，规范禁止同时出现
 * `Access-Control-Allow-Origin: *`，否则浏览器直接抛 `TypeError: Failed to fetch`。
 * 有 Origin 时回显该 Origin 并允许 credentials；无 Origin（curl / worker 回调）保持 `*`。
 */
function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("vary", "Origin");
    return;
  }
  res.setHeader("access-control-allow-origin", "*");
}

function fail(res: ServerResponse, status: number, code: string, message: string): void {
  json(res, status, { error: { code, message } });
}

function threadOr404(ctx: Ctx, res: ServerResponse, id: string): ThreadRecord | null {
  const thread = ctx.store.get(id);
  if (!thread) {
    fail(res, 404, "THREAD_NOT_FOUND", `会话不存在：${id}`);
    return null;
  }
  return thread;
}

function titleFromInput(input: string): string {
  const trimmed = input.replace(/\s+/gu, " ").trim();
  return trimmed.length > 24 ? `${trimmed.slice(0, 24)}…` : trimmed || "未命名项目";
}

async function runIntake(ctx: Ctx, thread: ThreadRecord, input: string): Promise<RunResultView> {
  thread.messages.push({ id: messageId(), role: "me", text: input, at: Date.now() });
  const before = ctx.ledger.listEvents().length;
  let result: AgentRunResult;
  try {
    result = await ctx.runtime.run({ threadId: thread.id, input });
  } catch (error) {
    return insufficientOrThrow(ctx, thread, error);
  }
  applyRunResult(ctx, thread, result, takeUsage(ctx.ledger, before));
  return resultView(thread, result);
}

function insufficientOrThrow(ctx: Ctx, thread: ThreadRecord, error: unknown): RunResultView {
  if (!(error instanceof InsufficientCreditsError)) throw error;
  thread.lastError = `积分不足：需要 ${error.required}，余额 ${error.balance}`;
  ctx.store.put(thread);
  return {
    status: "insufficient",
    message: thread.lastError,
    required: error.required,
    balance: error.balance,
    thread: toSnapshot(thread),
  };
}

async function resumeThread(ctx: Ctx, thread: ThreadRecord, resume: Resume): Promise<RunResultView> {
  if (resume.kind === "render") {
    throw new Error("render resume 只能由 worker callback 触发");
  }
  const key = resumeCacheKey(thread.id, resume.kind, resume.idempotencyKey);
  const cached = thread.resumeCache[key];
  if (cached) {
    return {
      ...cached,
      thread: toSnapshot(thread),
    };
  }

  ctx.store.markPendingApproved(thread);
  const before = ctx.ledger.listEvents().length;
  const recovering = thread.lastError?.startsWith("积分不足") === true;
  let result: AgentRunResult;
  try {
    result = recovering
      ? await ctx.runtime.continue(thread.id)
      : await ctx.runtime.resume({ threadId: thread.id, resume });
  } catch (error) {
    return insufficientOrThrow(ctx, thread, error);
  }
  applyRunResult(ctx, thread, result, takeUsage(ctx.ledger, before));
  thread.resumeCache[key] = {
    status: result.status,
    ...(result.interrupt ? { interrupt: result.interrupt } : {}),
    ...(result.state.abortReason
      ? { message: result.state.abortDetail ?? result.state.abortReason }
      : {}),
  };
  ctx.store.put(thread);
  return resultView(thread, result);
}

function notFound(res: ServerResponse): void {
  fail(res, 404, "NOT_FOUND", "接口不存在");
}

/**
 * M1 硬约束：同一时间只允许一个重负载 job。
 * worker 正在渲染时，不接受新的生成（TTS/LLM）请求。
 */
function rejectIfRendering(ctx: Ctx, res: ServerResponse): boolean {
  if (!ctx.jobs.hasActiveRender()) return false;
  fail(res, 409, "HEAVY_JOB_ACTIVE", "有渲染任务进行中；M1 同一时间只允许一个重负载 job，请稍后再试");
  return true;
}

function routePath(url: string): { pathname: string; search: URLSearchParams } {
  const parsed = new URL(url, "http://localhost");
  return { pathname: parsed.pathname, search: parsed.searchParams };
}

async function handle(ctx: Ctx, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  const { pathname } = routePath(req.url ?? "/");

  if (method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "content-type,x-worker-token",
    });
    res.end();
    return;
  }

  if (method === "GET" && pathname === "/me") {
    json(res, 200, meView(ctx.ledger.getBalance(), LOW_WATER_MARK));
    return;
  }
  if (method === "GET" && pathname === "/usage") {
    json(res, 200, ctx.ledger.listEvents().map(toUsageView));
    return;
  }
  if (method === "GET" && pathname === "/projects") {
    json(res, 200, ctx.store.all().map(toProject));
    return;
  }
  if (method === "GET" && pathname === "/assets") {
    json(res, 200, []);
    return;
  }
  if (method === "GET" && pathname === "/voices") {
    const voices: VoiceProfileView[] = [
      {
        id: "vp_firefly",
        name: "流萤",
        description: "Firefly v2 · 32kHz",
        version: process.env["AGENT_VOICE_VERSION"] ?? "local",
        seed: 20261129,
      },
      {
        id: "vp_silverwolf",
        name: "银狼",
        description: "SliverWolf v2Pro · 32kHz",
        version: process.env["AGENT_VOICE_VERSION"] ?? "local",
        seed: 20261129,
      },
    ];
    json(res, 200, voices);
    return;
  }
  if (method === "GET" && pathname === "/settings") {
    json(res, 200, ctx.settings);
    return;
  }
  if (method === "PATCH" && pathname === "/settings") {
    const body = (await parseBody(req)) as Partial<PipelineSettingsView>;
    ctx.settings = {
      ...ctx.settings,
      ...(body.ratio === "16:9" || body.ratio === "9:16" ? { ratio: body.ratio } : {}),
      ...(typeof body.voiceProfileId === "string" ? { voiceProfileId: body.voiceProfileId } : {}),
    };
    json(res, 200, ctx.settings);
    return;
  }

  if (method === "POST" && pathname === "/billing/topup") {
    const body = (await parseBody(req)) as { credits?: unknown };
    if (typeof body.credits !== "number" || !Number.isFinite(body.credits) || body.credits <= 0) {
      return fail(res, 400, "INVALID_CREDITS", "credits 必须是正数");
    }
    ctx.ledger.grant(body.credits);
    json(res, 200, meView(ctx.ledger.getBalance(), LOW_WATER_MARK));
    return;
  }

  if (method === "POST" && pathname === "/threads") {
    if (rejectIfRendering(ctx, res)) return;
    const body = (await parseBody(req)) as { input?: unknown };
    if (typeof body.input !== "string" || !body.input.trim()) {
      return fail(res, 400, "INPUT_REQUIRED", "input 不能为空");
    }
    const thread = newThread(newThreadId(), titleFromInput(body.input));
    ctx.store.put(thread);
    const result = await runIntake(ctx, thread, body.input);
    json(res, 200, result);
    return;
  }

  const threadMatch = /^\/threads\/([^/]+)$/u.exec(pathname);
  if (threadMatch) {
    const id = decodeURIComponent(threadMatch[1]!);
    const thread = threadOr404(ctx, res, id);
    if (!thread) return;

    if (method === "GET") {
      if (req.headers.accept?.includes("text/event-stream")) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(toSnapshot(thread))}\n\n`);
        const set = ctx.subscribers.get(id) ?? new Set<ServerResponse>();
        set.add(res);
        ctx.subscribers.set(id, set);
        req.on("close", () => {
          set.delete(res);
          if (set.size === 0) ctx.subscribers.delete(id);
        });
        return;
      }
      json(res, 200, toSnapshot(thread));
      return;
    }
  }

  const resumeMatch = /^\/threads\/([^/]+)\/resume$/u.exec(pathname);
  if (method === "POST" && resumeMatch) {
    if (rejectIfRendering(ctx, res)) return;
    const thread = threadOr404(ctx, res, decodeURIComponent(resumeMatch[1]!));
    if (!thread) return;
    const body = (await parseBody(req)) as { resume?: unknown };
    let resume: Resume;
    try {
      resume = ResumeSchema.parse(body.resume);
    } catch (error) {
      return fail(res, 400, "INVALID_RESUME", error instanceof Error ? error.message : String(error));
    }
    try {
      json(res, 200, await resumeThread(ctx, thread, resume));
    } catch (error) {
      fail(res, 409, "RESUME_FAILED", error instanceof Error ? error.message : String(error));
    }
    return;
  }

  const confirmMatch = /^\/threads\/([^/]+)\/render\/confirm$/u.exec(pathname);
  if (method === "POST" && confirmMatch) {
    const thread = threadOr404(ctx, res, decodeURIComponent(confirmMatch[1]!));
    if (!thread) return;
    ctx.store.markPendingApproved(thread);
    thread.status = "done";
    thread.renderProgress = 1;
    thread.messages.push({
      id: messageId(),
      role: "ai",
      text: "已确认成片。导出不额外收费。",
      at: Date.now(),
    });
    ctx.store.put(thread);
    broadcast(ctx, thread.id);
    json(res, 200, {
      status: "completed",
      message: "已确认成片",
      thread: toSnapshot(thread),
    } satisfies RunResultView);
    return;
  }

  const callbackMatch = /^\/threads\/([^/]+)\/render\/callback$/u.exec(pathname);
  if (method === "POST" && callbackMatch) {
    if (req.headers["x-worker-token"] !== CALLBACK_TOKEN) {
      return fail(res, 403, "WORKER_TOKEN_INVALID", "worker token 不匹配");
    }
    const thread = threadOr404(ctx, res, decodeURIComponent(callbackMatch[1]!));
    if (!thread) return;
    const body = (await parseBody(req)) as { resume?: unknown; idempotencyKey?: unknown };
    if (typeof body.idempotencyKey !== "string" || !body.idempotencyKey) {
      return fail(res, 400, "IDEMPOTENCY_KEY_REQUIRED", "render callback 必须带 idempotencyKey");
    }
    const key = resumeCacheKey(thread.id, "render", body.idempotencyKey);
    const cached = thread.resumeCache[key];
    if (cached) {
      json(res, 200, { ...cached, thread: toSnapshot(thread) });
      return;
    }
    try {
      const resume = ResumeSchema.parse(body.resume);
      const before = ctx.ledger.listEvents().length;
      const result = await ctx.runtime.resumeRender({ threadId: thread.id, resume });
      applyRunResult(ctx, thread, result, takeUsage(ctx.ledger, before));
      thread.resumeCache[key] = {
        status: result.status,
        ...(result.interrupt ? { interrupt: result.interrupt } : {}),
        ...(result.state.abortReason
          ? { message: result.state.abortDetail ?? result.state.abortReason }
          : {}),
      };
      ctx.store.put(thread);
      json(res, 200, resultView(thread, result));
    } catch (error) {
      // worker 会重试回调；保留 job done，等下一次重放。
      fail(res, 409, "RENDER_CALLBACK_FAILED", error instanceof Error ? error.message : String(error));
    }
    return;
  }

  const fixMatch = /^\/threads\/([^/]+)\/fix$/u.exec(pathname);
  if (method === "POST" && fixMatch) {
    const thread = threadOr404(ctx, res, decodeURIComponent(fixMatch[1]!));
    if (!thread) return;
    const body = (await parseBody(req)) as { prompt?: unknown; issueId?: unknown };
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      return fail(res, 400, "PROMPT_REQUIRED", "prompt 不能为空");
    }
    thread.messages.push({ id: messageId(), role: "me", text: body.prompt, at: Date.now() });
    const message = "M1 暂不支持定点自动修复；已记录你的意见，不会改写当前成片。";
    thread.messages.push({ id: messageId(), role: "ai", text: message, at: Date.now() });
    ctx.store.put(thread);
    broadcast(ctx, thread.id);
    json(res, 200, { status: "completed", message, thread: toSnapshot(thread) } satisfies RunResultView);
    return;
  }

  const mediaMatch = /^\/media\/([^/]+)\/([^/]+)$/u.exec(pathname);
  if (method === "GET" && mediaMatch) {
    const thread = ctx.store.get(decodeURIComponent(mediaMatch[1]!));
    if (!thread?.render) return fail(res, 404, "MEDIA_NOT_FOUND", "没有可下载的成片");
    const file = path.resolve(thread.render.mp4);
    const stat = await import("node:fs/promises").then((fs) => fs.stat(file).catch(() => null));
    if (!stat) return fail(res, 404, "MEDIA_NOT_FOUND", "成片文件不存在");
    const { createReadStream } = await import("node:fs");
    res.writeHead(200, {
      "content-type": "video/mp4",
      "content-length": stat.size,
    });
    createReadStream(file).pipe(res);
    return;
  }

  return notFound(res);
}

function parseResumeForLog(resume: unknown): string {
  if (!resume || typeof resume !== "object") return "unknown";
  return String((resume as { kind?: unknown }).kind ?? "unknown");
}

async function main(): Promise<void> {
  const ledger = new MockLedger({ initialBalance: Number(process.env["AGENT_CREDITS"] ?? 10_000) });
  const runtime = createAgent({
    ledger: ledger as Ledger,
    m1Demo: M1_DEMO,
    renderScale: Number(process.env["AGENT_RENDER_SCALE"] ?? 1),
    tools: {
      tts: new RuntimeTtsTool(),
      align: new HttpAlignTool(),
      render: new QueueRenderTool(),
      verify: new RuntimeVerifyTool(),
      goodVido: new FakeCreativeBriefTool(),
    },
  });

  const ctx: Ctx = {
    runtime,
    ledger,
    store: new ThreadStore(),
    jobs: openJobStore(process.env["WORKER_DB"]),
    settings: { ratio: "9:16", resolution: "1080p", fps: 30, voiceProfileId: "vp_firefly" },
    subscribers: new Map(),
  };

  const server = createServer((req, res) => {
    applyCors(req, res);
    void handle(ctx, req, res).catch((error) => {
      console.error(`[api] ${req.method} ${req.url} 失败：`, error);
      if (!res.headersSent) {
        fail(res, 500, "INTERNAL_ERROR", error instanceof Error ? error.message : String(error));
      } else {
        res.end();
      }
    });
  });

  server.listen(PORT, HOST, () => {
    console.log(`[api] http://${HOST}:${PORT} · m1Demo=${M1_DEMO} · credits=${ledger.getBalance()}`);
  });
}

await main();

export type { ThreadSnapshotView, AgentInterrupt };
export { parseResumeForLog };
