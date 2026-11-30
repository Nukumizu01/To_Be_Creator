/**
 * specs / chapters 仓储：spec 是不可变 revision，只追加不更新。
 *
 * 唯一写入者约定（铁律 4）：
 *   - specs 由 API/Agent 的"保存 revision"路径写；
 *   - chapters 只由本次 revision 保存时同事务写入（派生自 spec.json）。
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../open.js";
import { withTransaction } from "../tx.js";

export interface SpecRow {
  id: string;
  user_id: string;
  project_id: string;
  version: number;
  schema_version: string;
  content_hash: string;
  json: string;
  created_at: number;
}

export interface ChapterRow {
  id: string;
  spec_id: string;
  project_id: string;
  idx: number;
  title: string | null;
  duration_samples: number;
  start_frame: number;
  duration_frames: number;
  audio_key: string | null;
  words_json: string | null;
  created_at: number;
}

export interface ChapterInput {
  title?: string | null;
  durationSamples: number;
  startFrame: number;
  durationFrames: number;
  audioKey?: string | null;
  wordsJson?: string | null;
}

export interface AppendSpecInput {
  userId: string;
  projectId: string;
  schemaVersion: string;
  contentHash: string;
  /** 已序列化的 spec JSON（调用方负责 parseSpec 校验后再落库） */
  json: string;
  chapters?: ChapterInput[];
  now?: number;
  id?: string;
}

export class SpecRepo {
  constructor(private readonly db: Db) {}

  /** 追加一个 revision：version 在事务内取 max+1，并发下由 UNIQUE(project_id, version) 兜底重试。 */
  append(input: AppendSpecInput): SpecRow {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        return this.#appendOnce(input);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/UNIQUE constraint failed: specs\.project_id, specs\.version/.test(message)) throw error;
      }
    }
    throw new Error(`追加 spec 失败：project=${input.projectId} 并发版本冲突重试 5 次`);
  }

  #appendOnce(input: AppendSpecInput): SpecRow {
    const now = input.now ?? Date.now();
    const id = input.id ?? randomUUID();

    return withTransaction(this.db, () => {
      const row = this.db
        .prepare("SELECT COALESCE(MAX(version), -1) AS max_version FROM specs WHERE project_id = ?")
        .get(input.projectId) as { max_version: number };
      const version = row.max_version + 1;

      this.db
        .prepare(
          `INSERT INTO specs (id, user_id, project_id, version, schema_version, content_hash, json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.userId, input.projectId, version, input.schemaVersion, input.contentHash, input.json, now);

      for (const [idx, chapter] of (input.chapters ?? []).entries()) {
        this.db
          .prepare(
            `INSERT INTO chapters
               (id, spec_id, project_id, idx, title, duration_samples, start_frame, duration_frames, audio_key, words_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            id,
            input.projectId,
            idx,
            chapter.title ?? null,
            chapter.durationSamples,
            chapter.startFrame,
            chapter.durationFrames,
            chapter.audioKey ?? null,
            chapter.wordsJson ?? null,
            now,
          );
      }

      return this.db.prepare("SELECT * FROM specs WHERE id = ?").get(id) as unknown as SpecRow;
    });
  }

  getById(id: string): SpecRow | undefined {
    return this.db.prepare("SELECT * FROM specs WHERE id = ?").get(id) as SpecRow | undefined;
  }

  latest(projectId: string): SpecRow | undefined {
    return this.db
      .prepare("SELECT * FROM specs WHERE project_id = ? ORDER BY version DESC LIMIT 1")
      .get(projectId) as SpecRow | undefined;
  }

  listRevisions(projectId: string): SpecRow[] {
    return this.db
      .prepare("SELECT * FROM specs WHERE project_id = ? ORDER BY version ASC")
      .all(projectId) as unknown as SpecRow[];
  }

  listChapters(specId: string): ChapterRow[] {
    return this.db
      .prepare("SELECT * FROM chapters WHERE spec_id = ? ORDER BY idx ASC")
      .all(specId) as unknown as ChapterRow[];
  }
}
