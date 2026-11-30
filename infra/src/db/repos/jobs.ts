/**
 * jobs 仓储：任务状态机 + 幂等入队 + trace 落库。
 *
 * 状态机（单向）：
 *   queued → running → succeeded | failed
 *   queued → canceled
 * 重试不是新状态：同一 job 内 attempt+1，系统重试的 token 记 platform（不计用户费）。
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../open.js";
import { withTransaction } from "../tx.js";

export type JobKind = "ingest" | "tts" | "align" | "render" | "verify" | "export";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";

export interface JobRow {
  id: string;
  user_id: string;
  project_id: string;
  spec_id: string | null;
  parent_job_id: string | null;
  kind: JobKind;
  status: JobStatus;
  attempt: number;
  dedupe_key: string | null;
  error_code: string | null;
  error_message: string | null;
  input_json: string | null;
  output_json: string | null;
  trace_json: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface EnqueueJobInput {
  userId: string;
  projectId: string;
  kind: JobKind;
  specId?: string | null;
  parentJobId?: string | null;
  /** 幂等键：同一个 dedupeKey 只会有一个 job（worker 重试/前端重复点击都安全） */
  dedupeKey?: string | null;
  input?: unknown;
  now?: number;
  id?: string;
}

export class JobStateError extends Error {
  override readonly name = "JobStateError";
  readonly code = "ILLEGAL_JOB_TRANSITION";
}

export class JobRepo {
  constructor(private readonly db: Db) {}

  enqueue(input: EnqueueJobInput): JobRow {
    const now = input.now ?? Date.now();

    return withTransaction(this.db, () => {
      if (input.dedupeKey) {
        const existing = this.findByDedupeKey(input.dedupeKey);
        if (existing) return existing;
      }

      const id = input.id ?? randomUUID();
      this.db
        .prepare(
          `INSERT INTO jobs
             (id, user_id, project_id, spec_id, parent_job_id, kind, status, attempt,
              dedupe_key, input_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.userId,
          input.projectId,
          input.specId ?? null,
          input.parentJobId ?? null,
          input.kind,
          input.dedupeKey ?? null,
          input.input === undefined ? null : JSON.stringify(input.input),
          now,
          now,
        );

      return this.getById(id)!;
    });
  }

  getById(id: string): JobRow | undefined {
    return this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
  }

  findByDedupeKey(dedupeKey: string): JobRow | undefined {
    return this.db.prepare("SELECT * FROM jobs WHERE dedupe_key = ?").get(dedupeKey) as JobRow | undefined;
  }

  markRunning(id: string, now = Date.now()): JobRow {
    const result = this.db
      .prepare(
        `UPDATE jobs SET status = 'running', attempt = attempt + 1,
                started_at = COALESCE(started_at, ?), updated_at = ?
          WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(now, now, id);
    return this.#requireTransition(id, result.changes, "markRunning");
  }

  markSucceeded(id: string, patch: { output?: unknown; trace?: unknown } = {}, now = Date.now()): JobRow {
    const result = this.db
      .prepare(
        `UPDATE jobs SET status = 'succeeded', updated_at = ?, finished_at = ?,
                output_json = COALESCE(?, output_json),
                trace_json  = COALESCE(?, trace_json)
          WHERE id = ? AND status IN ('running', 'succeeded')`,
      )
      .run(
        now,
        now,
        patch.output === undefined ? null : JSON.stringify(patch.output),
        patch.trace === undefined ? null : JSON.stringify(patch.trace),
        id,
      );
    return this.#requireTransition(id, result.changes, "markSucceeded");
  }

  markFailed(
    id: string,
    patch: { code?: string; message?: string; trace?: unknown } = {},
    now = Date.now(),
  ): JobRow {
    const result = this.db
      .prepare(
        `UPDATE jobs SET status = 'failed', updated_at = ?, finished_at = ?,
                error_code = COALESCE(?, error_code),
                error_message = COALESCE(?, error_message),
                trace_json = COALESCE(?, trace_json)
          WHERE id = ? AND status IN ('queued', 'running', 'failed')`,
      )
      .run(
        now,
        now,
        patch.code ?? null,
        patch.message ?? null,
        patch.trace === undefined ? null : JSON.stringify(patch.trace),
        id,
      );
    return this.#requireTransition(id, result.changes, "markFailed");
  }

  markCanceled(id: string, now = Date.now()): JobRow {
    const result = this.db
      .prepare(
        `UPDATE jobs SET status = 'canceled', updated_at = ?, finished_at = ?
          WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(now, now, id);
    return this.#requireTransition(id, result.changes, "markCanceled");
  }

  /** trace 单独落库：任务运行中也允许增量写（单写者 = 该 job 的 runner）。 */
  saveTrace(id: string, trace: unknown, now = Date.now()): void {
    const result = this.db
      .prepare("UPDATE jobs SET trace_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(trace), now, id);
    if (Number(result.changes) !== 1) throw new JobStateError(`job 不存在: ${id}（saveTrace）`);
  }

  loadTrace<T = unknown>(id: string): T | null {
    const row = this.db.prepare("SELECT trace_json FROM jobs WHERE id = ?").get(id) as
      | { trace_json: string | null }
      | undefined;
    if (!row || row.trace_json === null) return null;
    return JSON.parse(row.trace_json) as T;
  }

  list(filter: { userId?: string; projectId?: string; status?: JobStatus; limit?: number } = {}): JobRow[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter.userId) {
      clauses.push("user_id = ?");
      params.push(filter.userId);
    }
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(1, filter.limit ?? 100), 500);
    return this.db
      .prepare(`SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ${limit}`)
      .all(...params) as unknown as JobRow[];
  }

  #requireTransition(id: string, changes: number | bigint, action: string): JobRow {
    const row = this.getById(id);
    if (!row) throw new JobStateError(`job 不存在: ${id}（${action}）`);
    if (Number(changes) !== 1) {
      throw new JobStateError(`job ${id} 状态为 ${row.status}，不允许 ${action}`);
    }
    return row;
  }
}
