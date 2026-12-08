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
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createAgent, type AgentRuntime, type AgentRunResult, type RuntimeTraceEvent } from "./runtime.js";
import { ResumeSchema, type AgentInterrupt, type BriefResume, type OutlineResume, type Resume } from "./contracts.js";
import { wantsStart } from "./lib/intent.js";
import {
  BRIEF_PATCH_SYSTEM,
  BriefPatchReplySchema,
  OUTLINE_PATCH_SYSTEM,
  OutlinePatchReplySchema,
  buildBriefPatchMessages,
  buildOutlinePatchMessages,
} from "./lib/chatPatch.js";
import { callStructured } from "./llm/structured.js";
import { makeLlmCallBudget } from "./budgets.js";
import { sizeForRatio } from "./spec/draft.js";
import type { VideoSpec } from "@video/spec";
import { extractCoverFrame, toSrt } from "@video/render";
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
import { applySpecPatch, SpecPatchHttpError } from "./server/specPatch.js";
import { applyTimelineCommands, TimelineError } from "./lib/timeline.js";
import { buildPublishManifest } from "./publish.js";
import { runDirectorServer, type DirectorServerConfig } from "./director/index.js";
import { resolveRuntimeMode, type RuntimeMode } from "./director/fallback.js";
import {
  AssetError,
  AssetStore,
  type Asset,
  type AssetKind,
  type AssetLicense,
} from "./assets/index.js";
import { openJobStore, type JobStore } from "@video/worker/jobs";
import type {
  AssetView,
  ChatMessageView,
  PipelineSettingsView,
  RunResultView,
  ThreadSnapshotView,
  TraceEventView,
  VoiceProfileView,
} from "./server/types.js";

const PORT = Number(process.env["AGENT_PORT"] ?? process.env["PORT"] ?? 8788);
const HOST = process.env["AGENT_HOST"] ?? "127.0.0.1";
const CALLBACK_TOKEN = process.env["WORKER_CALLBACK_TOKEN"] ?? "m1-local-worker";
const M1_DEMO = process.env["AGENT_M1_DEMO"] !== "0";
const LOW_WATER_MARK = 200;

const TRACE_LABEL: Record<string, string> = {
  intake: "抽取需求字段",
  discuss: "需求讨论",
  previewScript: "生成完整文稿",
  scriptPreview: "生成完整文稿",
  confirmBrief: "需求确认点",
  writeOutline: "生成大纲",
  confirmOutline: "大纲确认点",
  writeScript: "生成旁白",
  split: "切句",
  synth: "语音合成（TTS）",
  concat: "拼接音频",
  align: "强制对齐（WhisperX）",
  shots: "生成分镜",
  scenes: "Agent 生成自由画面",
  resolve: "计算帧号",
  validate: "Spec 校验",
  render: "加入渲染队列",
  chat_patch: "对话修改需求",
};

const TRACE_DETAIL: Record<string, string> = {
  synth: "TTS 工具",
  concat: "PCM 拼接",
  align: "align 工具",
  scenes: "LLM 自由 Scene",
  validate: "parseSpec",
  render: "worker 队列",
};

export interface Ctx {
  runtime: AgentRuntime;
  ledger: MockLedger;
  store: ThreadStore;
  jobs: JobStore;
  assets: AssetStore;
  runtimeMode: RuntimeMode;
  director?: DirectorServerConfig;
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
  const interrupt = result.interrupt;
  if (interrupt?.kind === "discuss") return interrupt.message;
  if (interrupt?.kind === "confirm_brief") {
    if (interrupt.scriptPreview) {
      return `先给你看一版完整文稿。确认需求后，我再按这个方向排大纲：\n\n${interrupt.scriptPreview}`;
    }
    return "需求我理解清楚了，确认一下就可以继续。";
  }
  if (interrupt?.kind === "confirm_outline") return "大纲写好了，可以逐节改，也可以直接确认。";
  if (interrupt?.kind === "await_render") return "旁白、对齐和分镜都完成了，正在出片。渲染完我会带回评审结论。";
  return "成片已经完成。";
}

function applyRunResult(
  ctx: Ctx,
  thread: ThreadRecord,
  result: AgentRunResult,
  events: UsageLike[],
  textOverride?: string,
): void {
  const state = result.state;
  for (const event of events) {
    appendTrace(ctx, thread, {
      kind: "llm",
      title: `LLM · ${stageTitle(event.node)}`,
      detail: `${event.model} · ${event.tokensIn}/${event.tokensOut} tokens`,
      status: "ok",
      credits: event.credits,
    });
  }
  thread.status = result.interrupt?.kind === "await_render" ? "rendering" : thread.status;
  if (result.interrupt?.kind === "await_render") {
    thread.renderJobId = result.interrupt.jobId;
  } else if (state.renderJobId) {
    thread.renderJobId = state.renderJobId;
  }
  if (state.renderStatus === "done") {
    thread.status = "rendering";
    thread.renderProgress = 1;
  }
  if (state.renderStatus === "failed") {
    // 失败后不要一直挂在 “rendering” 让前端无限轮询；错误在 lastError 里。
    thread.status = "draft";
    delete thread.renderJobId;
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
    // 本轮已中断：旧确认卡不能继续显示成「待确认」。
    // 图已经结束（没有 checkpoint 可 resume），再点确认只会得到 409 NO_PENDING。
    for (const message of thread.messages) {
      if (message.interruptState === "pending") message.interruptState = "expired";
    }
  } else {
    delete thread.lastError;
  }

  if (result.interrupt?.kind === "await_render") {
    appendTrace(ctx, thread, {
      kind: "render",
      title: "渲染任务已入队",
      detail: `job ${result.interrupt.jobId}`,
      status: "start",
    });
  }
  appendTrace(ctx, thread, {
    kind: "run",
    title: result.status === "aborted" ? "本轮失败" : result.interrupt ? "等待你的确认" : "本轮完成",
    status: result.status === "aborted" ? "error" : "ok",
  });

  const message: ChatMessageView = {
    id: messageId(),
    role: "ai",
    text: textOverride ?? aiTextFor(result),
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
  node: string;
  model: string;
}

function takeUsage(ledger: MockLedger, before: number): UsageLike[] {
  return ledger.listEvents().slice(before).map((event) => ({
    tokensIn: event.tokensIn,
    tokensOut: event.tokensOut,
    credits: event.credits,
    node: event.node,
    model: event.model,
  }));
}

function appendTrace(
  ctx: Ctx,
  thread: ThreadRecord,
  event: Omit<TraceEventView, "id" | "at">,
): void {
  const item: TraceEventView = {
    id: `tr_${createHash("sha256").update(`${Date.now()}:${Math.random()}`).digest("hex").slice(0, 10)}`,
    at: Date.now(),
    ...event,
  };
  thread.trace = [...(thread.trace ?? []), item].slice(-120);
  ctx.store.put(thread);
  broadcast(ctx, thread.id);
}

function traceCallback(ctx: Ctx, thread: ThreadRecord) {
  return (event: RuntimeTraceEvent): void => {
    appendTrace(ctx, thread, {
      kind: "node",
      title: TRACE_LABEL[event.node] ?? event.node,
      status: "ok",
      ...(TRACE_DETAIL[event.node] ? { detail: TRACE_DETAIL[event.node] } : {}),
    });
  };
}

function stageTitle(node: string): string {
  return TRACE_LABEL[node] ?? node;
}

function syncRenderProgress(ctx: Ctx, thread: ThreadRecord): void {
  if (!thread.renderJobId) return;
  const job = ctx.jobs.get(thread.renderJobId);
  if (!job) return;
  thread.renderProgress = Math.max(0, Math.min(1, job.progress));
}

function broadcast(ctx: Ctx, threadId: string): void {
  const thread = ctx.store.get(threadId);
  if (!thread) return;
  syncRenderProgress(ctx, thread);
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

function toAssetView(asset: Asset): AssetView {
  return {
    id: asset.id,
    kind: asset.kind,
    name: asset.name,
    bytes: asset.bytes,
    mimeType: asset.mimeType,
    authorized: asset.authorized,
    license: { ...asset.license },
    ...(asset.provenance ? { provenance: { ...asset.provenance } } : {}),
    ...(asset.kind !== "bgm"
      ? { previewUrl: `/assets/${encodeURIComponent(asset.id)}/file` }
      : {}),
    createdAt: asset.createdAt,
  };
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

function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").replace(/\s+/gu, " ").trim().slice(0, 60);
}

async function runIntake(ctx: Ctx, thread: ThreadRecord, input: string): Promise<RunResultView> {
  thread.messages.push({ id: messageId(), role: "me", text: input, at: Date.now() });
  const before = ctx.ledger.listEvents().length;
  let result: AgentRunResult;
  try {
    appendTrace(ctx, thread, { kind: "run", title: "开始理解需求", status: "start" });
    result = await ctx.runtime.run({
      threadId: thread.id,
      input,
      onTrace: traceCallback(ctx, thread),
    });
  } catch (error) {
    return insufficientOrThrow(ctx, thread, error);
  }
  applyRunResult(ctx, thread, result, takeUsage(ctx.ledger, before));
  return resultView(thread, result);
}

/**
 * Director 模式的一次 run（Phase 1-1）：
 * 不支持中途确认；跑完把 trace / summary 写回 thread，旧图仍在 legacy 模式。
 */
async function runDirectorThread(
  ctx: Ctx,
  thread: ThreadRecord,
  input: string,
): Promise<RunResultView> {
  thread.messages.push({ id: messageId(), role: "me", text: input, at: Date.now() });
  appendTrace(ctx, thread, { kind: "run", title: "Director 启动", status: "start" });
  let result;
  try {
    result = await runDirectorServer({
      deps: ctx.runtime.deps,
      ledger: ctx.ledger,
      threadId: thread.id,
      input: { userInput: input },
      ...(ctx.director ?? {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    thread.lastError = message;
    appendTrace(ctx, thread, { kind: "run", title: "Director 异常", detail: message, status: "error" });
    ctx.store.put(thread);
    broadcast(ctx, thread.id);
    return { status: "aborted", message, thread: toSnapshot(thread) };
  }

  for (const event of result.trace) {
    appendTrace(ctx, thread, {
      kind: "node",
      title: event.tool ?? event.decision?.tool ?? "director",
      ...(event.errorCode ? { detail: event.errorCode } : {}),
      status: event.result === "ok" ? "ok" : event.result === "error" ? "error" : "start",
    });
  }

  const completed = result.status === "completed" || result.status === "completed_with_warnings";
  thread.status = completed ? "done" : "draft";
  thread.lastStage = "review";
  if (completed) delete thread.lastError;
  else thread.lastError = result.error?.message ?? result.status;
  thread.messages.push({
    id: messageId(),
    role: "ai",
    text: result.finalSummary ?? `Director 停止：${result.status}`,
    at: Date.now(),
  });
  ctx.store.put(thread);
  broadcast(ctx, thread.id);
  return {
    status: completed ? "completed" : "aborted",
    ...(result.finalSummary ? { message: result.finalSummary } : {}),
    thread: toSnapshot(thread),
  };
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

/**
 * 聊天框自由文本 → patch → 现有 resume 通道。
 *
 * 只在 confirm_brief / confirm_outline 挂起时调用；返回 null 表示这句话
 * 没有可应用的结构化修改，调用方回退到普通聊天记录。
 */
/** 同一轮里两次不同修改也必须拿到不同幂等键，不能用 text.length 近似。 */
function chatResumeKey(prefix: "brief" | "outline", turns: number, text: string): string {
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
  return `chat_${prefix}_${turns}_${digest}`;
}

async function chatPatchResume(
  ctx: Ctx,
  thread: ThreadRecord,
  text: string,
  pending: ChatMessageView,
): Promise<{ resume: BriefResume | OutlineResume; reply: string } | null> {
  const interrupt = pending.interrupt;
  if (!interrupt) return null;
  const state = await ctx.runtime.getState(thread.id);
  const deps = ctx.runtime.deps;
  // chat patch 在图外调用，不经过节点回写 state.budget；用账本里已发生的 patch 次数补齐预算。
  const patchCalls = ctx.ledger
    .listEvents()
    .filter((event) => event.threadId === thread.id && event.node === "chat_patch").length;
  const common = {
    model: deps.model,
    ledger: ctx.ledger,
    threadId: thread.id,
    node: "chat_patch",
    round: state.budget.turns,
    budget: makeLlmCallBudget({ ...state.budget, llmCalls: state.budget.llmCalls + patchCalls }),
    temperature: 0.2,
    ...(deps.creditPricing ? { creditPricing: deps.creditPricing } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  };

  if (interrupt.kind === "confirm_brief" && state.briefDraft) {
    const out = await callStructured({
      ...common,
      system: BRIEF_PATCH_SYSTEM,
      messages: buildBriefPatchMessages(state.briefDraft, text),
      schema: BriefPatchReplySchema,
      schemaName: "BriefPatchReply",
    });
    const patch = out.data.patch;
    if (
      patch.topic === undefined &&
      patch.durationSec === undefined &&
      patch.tone === undefined &&
      patch.audience === undefined
    ) {
      // 字段层面改不了的意见（例如“第二镜慢一点”）记成 directive，带到后续分镜。
      return {
        resume: {
          kind: "brief",
          approved: false,
          edits: patch,
          notes: [text],
          idempotencyKey: chatResumeKey("brief", state.budget.turns, text),
        },
        reply: out.data.reply,
      };
    }
    return {
      resume: {
        kind: "brief",
        approved: false,
        edits: patch,
        idempotencyKey: chatResumeKey("brief", state.budget.turns, text),
      },
      reply: out.data.reply,
    };
  }

  if (interrupt.kind === "confirm_outline" && state.outline) {
    const out = await callStructured({
      ...common,
      system: OUTLINE_PATCH_SYSTEM,
      messages: buildOutlinePatchMessages(state.outline, text),
      schema: OutlinePatchReplySchema,
      schemaName: "OutlinePatchReply",
    });
    const patch = out.data.patch;
    const hasPatch =
      patch.instruction !== undefined || patch.title !== undefined || (patch.sections?.length ?? 0) > 0;
    if (!hasPatch) {
      return {
        resume: {
          kind: "outline",
          approved: false,
          edits: { instruction: "结合用户补充重新审视大纲" },
          notes: [text],
          idempotencyKey: chatResumeKey("outline", state.budget.turns, text),
        },
        reply: out.data.reply,
      };
    }
    return {
      resume: {
        kind: "outline",
        approved: false,
        edits: patch,
        notes: [text],
        idempotencyKey: chatResumeKey("outline", state.budget.turns, text),
      },
      reply: out.data.reply,
    };
  }

  return null;
}

/* ------------------------------------------------------------------ *
 * resume 防呆：只接受「图当前停住的那一步」
 * ------------------------------------------------------------------ */

/** interrupt.kind → 唯一合法的 resume.kind；await_render 只接受 worker 回调。 */
const RESUME_KIND_BY_INTERRUPT: Record<AgentInterrupt["kind"], Resume["kind"] | null> = {
  discuss: "discuss",
  confirm_brief: "brief",
  confirm_outline: "outline",
  await_render: null,
};

const INTERRUPT_LABEL: Record<AgentInterrupt["kind"], string> = {
  discuss: "讨论",
  confirm_brief: "需求确认",
  confirm_outline: "大纲确认",
  await_render: "成片确认",
};

const RESUME_LABEL: Record<Resume["kind"], string> = {
  discuss: "讨论",
  brief: "需求确认",
  outline: "大纲确认",
  render: "渲染回调",
};

class ResumeGuardError extends Error {
  readonly code: "STALE_RESUME" | "NO_PENDING";

  constructor(code: "STALE_RESUME" | "NO_PENDING", message: string) {
    super(message);
    this.name = "ResumeGuardError";
    this.code = code;
  }
}

/**
 * 迟到的 / 重复的 / 别的步骤的 resume 一律挡在图外。
 * 直接塞进图会被节点当成“本步的回复”而 abort（INVALID_RESUME），整条会话报废。
 */
async function assertResumeStep(ctx: Ctx, thread: ThreadRecord, resume: Resume): Promise<void> {
  const pending = await ctx.runtime.pendingInterrupt(thread.id).catch(() => null);
  if (!pending) {
    throw new ResumeGuardError(
      "NO_PENDING",
      "这条会话没有在等确认的步骤（可能已结束或已中断）；请新建项目重做。",
    );
  }
  if (RESUME_KIND_BY_INTERRUPT[pending.kind] !== resume.kind) {
    throw new ResumeGuardError(
      "STALE_RESUME",
      `当前在等「${INTERRUPT_LABEL[pending.kind]}」，收到的是「${RESUME_LABEL[resume.kind]}」。页面可能不是最新的，刷新后再试一次。`,
    );
  }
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
  // 余额不足重试走 `continue`：checkpoint 停在失败节点之前，此时没有 interrupt 可校验。
  const recovering = thread.lastError?.startsWith("积分不足") === true;
  // 幂等缓存命中在前：重复提交仍返回同一结果；只有真正的新 resume 才校验步骤。
  if (!recovering) await assertResumeStep(ctx, thread, resume);

  // 讨论回复是用户原话，必须进消息流，否则界面上只剩 Agent 在说话。
  if (resume.kind === "discuss") {
    thread.messages.push({ id: messageId(), role: "me", text: resume.text, at: Date.now() });
  }
  // 只有真正拿到结果后才把旧确认点折叠；失败/余额不足时保留，用户还能重试。
  const pendingBefore = thread.messages.filter((message) => message.interruptState === "pending");
  const before = ctx.ledger.listEvents().length;
  let result: AgentRunResult;
  try {
    appendTrace(ctx, thread, { kind: "run", title: "继续处理", status: "start" });
    result = recovering
      ? await ctx.runtime.continue(thread.id, traceCallback(ctx, thread))
      : await ctx.runtime.resume({
          threadId: thread.id,
          resume,
          onTrace: traceCallback(ctx, thread),
        });
  } catch (error) {
    return insufficientOrThrow(ctx, thread, error);
  }
  // 只有真正推进了图才折叠旧确认点；abort 不算确认，否则 UI 会显示“已确认”假象。
  if (result.status !== "aborted") {
    for (const message of pendingBefore) message.interruptState = "approved";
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
    json(res, 200, ctx.assets.list().map(toAssetView));
    return;
  }
  if (method === "POST" && pathname === "/assets") {
    const body = (await parseBody(req)) as {
      file?: unknown;
      kind?: unknown;
      license?: unknown;
      name?: unknown;
    };
    if (typeof body.file !== "string" || !body.file.trim()) {
      return fail(res, 400, "ASSET_FILE_REQUIRED", "file 不能为空");
    }
    try {
      const result = ctx.assets.register({
        file: body.file,
        kind: body.kind as AssetKind,
        license: body.license as AssetLicense,
        ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
      });
      json(res, 201, { asset: toAssetView(result.asset), deduped: result.deduped });
    } catch (error) {
      if (error instanceof AssetError) return fail(res, 400, error.code, error.message);
      throw error;
    }
    return;
  }
  const assetFileMatch = /^\/assets\/([^/]+)\/file$/u.exec(pathname);
  if (method === "GET" && assetFileMatch) {
    const id = decodeURIComponent(assetFileMatch[1]!);
    const asset = ctx.assets.get(id);
    if (!asset) return fail(res, 404, "ASSET_NOT_FOUND", `没有登记 assetId ${id}`);
    let bytes: Buffer;
    try {
      bytes = readFileSync(asset.file);
    } catch {
      return fail(res, 404, "ASSET_FILE_MISSING", `资产文件不存在：${asset.file}`);
    }
    res.writeHead(200, {
      "content-type": asset.mimeType,
      "content-length": bytes.byteLength,
      "cache-control": "public, max-age=31536000, immutable",
    });
    res.end(bytes);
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
      ...(body.ratio === "16:9" || body.ratio === "9:16" || body.ratio === "1:1"
        ? { ratio: body.ratio }
        : {}),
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
    const result =
      ctx.runtimeMode === "director"
        ? await runDirectorThread(ctx, thread, body.input)
        : await runIntake(ctx, thread, body.input);
    json(res, 200, result);
    return;
  }

  const threadMatch = /^\/threads\/([^/]+)$/u.exec(pathname);
  if (threadMatch) {
    const id = decodeURIComponent(threadMatch[1]!);
    const thread = threadOr404(ctx, res, id);
    if (!thread) return;

    if (method === "GET") {
      syncRenderProgress(ctx, thread);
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

    if (method === "DELETE") {
      if (rejectIfRendering(ctx, res)) return;
      ctx.store.remove(id);
      ctx.subscribers.delete(id);
      json(res, 200, { ok: true, id });
      return;
    }
  }

  const specPatchMatch = /^\/threads\/([^/]+)\/spec$/u.exec(pathname);
  if (method === "GET" && specPatchMatch) {
    const thread = threadOr404(ctx, res, decodeURIComponent(specPatchMatch[1]!));
    if (!thread) return;
    if (!thread.spec) return fail(res, 404, "SPEC_NOT_FOUND", "当前会话还没有 timed Spec");
    json(res, 200, thread.spec);
    return;
  }
  if (method === "PATCH" && specPatchMatch) {
    if (rejectIfRendering(ctx, res)) return;
    const thread = threadOr404(ctx, res, decodeURIComponent(specPatchMatch[1]!));
    if (!thread) return;
    const body = (await parseBody(req)) as { patch?: unknown; expectRevision?: unknown };
    try {
      const patched = applySpecPatch(thread.spec, body);
      thread.spec = patched.spec;
      thread.updatedAt = Date.now();
      ctx.store.put(thread);
      broadcast(ctx, thread.id);
      json(res, 200, {
        revision: patched.revision,
        spec: toSnapshot(thread).spec,
        needsRender: true,
      });
    } catch (error) {
      if (error instanceof SpecPatchHttpError) {
        return fail(res, error.status, error.code, error.message);
      }
      fail(res, 500, "SPEC_PATCH_FAILED", error instanceof Error ? error.message : String(error));
    }
    return;
  }

  const timelineMatch = /^\/threads\/([^/]+)\/timeline$/u.exec(pathname);
  if (method === "PATCH" && timelineMatch) {
    if (rejectIfRendering(ctx, res)) return;
    const thread = threadOr404(ctx, res, decodeURIComponent(timelineMatch[1]!));
    if (!thread) return;
    if (!thread.spec) return fail(res, 409, "SPEC_NOT_READY", "当前会话还没有 timed Spec");
    const body = (await parseBody(req)) as { commands?: unknown; expectRevision?: unknown };
    if (!Array.isArray(body.commands)) {
      return fail(res, 400, "TIMELINE_COMMANDS_REQUIRED", "commands 必须是数组");
    }
    try {
      const edited = applyTimelineCommands(
        thread.spec,
        body.commands as Parameters<typeof applyTimelineCommands>[1],
        {
          ...(typeof body.expectRevision === "number"
            ? { expectRevision: body.expectRevision }
            : {}),
        },
      );
      thread.spec = edited.spec;
      thread.updatedAt = Date.now();
      ctx.store.put(thread);
      broadcast(ctx, thread.id);
      json(res, 200, {
        revision: edited.revision,
        changedShots: edited.changedShots,
        spec: toSnapshot(thread).spec,
        needsRender: true,
      });
    } catch (error) {
      if (error instanceof TimelineError) {
        return fail(res, error.status, error.code, error.message);
      }
      fail(res, 500, "TIMELINE_EDIT_FAILED", error instanceof Error ? error.message : String(error));
    }
    return;
  }

  const resumeMatch = /^\/threads\/([^/]+)\/resume$/u.exec(pathname);
  if (method === "POST" && resumeMatch) {
    if (ctx.runtimeMode === "director") {
      return fail(res, 409, "DIRECTOR_NO_RESUME", "Director 模式没有中途确认；请新建 run");
    }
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
      if (error instanceof ResumeGuardError) {
        return fail(res, 409, error.code, error.message);
      }
      fail(res, 409, "RESUME_FAILED", error instanceof Error ? error.message : String(error));
    }
    return;
  }

  const chatMatch = /^\/threads\/([^/]+)\/chat$/u.exec(pathname);
  if (method === "POST" && chatMatch) {
    if (ctx.runtimeMode === "director") {
      return fail(res, 409, "DIRECTOR_NO_CHAT", "Director 模式不支持中途聊天；请新建 run");
    }
    const thread = threadOr404(ctx, res, decodeURIComponent(chatMatch[1]!));
    if (!thread) return;
    const body = (await parseBody(req)) as { text?: unknown };
    if (typeof body.text !== "string" || !body.text.trim()) {
      return fail(res, 400, "TEXT_REQUIRED", "text 不能为空");
    }
    const text = body.text.trim();
    const pending = [...thread.messages].reverse().find((message) => message.interruptState === "pending");

    // 讨论阶段：聊天框就是主入口，直接续跑图。
    if (pending?.interrupt?.kind === "discuss") {
      try {
        const result = await resumeThread(ctx, thread, {
          kind: "discuss",
          text,
          start: wantsStart(text),
          idempotencyKey: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        json(res, 200, result);
      } catch (error) {
        fail(res, 409, "CHAT_FAILED", error instanceof Error ? error.message : String(error));
      }
      return;
    }

    // 确认阶段：把自由文本转成 patch，走现有 resume 通道应用。
    if (
      pending &&
      (pending.interrupt?.kind === "confirm_brief" || pending.interrupt?.kind === "confirm_outline")
    ) {
      const before = ctx.ledger.listEvents().length;
      const pendingBefore = thread.messages.filter((message) => message.interruptState === "pending");
      let pushedUser = false;
      try {
        const patched = await chatPatchResume(ctx, thread, text, pending);
        if (patched) {
          // 消息里的 interrupt 可能滞后于图；进图前再核一次当前步骤。
          await assertResumeStep(ctx, thread, patched.resume);
          thread.messages.push({ id: messageId(), role: "me", text, at: Date.now() });
          pushedUser = true;
          const result = await ctx.runtime.resume({
            threadId: thread.id,
            resume: patched.resume,
            onTrace: traceCallback(ctx, thread),
          });
          if (result.status !== "aborted") {
            for (const message of pendingBefore) message.interruptState = "approved";
          }
          applyRunResult(
            ctx,
            thread,
            result,
            takeUsage(ctx.ledger, before),
            result.status === "aborted" ? undefined : patched.reply,
          );
          json(res, 200, resultView(thread, result));
          return;
        }
      } catch (error) {
        if (error instanceof ResumeGuardError) {
          return fail(res, 409, error.code, error.message);
        }
        if (error instanceof InsufficientCreditsError) {
          json(res, 200, insufficientOrThrow(ctx, thread, error));
          return;
        }
        // patch 失败就退回普通聊天记录，不让输入丢掉。
      }
      if (!pushedUser) {
        thread.messages.push({ id: messageId(), role: "me", text, at: Date.now() });
      }
    } else {
      thread.messages.push({ id: messageId(), role: "me", text, at: Date.now() });
    }

    const reply =
      pending?.interrupt?.kind === "await_render"
        ? "成片还在渲染，等它出来我会把评审结论一起给你。"
        : pending
          ? "收到补充。当前在确认阶段，你可以在卡片里直接改，或者说「确认」让我继续。"
          : "当前没有待确认的步骤。要改这一版，点成片区的「指出问题」；想新做一条，就新建项目。";
    thread.messages.push({ id: messageId(), role: "ai", text: reply, at: Date.now() });
    ctx.store.put(thread);
    broadcast(ctx, thread.id);
    json(res, 200, { status: "completed", message: reply, thread: toSnapshot(thread) } satisfies RunResultView);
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
      appendTrace(ctx, thread, { kind: "run", title: "渲染回调处理", status: "start" });
      const result = await ctx.runtime.resumeRender({
        threadId: thread.id,
        resume,
        onTrace: traceCallback(ctx, thread),
      });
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

  const audioMatch = /^\/threads\/([^/]+)\/audio$/u.exec(pathname);
  if (method === "GET" && audioMatch) {
    const thread = ctx.store.get(decodeURIComponent(audioMatch[1]!));
    const uri = thread?.spec?.chapters[0]?.measurement?.asset?.uri;
    if (!uri) return fail(res, 404, "AUDIO_NOT_FOUND", "还没有可播放的旁白音频");
    const file = path.resolve(uri);
    const stat = await import("node:fs/promises").then((fs) => fs.stat(file).catch(() => null));
    if (!stat) return fail(res, 404, "AUDIO_NOT_FOUND", "旁白音频文件不存在");
    const { createReadStream } = await import("node:fs");
    res.writeHead(200, {
      "content-type": "audio/wav",
      "content-length": stat.size,
    });
    createReadStream(file).pipe(res);
    return;
  }

  const downloadMatch = /^\/threads\/([^/]+)\/download$/u.exec(pathname);
  if (method === "GET" && downloadMatch) {
    const thread = ctx.store.get(decodeURIComponent(downloadMatch[1]!));
    if (!thread?.render) return fail(res, 404, "RENDER_NOT_FOUND", "还没有可下载的成片");
    const file = path.resolve(thread.render.mp4);
    const stat = await import("node:fs/promises").then((fs) => fs.stat(file).catch(() => null));
    if (!stat) return fail(res, 404, "MEDIA_NOT_FOUND", "成片文件不存在");
    const { createReadStream } = await import("node:fs");
    const baseName = sanitizeFileName(thread.title) || thread.id;
    res.writeHead(200, {
      "content-type": "video/mp4",
      "content-length": stat.size,
      "content-disposition": `attachment; filename="video.mp4"; filename*=UTF-8''${encodeURIComponent(baseName)}.mp4`,
    });
    createReadStream(file).pipe(res);
    return;
  }

  const coverMatch = /^\/threads\/([^/]+)\/cover$/u.exec(pathname);
  if (method === "GET" && coverMatch) {
    const thread = ctx.store.get(decodeURIComponent(coverMatch[1]!));
    if (!thread?.render) return fail(res, 404, "RENDER_NOT_FOUND", "还没有可导出的成片");
    const video = path.resolve(thread.render.mp4);
    if (!existsSync(video)) return fail(res, 404, "MEDIA_NOT_FOUND", "成片文件不存在");
    const coverFile = path.join(path.dirname(video), "cover.png");
    if (!existsSync(coverFile)) {
      try {
        await extractCoverFrame({ video, output: coverFile });
      } catch (error) {
        return fail(res, 500, "COVER_FAILED", error instanceof Error ? error.message : String(error));
      }
    }
    const bytes = readFileSync(coverFile);
    res.writeHead(200, {
      "content-type": "image/png",
      "content-length": bytes.byteLength,
      "cache-control": "public, max-age=86400",
    });
    res.end(bytes);
    return;
  }

  const srtMatch = /^\/threads\/([^/]+)\/srt$/u.exec(pathname);
  if (method === "GET" && srtMatch) {
    const thread = ctx.store.get(decodeURIComponent(srtMatch[1]!));
    if (!thread?.spec) return fail(res, 404, "SPEC_NOT_FOUND", "还没有可导出字幕的 Spec");
    const srt = toSrt(thread.spec);
    const baseName = sanitizeFileName(thread.title) || thread.id;
    res.writeHead(200, {
      "content-type": "application/x-subrip; charset=utf-8",
      "content-disposition": `attachment; filename="subtitles.srt"; filename*=UTF-8''${encodeURIComponent(baseName)}.srt`,
    });
    res.end(srt);
    return;
  }

  const publishMatch = /^\/threads\/([^/]+)\/publish(\.json)?$/u.exec(pathname);
  if (method === "GET" && publishMatch) {
    const thread = ctx.store.get(decodeURIComponent(publishMatch[1]!));
    if (!thread?.render) return fail(res, 404, "RENDER_NOT_FOUND", "还没有可发布的成片");
    const id = encodeURIComponent(thread.id);
    const manifest = buildPublishManifest({
      threadId: thread.id,
      title: thread.title,
      brief: thread.brief,
      spec: thread.spec,
      render: thread.render,
      files: {
        video: `/threads/${id}/download`,
        cover: `/threads/${id}/cover`,
        ...(thread.spec ? { srt: `/threads/${id}/srt` } : {}),
      },
    });
    if (publishMatch[2]) {
      const body = `${JSON.stringify(manifest, null, 2)}\n`;
      const baseName = manifest.fileName.replace(/\.mp4$/u, "") || thread.id;
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "content-disposition": `attachment; filename="publish.json"; filename*=UTF-8''${encodeURIComponent(baseName)}-publish.json`,
      });
      res.end(body);
      return;
    }
    json(res, 200, manifest);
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

export interface AgentServerOptions {
  runtime?: AgentRuntime;
  ledger?: MockLedger;
  store?: ThreadStore;
  jobs?: JobStore;
  assets?: AssetStore;
  runtimeMode?: RuntimeMode;
  director?: DirectorServerConfig;
  settings?: PipelineSettingsView;
}

/** 创建 HTTP 服务（不做 listen）；测试/脚本可注入 runtime、ledger 与存储。 */
export function createAgentHttpServer(options: AgentServerOptions = {}) {
  const ledger = options.ledger ?? new MockLedger({ initialBalance: Number(process.env["AGENT_CREDITS"] ?? 10_000) });
  const settings =
    options.settings ?? {
      ratio: "9:16" as const,
      resolution: "1080p" as const,
      fps: 30 as const,
      voiceProfileId: "vp_firefly",
    };
  const runtime =
    options.runtime ??
    createAgent({
      ledger: ledger as Ledger,
      m1Demo: M1_DEMO,
      renderScale: Number(process.env["AGENT_RENDER_SCALE"] ?? 1),
      size: sizeForRatio(settings.ratio),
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
    store: options.store ?? new ThreadStore(),
    jobs: options.jobs ?? openJobStore(process.env["WORKER_DB"]),
    assets:
      options.assets ??
      new AssetStore({
        dir: process.env["AGENT_ASSET_DIR"] ?? path.join(process.cwd(), ".data", "assets"),
      }),
    runtimeMode: options.runtimeMode ?? resolveRuntimeMode(),
    ...(options.director ? { director: options.director } : {}),
    settings,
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

  return { server, ctx };
}

async function main(): Promise<void> {
  const { server, ctx } = createAgentHttpServer();
  server.listen(PORT, HOST, () => {
    console.log(`[api] http://${HOST}:${PORT} · m1Demo=${M1_DEMO} · credits=${ctx.ledger.getBalance()}`);
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  await main();
}

export type { ThreadSnapshotView, AgentInterrupt };
export { parseResumeForLog };
