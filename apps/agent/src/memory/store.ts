import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Agent memory（Phase 3-1）。
 *
 * 跨 run 保存「用户偏好 / 已确认决策 / 失败教训 / 事实 / 风格选择」：
 * - 每条记忆有 key、kind、value、tags、source；
 * - 每次写入产生新 revision，历史不覆盖；
 * - 支持项目作用域（projectId）与 global；
 * - expectRevision 冲突显式失败，避免并发覆盖。
 *
 * 只做本地 JSON 持久化，不联网、不调模型。
 */

export const MEMORY_KINDS = ["preference", "decision", "lesson", "fact", "style"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_SOURCES = ["user", "agent", "system"] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];

export interface MemoryEntry {
  id: string;
  key: string;
  kind: MemoryKind;
  value: unknown;
  tags: string[];
  source: MemorySource;
  projectId?: string;
  threadId?: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface PutMemoryInput {
  key: string;
  kind: MemoryKind;
  value: unknown;
  tags?: string[];
  source?: MemorySource;
  projectId?: string;
  threadId?: string;
  /** null 表示断言“这是第一条”；整数表示基于哪个 revision。 */
  expectRevision?: number | null;
}

export interface MemoryQuery {
  projectId?: string;
  kind?: MemoryKind;
  tags?: string[];
  query?: string;
  limit?: number;
}

export type MemoryErrorCode =
  | "MEMORY_KEY_INVALID"
  | "MEMORY_KIND_INVALID"
  | "MEMORY_VALUE_INVALID"
  | "MEMORY_REVISION_CONFLICT"
  | "MEMORY_NOT_FOUND";

export class MemoryError extends Error {
  override readonly name = "MemoryError";
  readonly code: MemoryErrorCode;
  readonly status: number;

  constructor(code: MemoryErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

interface MemoryFile {
  version: 1;
  entries: MemoryEntry[];
}

export interface MemoryStoreOptions {
  dir: string;
  now?: () => number;
}

function scopeOf(projectId: string | undefined): string {
  return projectId ?? "global";
}

function idOf(projectId: string | undefined, key: string): string {
  return `${scopeOf(projectId)}:${key}`;
}

function normalizeKey(key: string): string {
  const value = key.trim();
  if (value.length < 1 || value.length > 80) {
    throw new MemoryError("MEMORY_KEY_INVALID", "key 长度必须在 1–80");
  }
  return value;
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!tags) return [];
  return [...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0))].slice(0, 12);
}

function assertJsonValue(value: unknown): void {
  try {
    JSON.stringify(value);
  } catch {
    throw new MemoryError("MEMORY_VALUE_INVALID", "value 必须可 JSON 序列化");
  }
  if (value === undefined) {
    throw new MemoryError("MEMORY_VALUE_INVALID", "value 不能是 undefined");
  }
}

export class MemoryStore {
  readonly dir: string;
  private readonly now: () => number;
  private readonly file: string;
  private readonly entries = new Map<string, MemoryEntry[]>();

  constructor(options: MemoryStoreOptions) {
    this.dir = path.resolve(options.dir);
    this.now = options.now ?? Date.now;
    this.file = path.join(this.dir, "memory.json");
    this.load();
  }

  put(input: PutMemoryInput): MemoryEntry {
    if (!MEMORY_KINDS.includes(input.kind)) {
      throw new MemoryError("MEMORY_KIND_INVALID", `kind 必须是 ${MEMORY_KINDS.join(" / ")}`);
    }
    const key = normalizeKey(input.key);
    assertJsonValue(input.value);
    const id = idOf(input.projectId, key);
    const history = this.entries.get(id) ?? [];
    const current = history.at(-1);
    const expected = input.expectRevision;
    if (expected === null && current) {
      throw new MemoryError(
        "MEMORY_REVISION_CONFLICT",
        `记忆 ${id} 已存在 r${current.revision}，expectRevision=null 冲突`,
        409,
      );
    }
    if (typeof expected === "number" && current?.revision !== expected) {
      throw new MemoryError(
        "MEMORY_REVISION_CONFLICT",
        `记忆 ${id} revision 冲突：期望 ${expected}，实际 ${current?.revision ?? "none"}`,
        409,
      );
    }

    const at = this.now();
    const entry: MemoryEntry = {
      id,
      key,
      kind: input.kind,
      value: input.value,
      tags: normalizeTags(input.tags),
      source: input.source ?? "agent",
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      revision: (current?.revision ?? 0) + 1,
      createdAt: current?.createdAt ?? at,
      updatedAt: at,
    };
    this.entries.set(id, [...history, entry]);
    this.save();
    return { ...entry, tags: [...entry.tags] };
  }

  get(key: string, options: { projectId?: string } = {}): MemoryEntry | undefined {
    const latest = this.entries.get(idOf(options.projectId, normalizeKey(key)))?.at(-1);
    return latest ? { ...latest, tags: [...latest.tags] } : undefined;
  }

  history(key: string, options: { projectId?: string } = {}): MemoryEntry[] {
    return (this.entries.get(idOf(options.projectId, normalizeKey(key))) ?? []).map((entry) => ({
      ...entry,
      tags: [...entry.tags],
    }));
  }

  list(query: MemoryQuery = {}): MemoryEntry[] {    const tags = normalizeTags(query.tags).map((tag) => tag.toLowerCase());
    const needle = query.query?.trim().toLowerCase() ?? "";
    const latest = [...this.entries.values()]
      .map((history) => history.at(-1))
      .filter((entry): entry is MemoryEntry => entry !== undefined)
      .filter((entry) => {
        if (query.projectId !== undefined && entry.projectId !== query.projectId) return false;
        if (query.kind !== undefined && entry.kind !== query.kind) return false;
        if (tags.length > 0) {
          const own = entry.tags.map((tag) => tag.toLowerCase());
          if (!tags.every((tag) => own.includes(tag))) return false;
        }
        if (needle) {
          const haystack = `${entry.key} ${entry.kind} ${entry.tags.join(" ")} ${JSON.stringify(entry.value)}`.toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
        return true;
      })
      .sort((left, right) => right.updatedAt - left.updatedAt);
    return latest.slice(0, Math.max(1, query.limit ?? 20)).map((entry) => ({
      ...entry,
      tags: [...entry.tags],
    }));
  }

  /** 项目记忆 + global 记忆；用于 Director prompt 注入。 */
  listForProject(projectId: string, query: Omit<MemoryQuery, "projectId"> = {}): MemoryEntry[] {
    const limit = Math.max(1, query.limit ?? 12);
    return this.list({ ...query, limit: Math.max(limit * 4, 40) })
      .filter((entry) => entry.projectId === undefined || entry.projectId === projectId)
      .slice(0, limit);
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as MemoryFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return;
      for (const entry of parsed.entries) {
        if (!entry || typeof entry.id !== "string") continue;
        const history = this.entries.get(entry.id) ?? [];
        history.push(entry);
        history.sort((left, right) => left.revision - right.revision);
        this.entries.set(entry.id, history);
      }
    } catch {
      this.entries.clear();
    }
  }

  private save(): void {
    mkdirSync(this.dir, { recursive: true });
    const payload: MemoryFile = {
      version: 1,
      entries: [...this.entries.values()].flatMap((history) => history),
    };
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmp, this.file);
  }
}
