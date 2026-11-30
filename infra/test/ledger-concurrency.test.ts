import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { balanceOf, fileDb, usageCount } from "./helpers.js";
import { openDatabase } from "../src/db/open.js";
import { UserRepo } from "../src/db/repos/users.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, "workers", "charge-worker.ts");
const WORKSPACE = join(HERE, "..");

interface WorkerResult {
  charged: number;
  insufficient: number;
  duplicate: number;
  other: number;
  mismatch: number;
  events: string[];
  errors: string[];
}

function runWorker(
  dbFile: string,
  userId: string,
  mode: "distinct" | "same",
  count: number,
  start: number,
  cost: string,
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", WORKER, dbFile, userId, mode, String(count), String(start), cost],
      { cwd: WORKSPACE, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`worker 超时\nstdout=${stdout}\nstderr=${stderr}`));
    }, 120_000);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = stdout
        .split(/\r?\n/)
        .reverse()
        .find((candidate) => candidate.startsWith("RESULT "));
      if (!line) {
        reject(new Error(`worker 退出码 ${String(code)}，没有 RESULT\nstdout=${stdout}\nstderr=${stderr}`));
        return;
      }
      resolve(JSON.parse(line.slice("RESULT ".length)) as WorkerResult);
    });
  });
}

test("100 并发扣费（4 进程 × 25）：无负余额、无重复扣、恰好扣满可用次数", async () => {
  const { db, file } = fileDb();
  const user = new UserRepo(db).create({ email: "concurrency@example.com" });
  // 只够 60 次 × 0.01 积分（100 微积分），第 61 次起必须被拒
  db.prepare("UPDATE credits SET balance_micro = 6000 WHERE user_id = ?").run(user.id);
  db.close();

  // 4 个进程各 25 次，不同 callId —— 共 100 次真实并发
  const workers = await Promise.all([
    runWorker(file, user.id, "distinct", 25, 0, "0.01"),
    runWorker(file, user.id, "distinct", 25, 25, "0.01"),
    runWorker(file, user.id, "distinct", 25, 50, "0.01"),
    runWorker(file, user.id, "distinct", 25, 75, "0.01"),
  ]);

  const sum = (pick: (result: WorkerResult) => number) =>
    workers.reduce((total, result) => total + pick(result), 0);

  assert.equal(sum((r) => r.other), 0, `不应有非余额类错误: ${JSON.stringify(workers)}`);
  assert.equal(sum((r) => r.mismatch), 0);
  assert.equal(sum((r) => r.charged) + sum((r) => r.insufficient), 100);
  assert.equal(sum((r) => r.charged), 60, "余额只够 60 次");
  assert.equal(sum((r) => r.insufficient), 40);
  assert.equal(sum((r) => r.duplicate), 0);
  assert.equal(new Set(workers.flatMap((r) => r.events)).size, 60, "60 条事件、无重复 eventId");

  const verify = openDatabase({ file });
  assert.equal(balanceOf(verify, user.id), 0, "余额必须恰好扣到 0，不能为负");
  assert.equal(usageCount(verify, user.id, "llm"), 60);
  const sumCharged = verify
    .prepare("SELECT COALESCE(SUM(-credits_micro), 0) AS total FROM usage_events WHERE user_id = ?")
    .get(user.id) as { total: number };
  assert.equal(sumCharged.total, 6000);
  verify.close();
});

test("100 并发同一 callId：只扣 1 次、只落 1 条事件", async () => {
  const { db, file } = fileDb();
  const user = new UserRepo(db).create({ email: "idempotent@example.com" });
  db.prepare("UPDATE credits SET balance_micro = 100000 WHERE user_id = ?").run(user.id);
  db.close();

  const workers = await Promise.all([
    runWorker(file, user.id, "same", 25, 0, "0.01"),
    runWorker(file, user.id, "same", 25, 0, "0.01"),
    runWorker(file, user.id, "same", 25, 0, "0.01"),
    runWorker(file, user.id, "same", 25, 0, "0.01"),
  ]);

  const charged = workers.reduce((total, result) => total + result.charged, 0);
  const duplicates = workers.reduce((total, result) => total + result.duplicate, 0);
  const other = workers.reduce((total, result) => total + result.other, 0);

  assert.equal(other, 0);
  assert.equal(charged, 1, "并发下只能有一个赢家");
  assert.equal(duplicates, 99);
  assert.equal(new Set(workers.flatMap((r) => r.events)).size, 1);

  const verify = openDatabase({ file });
  assert.equal(balanceOf(verify, user.id), 100_000 - 100);
  assert.equal(usageCount(verify, user.id, "llm"), 1);
  verify.close();
});
