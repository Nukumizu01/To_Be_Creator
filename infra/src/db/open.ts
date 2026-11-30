/**
 * 数据库连接（SQLite 方言，node:sqlite 内置，零依赖）。
 *
 * 为什么不用 better-sqlite3 / Prisma：本机是 Windows + Node 22，`node:sqlite`
 * 已内置 DatabaseSync（同步 API，正好符合"事务里不 await"的写法），不需要编译
 * native 模块，也不需要迁移工具链。标准库不够的部分（迁移版本管理、事务重试）
 * 在本目录自己实现，见 db/migrate.ts、db/tx.ts。
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

export interface OpenOptions {
  /** 相对路径按 cwd 解析；":memory:" 原样使用 */
  file: string;
  /** 测试用：跳过 WAL（:memory: 会自动退化为 memory journal） */
  wal?: boolean;
  busyTimeoutMs?: number;
  foreignKeys?: boolean;
}

export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export function openDatabase(options: OpenOptions): Db {
  const file = options.file === ":memory:" ? ":memory:" : resolve(options.file);
  if (file !== ":memory:") {
    mkdirSync(dirname(file), { recursive: true });
  }

  const db = new DatabaseSync(file);

  // busy_timeout 必须最先设：多连接并发写时靠它排队而不是直接 SQLITE_BUSY。
  db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS))}`);
  if (file !== ":memory:" && options.wal !== false) {
    db.exec("PRAGMA journal_mode = WAL");
  }
  if (options.foreignKeys !== false) {
    db.exec("PRAGMA foreign_keys = ON");
  }
  if (file !== ":memory:") {
    db.exec("PRAGMA synchronous = NORMAL");
  }

  return db;
}

/** 进程内单例式默认库路径：VIBE_DB 环境变量 > infra/.data/vibe.db */
export function defaultDbFile(): string {
  return process.env["VIBE_DB"] ?? ".data/vibe.db";
}
