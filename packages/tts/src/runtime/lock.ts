/**
 * GPU 独占锁：本机 8GB 显存，TTS 与渲染不能同时跑（design §2.1 约束 3）。
 *
 * 两层锁：
 * - 进程内 promise 链，避免同一个进程里两个 chapter 同时进 GPU；
 * - 跨进程锁文件（`open(..., "wx")`），让 render / align 也能用同一条约定排队。
 *
 * 锁文件必须放在双方都能写的位置（默认 `cacheDir/gpu.lock`），内容只有 pid + 时间，
 * 不做花哨协议；超过 `staleMs` 直接视为崩死残留并清理。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtsRuntimeError } from "./errors.js";

export interface GpuLockOptions {
  readonly lockPath: string;
  /** 等锁上限，默认 10 分钟（一次 90s 章 + 余量）。 */
  readonly timeoutMs?: number;
  /** 锁文件超过该时长且持有进程已不可见，才视为残留；默认 2 小时。 */
  readonly staleMs?: number;
  readonly pollMs?: number;
  readonly owner?: string;
}

let processChain: Promise<unknown> = Promise.resolve();

function acquireInProcess<T>(fn: () => Promise<T>): Promise<T> {
  const run = processChain.then(fn, fn);
  // 不让失败污染后续任务。
  processChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function tryCreateLock(lockPath: string, owner: string): boolean {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  try {
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, owner, acquiredAt: new Date().toISOString() }),
      { flag: "wx" },
    );
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    throw error;
  }
}

function clearStaleLock(lockPath: string, staleMs: number): void {
  try {
    const stat = statSync(lockPath);
    if (Date.now() - stat.mtimeMs <= staleMs) return;

    // 文件足够老还要确认“持有进程真的不在了”，避免误删 40 分钟的长章合成。
    const holder = lockHolder(lockPath);
    const pid = holder?.["pid"];
    if (typeof pid === "number" && pid > 0) {
      try {
        process.kill(pid, 0);
        return; // 进程还活着，不抢锁。
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") return; // 活着但无权限。
      }
    }
    rmSync(lockPath, { force: true });
  } catch {
    // 锁刚被别人释放：下一轮重试即可。
  }
}

function lockHolder(lockPath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(lockPath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 在 GPU 锁内执行 fn；抛错也会释放。 */
export async function withGpuLock<T>(
  options: GpuLockOptions,
  fn: () => Promise<T>,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 600_000;
  const staleMs = options.staleMs ?? 7_200_000;
  const pollMs = options.pollMs ?? 250;
  const owner = options.owner ?? "tts";
  const lockPath = options.lockPath;

  return acquireInProcess(async () => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (tryCreateLock(lockPath, owner)) break;
      clearStaleLock(lockPath, staleMs);
      if (Date.now() >= deadline) {
        throw new TtsRuntimeError(
          "PIPELINE_LOCK_TIMEOUT",
          `等 GPU 锁超时（${timeoutMs}ms）：${lockPath}`,
          { lockPath, holder: lockHolder(lockPath), owner },
        );
      }
      await sleep(pollMs);
    }

    try {
      return await fn();
    } finally {
      // 只删自己建的锁（内容里的 pid 对得上）。进程被杀时留给 stale 清理。
      const holder = lockHolder(lockPath);
      if (holder?.["pid"] === process.pid) {
        rmSync(lockPath, { force: true });
      }
    }
  });
}

/** 只读查询：现在谁占着 GPU（给 CLI / 排障用）。 */
export function currentGpuLockHolder(lockPath: string): Record<string, unknown> | null {
  if (!existsSync(lockPath)) return null;
  return lockHolder(lockPath);
}
