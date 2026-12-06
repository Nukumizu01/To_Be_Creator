/**
 * M1 单 worker：claim → 子进程渲染（可超时 kill）→ 回调 API。
 *
 * 硬约束：
 * - 同一时间只跑一个渲染 job（单进程串行）；
 * - TTS 由 API 进程执行，渲染只在 TTS 结束、agent 入队之后开始；
 * - 失败重试 3 次 + 指数退避；job 通过 dedupe_key 去重。
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openJobStore, type JobRow } from "./jobs.js";

const childEntry = fileURLToPath(new URL("./render-child.ts", import.meta.url));
const apiBase = (process.env["API_BASE_URL"] ?? "http://127.0.0.1:8788").replace(/\/+$/u, "");
const callbackToken = process.env["WORKER_CALLBACK_TOKEN"] ?? "m1-local-worker";
const pollMs = Number(process.env["WORKER_POLL_MS"] ?? 1000);
const defaultTimeoutMs = Number(process.env["WORKER_JOB_TIMEOUT_MS"] ?? 15 * 60 * 1000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 进程可能已经退出
    }
  }
}

function runChild(job: JobRow): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", childEntry, job.id], {
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    let finished = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, job.timeout_ms ?? defaultTimeoutMs);

    child.stdout.on("data", (chunk: Buffer) => process.stdout.write(chunk));
    child.stderr.on("data", (chunk: Buffer) => process.stderr.write(chunk));

    const done = (code: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      resolve({ code, timedOut });
    };
    child.on("error", (error) => {
      console.error(`[worker] 子进程启动失败：${error.message}`);
      done(1);
    });
    child.on("close", (code) => done(code));
  });
}

async function notify(job: JobRow): Promise<boolean> {
  if (!job.result_json) return false;
  const result = JSON.parse(job.result_json) as {
    mp4: string;
    timeline: Array<{ shotId: string; startSample: number; endSample: number }>;
  };
  const body = JSON.stringify({
    idempotencyKey: `render_${job.id}`,
    resume: {
      kind: "render",
      status: "done",
      mp4: result.mp4,
      timeline: result.timeline,
    },
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${apiBase}/threads/${encodeURIComponent(job.thread_id)}/render/callback`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-worker-token": callbackToken },
        body,
      });
      if (response.ok) return true;
      console.error(`[worker] callback ${job.id} HTTP ${response.status}`);
    } catch (error) {
      console.error(`[worker] callback ${job.id} 失败：${error instanceof Error ? error.message : String(error)}`);
    }
    await sleep(500 * 2 ** attempt);
  }
  return false;
}

async function main(): Promise<void> {
  const store = openJobStore();
  const recovered = store.recoverInterrupted();
  if (recovered > 0) console.log(`[worker] 恢复 ${recovered} 条中断 job`);

  let stopping = false;
  const stop = () => {
    stopping = true;
    console.log("[worker] 收到退出信号，当前 job 结束后退出");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.log(`[worker] 启动 · db ready · api=${apiBase}`);

  while (!stopping) {
    const unnotified = store.doneUnnotified(3);
    for (const job of unnotified) {
      const ok = await notify(job);
      if (ok) {
        store.markNotified(job.id);
        console.log(`[worker] callback 已送达 ${job.id}`);
      } else {
        store.scheduleNotify(job.id, Date.now() + 10_000);
      }
    }

    const job = store.claimNext();
    if (!job) {
      await sleep(pollMs);
      continue;
    }

    console.log(`[worker] claim ${job.id} thread=${job.thread_id} attempt=${job.attempt}/${job.max_attempts}`);
    const { code, timedOut } = await runChild(job);

    if (timedOut) {
      const updated = store.fail(job.id, `渲染超时（${job.timeout_ms ?? defaultTimeoutMs}ms）`);
      console.error(`[worker] ${job.id} 超时 → ${updated?.status} (attempt ${updated?.attempt})`);
      continue;
    }
    if (code !== 0) {
      const updated = store.fail(job.id, `渲染子进程退出码 ${code}`);
      console.error(`[worker] ${job.id} 失败 → ${updated?.status} (attempt ${updated?.attempt})`);
      continue;
    }

    const done = store.get(job.id);
    if (done?.status !== "done") {
      const updated = store.fail(job.id, `渲染子进程未写回结果（status=${done?.status ?? "missing"}）`);
      console.error(`[worker] ${job.id} 无结果 → ${updated?.status}`);
      continue;
    }
    console.log(`[worker] 渲染完成 ${job.id}`);
  }

  store.close();
}

await main();
