import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Db } from "../src/db/open.js";
import { openDatabase } from "../src/db/open.js";
import { migrateUp } from "../src/db/migrate.js";
import { UserRepo } from "../src/db/repos/users.js";
import { Ledger } from "../src/credits/ledger.js";

export function memoryDb(): Db {
  const db = openDatabase({ file: ":memory:" });
  migrateUp(db);
  return db;
}

export function tempDir(prefix = "vibe-infra-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function tempDbFile(): { file: string; dir: string } {
  const dir = tempDir();
  return { file: join(dir, "vibe.db"), dir };
}

export function fileDb(): { db: Db; file: string; dir: string } {
  const { file, dir } = tempDbFile();
  const db = openDatabase({ file });
  migrateUp(db);
  return { db, file, dir };
}

export interface SeededUser {
  userId: string;
  ledger: Ledger;
  users: UserRepo;
}

/** 直接用 SQL 设余额（测试夹具，不经过账本，避免把 grant 事件混进断言）。 */
export function seedUser(
  db: Db,
  options: { balanceMicro?: number; trialMicro?: number; trialProjectId?: string | null; email?: string } = {},
): SeededUser {
  const users = new UserRepo(db);
  const user = users.create({
    email: options.email ?? `user-${Math.random().toString(36).slice(2)}@example.com`,
  });
  if (options.balanceMicro !== undefined || options.trialMicro !== undefined) {
    db.prepare(
      "UPDATE credits SET balance_micro = ?, trial_micro = ?, trial_cap_micro = ?, trial_project_id = ? WHERE user_id = ?",
    ).run(
      options.balanceMicro ?? 0,
      options.trialMicro ?? 0,
      options.trialMicro ?? 0,
      options.trialProjectId ?? null,
      user.id,
    );
  }
  return { userId: user.id, ledger: new Ledger(db), users };
}

export function balanceOf(db: Db, userId: string): number {
  const row = db.prepare("SELECT balance_micro FROM credits WHERE user_id = ?").get(userId) as
    | { balance_micro: number }
    | undefined;
  if (!row) throw new Error(`no credits row for ${userId}`);
  return row.balance_micro;
}

export function trialOf(db: Db, userId: string): number {
  const row = db.prepare("SELECT trial_micro FROM credits WHERE user_id = ?").get(userId) as {
    trial_micro: number;
  };
  return row.trial_micro;
}

export function usageCount(db: Db, userId: string, reason?: string): number {
  const row = reason
    ? (db
        .prepare("SELECT COUNT(*) AS n FROM usage_events WHERE user_id = ? AND reason = ?")
        .get(userId, reason) as { n: number })
    : (db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE user_id = ?").get(userId) as { n: number });
  return row.n;
}
