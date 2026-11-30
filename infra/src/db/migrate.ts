/**
 * 迁移 runner：文件名即版本，up/down 成对，内容 checksum 防篡改。
 *
 * 设计约束：
 *   - 迁移只做 DDL，不含业务逻辑（业务逻辑禁止写成触发器）。
 *   - 每个迁移单独一个事务；up 成功后登记 `_migrations`，down 成功后删除登记。
 *   - 已应用迁移的 checksum 如果变了，直接报错而不是静默跳过。
 *   - 可反复 up/down：down 只 drop 自己建的对象，`_migrations` 由 runner 自己管理。
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./open.js";
import { withTransaction } from "./tx.js";

const HERE = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_MIGRATIONS_DIR = resolve(HERE, "../../migrations");

export interface Migration {
  version: number;
  name: string;
  upPath: string;
  downPath: string;
  upChecksum: string;
  downChecksum: string;
}

export interface MigrationStatus {
  version: number;
  name: string;
  applied: boolean;
  appliedAt: number | null;
  checksumMatches: boolean | null;
}

export class MigrationError extends Error {
  override readonly name = "MigrationError";
}

function checksum(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

export function loadMigrations(dir: string = DEFAULT_MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql"));
  const byVersion = new Map<number, { name: string; upPath?: string; downPath?: string }>();

  for (const file of files) {
    const match = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/.exec(file);
    if (!match) {
      throw new MigrationError(`迁移文件名不合规（期望 NNNN_name.up.sql）: ${file}`);
    }
    const version = Number(match[1]);
    const name = match[2]!;
    const direction = match[3]!;
    const entry = byVersion.get(version) ?? { name };
    if (entry.name !== name) {
      throw new MigrationError(`版本 ${version} 出现在两个不同名字里: ${entry.name} / ${name}`);
    }
    if (direction === "up") entry.upPath = join(dir, file);
    else entry.downPath = join(dir, file);
    byVersion.set(version, entry);
  }

  if (byVersion.size === 0) {
    throw new MigrationError(`没有找到任何迁移: ${dir}`);
  }

  const versions = [...byVersion.keys()].sort((a, b) => a - b);
  return versions.map((version, index) => {
    if (version !== index + 1) {
      throw new MigrationError(`迁移版本必须从 0001 连续递增，缺 ${String(index + 1).padStart(4, "0")}`);
    }
    const entry = byVersion.get(version)!;
    if (!entry.upPath || !entry.downPath) {
      throw new MigrationError(`版本 ${version}（${entry.name}）缺少 up 或 down 文件`);
    }
    const upText = readFileSync(entry.upPath, "utf8");
    const downText = readFileSync(entry.downPath, "utf8");
    return {
      version,
      name: entry.name,
      upPath: entry.upPath,
      downPath: entry.downPath,
      upChecksum: checksum(upText),
      downChecksum: checksum(downText),
    };
  });
}

interface AppliedRow {
  name: string;
  checksum: string;
  applied_at: number;
}

export function ensureMigrationTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name       TEXT    PRIMARY KEY,
      checksum   TEXT    NOT NULL,
      applied_at INTEGER NOT NULL
    )
  `);
}

export function appliedMigrations(db: Db): Map<string, AppliedRow> {
  ensureMigrationTable(db);
  const rows = db.prepare("SELECT name, checksum, applied_at FROM _migrations ORDER BY name").all() as unknown as AppliedRow[];
  return new Map(rows.map((row) => [row.name, row]));
}

export interface MigrateOptions {
  migrationsDir?: string;
  /** 只迁移到该版本（含），默认全部 */
  to?: number;
  now?: () => number;
}

export function migrateUp(db: Db, options: MigrateOptions = {}): number[] {
  const migrations = loadMigrations(options.migrationsDir);
  const applied = appliedMigrations(db);
  const now = options.now ?? (() => Date.now());
  const target = options.to ?? Number.POSITIVE_INFINITY;
  const ran: number[] = [];

  for (const migration of migrations) {
    if (migration.version > target) break;
    const label = `${String(migration.version).padStart(4, "0")}_${migration.name}`;
    const already = applied.get(label);
    if (already) {
      if (already.checksum !== migration.upChecksum) {
        throw new MigrationError(
          `已应用的迁移 ${label} 内容被修改（checksum 不符）。请新增迁移，不要改历史迁移。`,
        );
      }
      continue;
    }
    const sql = readFileSync(migration.upPath, "utf8");
    withTransaction(db, () => {
      db.exec(sql);
      db.prepare("INSERT INTO _migrations (name, checksum, applied_at) VALUES (?, ?, ?)")
        .run(label, migration.upChecksum, now());
    });
    ran.push(migration.version);
  }

  return ran;
}

export interface RollbackOptions extends MigrateOptions {
  /** 回退几步，默认 1 */
  steps?: number;
}

export function migrateDown(db: Db, options: RollbackOptions = {}): number[] {
  const migrations = loadMigrations(options.migrationsDir);
  const applied = appliedMigrations(db);
  const steps = Math.max(1, options.steps ?? 1);
  const revert: Migration[] = [];

  for (const migration of [...migrations].reverse()) {
    if (revert.length >= steps) break;
    const label = `${String(migration.version).padStart(4, "0")}_${migration.name}`;
    const row = applied.get(label);
    if (!row) continue;
    if (options.to !== undefined && migration.version <= options.to) break;
    if (row.checksum !== migration.upChecksum) {
      throw new MigrationError(`已应用的迁移 ${label} 内容被修改，拒绝回退（先人工核对）。`);
    }
    revert.push(migration);
  }

  if (revert.length === 0) return [];

  const ran: number[] = [];
  for (const migration of revert) {
    const label = `${String(migration.version).padStart(4, "0")}_${migration.name}`;
    const sql = readFileSync(migration.downPath, "utf8");
    withTransaction(db, () => {
      db.exec(sql);
      db.prepare("DELETE FROM _migrations WHERE name = ?").run(label);
    });
    ran.push(migration.version);
  }
  return ran;
}

export function migrationStatus(db: Db, options: MigrateOptions = {}): MigrationStatus[] {
  const migrations = loadMigrations(options.migrationsDir);
  const applied = appliedMigrations(db);
  return migrations.map((migration) => {
    const label = `${String(migration.version).padStart(4, "0")}_${migration.name}`;
    const row = applied.get(label);
    return {
      version: migration.version,
      name: migration.name,
      applied: Boolean(row),
      appliedAt: row?.applied_at ?? null,
      checksumMatches: row ? row.checksum === migration.upChecksum : null,
    };
  });
}

/** 回退所有已应用迁移（测试与 db:reset 用；生产不要用）。 */
export function migrateDownAll(db: Db, options: MigrateOptions = {}): number[] {
  return migrateDown(db, { ...options, steps: loadMigrations(options.migrationsDir).length });
}
