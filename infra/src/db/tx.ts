/**
 * 事务原语。
 *
 * 计费的正确性依赖三件事，任何调用方都不许绕过：
 *   1. BEGIN IMMEDIATE —— 立刻拿写锁，避免"读余额→别人也读→两人都写"的升级死锁；
 *   2. 唯一键 + 原子 UPDATE ... WHERE balance >= cost —— 幂等与不透支在 SQL 层闭合；
 *   3. 失败必须 ROLLBACK —— 不允许半扣。
 *
 * 嵌套调用用 SAVEPOINT，保证组合函数时不会因内层提交而破坏外层原子性。
 */
import type { Db } from "./open.js";

const depthByDb = new WeakMap<Db, number>();

export function transactionDepth(db: Db): number {
  return depthByDb.get(db) ?? 0;
}

export function inTransaction(db: Db): boolean {
  return transactionDepth(db) > 0;
}

export function withTransaction<T>(db: Db, fn: () => T): T {
  const depth = transactionDepth(db);

  if (depth > 0) {
    const savepoint = `sp_${depth}`;
    db.exec(`SAVEPOINT ${savepoint}`);
    depthByDb.set(db, depth + 1);
    try {
      const result = fn();
      db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } catch {
        // 外层事务已经不可用时，交给外层统一回滚。
      }
      throw error;
    } finally {
      depthByDb.set(db, depth);
    }
  }

  db.exec("BEGIN IMMEDIATE");
  depthByDb.set(db, 1);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // 已经自动回滚（例如 SQLITE_FULL）时忽略。
    }
    throw error;
  } finally {
    depthByDb.set(db, 0);
  }
}

/** 同步 sleep（node:sqlite 是同步 API，重试不能靠 await）。 */
export function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function isBusyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return true;
  return /database is locked|database table is locked|SQLITE_BUSY/i.test(error.message);
}

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

/**
 * 只对 SQLITE_BUSY / SQLITE_LOCKED 做有界重试，指数退避。
 * 语义错误（余额不足、唯一键冲突）不重试。
 */
export function withBusyRetry<T>(fn: () => T, options: RetryOptions = {}): T {
  const attempts = Math.max(1, options.attempts ?? 8);
  const baseDelay = Math.max(1, options.baseDelayMs ?? 5);
  const maxDelay = Math.max(baseDelay, options.maxDelayMs ?? 250);

  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (!isBusyError(error)) throw error;
      lastError = error;
      const delay = Math.min(maxDelay, baseDelay * 2 ** attempt);
      sleepSync(delay + Math.floor(Math.random() * delay));
    }
  }
  throw lastError;
}
