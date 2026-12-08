/**
 * M1 会话存储：单进程内存 + JSON 落盘（`.data/agent/threads.json`）。
 *
 * 只存 UI 需要的东西；LangGraph checkpoint 在 MemorySaver，进程重启后未完成
 * 的会话不能 resume（M1 文档已注明）。resume 的幂等结果也落这里，重放不重复执行。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AgentInterrupt, Resume } from "../contracts.js";
import type { Brief, Outline } from "../schemas.js";
import type { VideoSpec } from "@video/spec";
import type { VerifyIssue } from "../tools/verify.js";
import type {
  ChatMessageView,
  CritiqueSummaryView,
  EstimatesView,
  RunResultView,
  StageId,
  TraceEventView,
} from "./types.js";

export interface ThreadRender {
  threadId: string;
  jobId: string;
  mp4: string;
  manifest: string;
  timeline: Array<{ shotId: string; startSample: number; endSample: number }>;
  width: number;
  height: number;
  fps: number;
}

export interface CachedResume {
  status: RunResultView["status"];
  interrupt?: AgentInterrupt;
  message?: string;
  required?: number;
  balance?: number;
}

export interface ThreadRecord {
  id: string;
  title: string;
  status: "draft" | "rendering" | "done";
  createdAt: number;
  updatedAt: number;
  messages: ChatMessageView[];
  brief: Brief | null;
  outline: Outline | null;
  spec: VideoSpec | null;
  issues: VerifyIssue[];
  critique: CritiqueSummaryView | null;
  estimates: EstimatesView;
  renderProgress: number;
  /** 当前渲染 job；进度从 job 表实时同步。 */
  renderJobId?: string;
  /** UI 运行过程。 */
  trace: TraceEventView[];
  render?: ThreadRender;
  resumeCache: Record<string, CachedResume>;
  lastStage: StageId;
  lastError?: string;
}

interface StoreFile {
  version: 1;
  threads: ThreadRecord[];
}

export function defaultThreadsFile(): string {
  return process.env["AGENT_THREADS_FILE"] ?? resolve(".data/agent/threads.json");
}

export class ThreadStore {
  private readonly file: string;
  private readonly threads = new Map<string, ThreadRecord>();

  constructor(file = defaultThreadsFile()) {
    this.file = resolve(file);
    if (existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, "utf8")) as StoreFile;
        for (const thread of parsed.threads ?? []) {
          // 旧版本在 abort 时没有折叠确认卡：带 lastError 的会话不应再有 pending，
          // 否则前端会显示一张点了必然 409 的卡。
          if (thread.lastError) {
            for (const message of thread.messages) {
              if (message.interruptState === "pending") message.interruptState = "expired";
            }
          }
          this.threads.set(thread.id, thread);
        }
      } catch {
        // 坏文件不阻塞启动；下一次 save 会覆盖。
      }
    }
  }

  get(id: string): ThreadRecord | undefined {
    return this.threads.get(id);
  }

  all(): ThreadRecord[] {
    return [...this.threads.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  put(thread: ThreadRecord): void {
    thread.updatedAt = Date.now();
    this.threads.set(thread.id, thread);
    this.save();
  }

  remove(id: string): boolean {
    const removed = this.threads.delete(id);
    if (removed) this.save();
    return removed;
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const body: StoreFile = { version: 1, threads: this.all().reverse() };
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, "utf8");
    renameSync(tmp, this.file);
  }

  markPendingApproved(thread: ThreadRecord): void {
    for (const message of thread.messages) {
      if (message.interruptState === "pending") message.interruptState = "approved";
    }
  }

  appendMessage(thread: ThreadRecord, message: ChatMessageView): void {
    thread.messages.push(message);
    thread.updatedAt = Date.now();
    this.save();
  }
}

export function newThread(id: string, title: string): ThreadRecord {
  const now = Date.now();
  return {
    id,
    title,
    status: "draft",
    createdAt: now,
    updatedAt: now,
    messages: [],
    brief: null,
    outline: null,
    spec: null,
    issues: [],
    critique: null,
    estimates: { next: 0, nextLabel: "", breakdown: [] },
    renderProgress: 0,
    trace: [],
    resumeCache: {},
    lastStage: "understand",
  };
}

export function resumeCacheKey(threadId: string, kind: Resume["kind"], idempotencyKey: string): string {
  return `${threadId}:${kind}:${idempotencyKey}`;
}
