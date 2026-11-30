/**
 * compute_events：TTS / 对齐 / 渲染的用量记账（v1 不计费）。
 * 记录 GPU 毫秒与帧数，上云后可直接按单价折算，不需要重跑历史。
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../db/open.js";

export type ComputeKind = "tts" | "align" | "render";

export interface ComputeEventRow {
  id: string;
  user_id: string;
  project_id: string | null;
  job_id: string | null;
  kind: ComputeKind;
  node: string | null;
  gpu_ms: number;
  frames: number;
  duration_ms: number;
  meta_json: string | null;
  created_at: number;
}

export interface RecordComputeInput {
  userId: string;
  projectId?: string | null;
  jobId?: string | null;
  kind: ComputeKind;
  node?: string | null;
  gpuMs?: number;
  frames?: number;
  durationMs?: number;
  meta?: Record<string, unknown>;
  now?: number;
  id?: string;
}

export class ComputeRepo {
  constructor(private readonly db: Db) {}

  record(input: RecordComputeInput): ComputeEventRow {
    for (const [label, value] of [
      ["gpuMs", input.gpuMs ?? 0],
      ["frames", input.frames ?? 0],
      ["durationMs", input.durationMs ?? 0],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`compute_events.${label} 必须是非负整数: ${value}`);
      }
    }
    if (input.kind === "render" && (input.frames ?? 0) <= 0) {
      throw new Error("render 事件必须记录 frames > 0（渲染帧数是 trace 的必填项）");
    }

    const id = input.id ?? randomUUID();
    this.db
      .prepare(
        `INSERT INTO compute_events
           (id, user_id, project_id, job_id, kind, node, gpu_ms, frames, duration_ms, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.projectId ?? null,
        input.jobId ?? null,
        input.kind,
        input.node ?? null,
        input.gpuMs ?? 0,
        input.frames ?? 0,
        input.durationMs ?? 0,
        input.meta === undefined ? null : JSON.stringify(input.meta),
        input.now ?? Date.now(),
      );

    return this.db.prepare("SELECT * FROM compute_events WHERE id = ?").get(id) as unknown as ComputeEventRow;
  }

  listByJob(jobId: string): ComputeEventRow[] {
    return this.db
      .prepare("SELECT * FROM compute_events WHERE job_id = ? ORDER BY created_at ASC")
      .all(jobId) as unknown as ComputeEventRow[];
  }

  totalsByJob(jobId: string): { frames: number; gpuMs: number; durationMs: number; events: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS events,
                COALESCE(SUM(frames), 0) AS frames,
                COALESCE(SUM(gpu_ms), 0) AS gpu_ms,
                COALESCE(SUM(duration_ms), 0) AS duration_ms
           FROM compute_events WHERE job_id = ?`,
      )
      .get(jobId) as { events: number; frames: number; gpu_ms: number; duration_ms: number };
    return { frames: row.frames, gpuMs: row.gpu_ms, durationMs: row.duration_ms, events: row.events };
  }
}
