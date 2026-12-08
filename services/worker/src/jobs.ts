/**
 * M1 本地 job 表（SQLite，node:sqlite 内置）。
 *
 * 为什么不用 Redis / BullMQ：M1 只有单机、单 worker、单重负载 job；
 * 标准库自带 SQLite，能同时满足持久化、事务 claim、dedupe 与崩溃恢复。
 * 表只有 worker 一个写入者（API 通过 enqueue 写、worker 改状态）。
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export type JobStatus = "queued" | "rendering" | "encoding" | "done" | "failed";
export type JobKind = "render";

export interface JobRow {
  id: string;
  thread_id: string;
  kind: JobKind;
  spec_json: string;
  status: JobStatus;
  progress: number;
  attempt: number;
  max_attempts: number;
  dedupe_key: string | null;
  available_at: number;
  timeout_ms: number | null;
  result_json: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  finished_at: number | null;
  notified_at: number | null;
}

export interface EnqueueInput {
  threadId: string;
  spec: unknown;
  /** 同一 spec + scale 的重放必须命中同一个 job。 */
  dedupeKey: string;
  timeoutMs?: number;
  maxAttempts?: number;
  now?: number;
}

export interface JobResult {
  mp4: string;
  manifest: string;
  timeline: Array<{ shotId: string; startSample: number; endSample: number }>;
  width: number;
  height: number;
  fps: number;
  durationSamples: number;
  elapsedMs: number;
}

export const DEFAULT_JOB_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * 仓库根：src/ 下是 ../../..，编译到 dist/ 后同样是 ../../..。
 *
 * 默认路径必须与 cwd 无关：API 从 apps/agent 启动、worker 从 services/worker 启动，
 * 用相对路径会各自生成一份 jobs.db，worker 永远看不到 API 入队的任务。
 */
const WORKSPACE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

export function defaultJobDbFile(): string {
  return process.env["WORKER_DB"] ?? resolve(WORKSPACE_ROOT, ".data/worker/jobs.db");
}

function openDb(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(resolve(file)), { recursive: true });
  const db = new DatabaseSync(file === ":memory:" ? ":memory:" : resolve(file));
  db.exec("PRAGMA busy_timeout = 5000");
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      status TEXT NOT NULL,
      progress REAL NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      dedupe_key TEXT UNIQUE,
      available_at INTEGER NOT NULL,
      timeout_ms INTEGER,
      result_json TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      notified_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS jobs_status_available ON jobs(status, available_at, created_at);
  `);
  return db;
}

export class JobStore {
  private readonly db: DatabaseSync;

  constructor(file = defaultJobDbFile()) {
    this.db = openDb(file);
  }

  close(): void {
    this.db.close();
  }

  enqueue(input: EnqueueInput): JobRow {
    const now = input.now ?? Date.now();
    const existing = this.db
      .prepare("SELECT * FROM jobs WHERE dedupe_key = ?")
      .get(input.dedupeKey) as JobRow | undefined;
    if (existing) return existing;

    const id = `job_${randomUUID().replace(/-/gu, "").slice(0, 20)}`;
    this.db
      .prepare(
        `INSERT INTO jobs
           (id, thread_id, kind, spec_json, status, progress, attempt, max_attempts,
            dedupe_key, available_at, timeout_ms, created_at, updated_at)
         VALUES (?, ?, 'render', ?, 'queued', 0, 0, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.threadId,
        JSON.stringify(input.spec),
        input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        input.dedupeKey,
        now,
        input.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS,
        now,
        now,
      );

    return this.get(id)!;
  }

  get(id: string): JobRow | null {
    return (this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined) ?? null;
  }

  findByDedupeKey(key: string): JobRow | null {
    return (this.db.prepare("SELECT * FROM jobs WHERE dedupe_key = ?").get(key) as JobRow | undefined) ?? null;
  }

  /**
   * 原子 claim 一条 queued job。单 worker 也必须走事务：
   * 崩溃重启后另一个进程可能同时看到同一条 queued。
   */
  claimNext(now = Date.now()): JobRow | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          `SELECT * FROM jobs
            WHERE status = 'queued' AND available_at <= ?
            ORDER BY created_at ASC LIMIT 1`,
        )
        .get(now) as JobRow | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }
      this.db
        .prepare(
          `UPDATE jobs
              SET status = 'rendering', progress = 0, attempt = attempt + 1,
                  started_at = ?, updated_at = ?, finished_at = NULL, error = NULL
            WHERE id = ? AND status = 'queued'`,
        )
        .run(now, now, row.id);
      this.db.exec("COMMIT");
      return this.get(row.id);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  setProgress(id: string, status: JobStatus, progress: number, now = Date.now()): void {
    const clamped = Math.max(0, Math.min(1, progress));
    this.db
      .prepare("UPDATE jobs SET status = ?, progress = ?, updated_at = ? WHERE id = ?")
      .run(status, clamped, now, id);
  }

  succeed(id: string, result: JobResult, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE jobs
            SET status = 'done', progress = 1, result_json = ?, error = NULL,
                finished_at = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(JSON.stringify(result), now, now, id);
  }

  markNotified(id: string, now = Date.now()): void {
    this.db.prepare("UPDATE jobs SET notified_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
  }

  /** webhook 失败后退避，避免每秒重试。 */
  scheduleNotify(id: string, at: number, now = Date.now()): void {
    this.db.prepare("UPDATE jobs SET available_at = ?, updated_at = ? WHERE id = ?").run(at, now, id);
  }

  /**
   * 失败重试：claim 时 attempt 已 +1，所以 attempt < max_attempts 表示还能重试。
   * 退避 2s / 4s / 8s（上限 30s）。
   */
  fail(id: string, error: string, now = Date.now()): JobRow | null {
    const job = this.get(id);
    if (!job) return null;
    if (job.attempt < job.max_attempts) {
      const backoffMs = Math.min(30_000, 1_000 * 2 ** job.attempt);
      this.db
        .prepare(
          `UPDATE jobs
              SET status = 'queued', progress = 0, error = ?, available_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(error, now + backoffMs, now, id);
    } else {
      this.db
        .prepare(
          `UPDATE jobs
              SET status = 'failed', error = ?, finished_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(error, now, now, id);
    }
    return this.get(id);
  }

  /** 进程重启后把中断的渲染放回队列；不重复扣任何东西。 */
  recoverInterrupted(now = Date.now()): number {
    const rows = this.db
      .prepare("SELECT id FROM jobs WHERE status IN ('rendering', 'encoding')")
      .all() as Array<{ id: string }>;
    for (const row of rows) {
      this.db
        .prepare(
          `UPDATE jobs SET status = 'queued', progress = 0, available_at = ?, updated_at = ?, error = ?
            WHERE id = ?`,
        )
        .run(now, now, "worker restarted before completion", row.id);
    }
    return rows.length;
  }

  hasActiveRender(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS hit FROM jobs WHERE status IN ('rendering', 'encoding') LIMIT 1")
      .get() as { hit: number } | undefined;
    return Boolean(row);
  }

  list(limit = 50): JobRow[] {
    return this.db
      .prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as JobRow[];
  }

  /** done 但 webhook 未送达的 job；worker 每轮重试，避免 agent 永远等回调。 */
  doneUnnotified(limit = 10, now = Date.now()): JobRow[] {
    return this.db
      .prepare(
        `SELECT * FROM jobs
          WHERE status = 'done' AND notified_at IS NULL AND available_at <= ?
          ORDER BY finished_at ASC LIMIT ?`,
      )
      .all(now, limit) as unknown as JobRow[];
  }
}

export function openJobStore(file = defaultJobDbFile()): JobStore {
  return new JobStore(file);
}
