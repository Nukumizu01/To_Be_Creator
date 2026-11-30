/**
 * 并发扣费 worker：由 test/ledger-concurrency.test.ts 以子进程方式拉起。
 *
 * 用子进程而不是 Promise.all，是因为 node:sqlite 是同步 API：同进程内的
 * "并发"其实不会交错，测不出真实争锁。4 个进程才是真的 4 个连接抢写锁。
 *
 * 用法：node --import tsx test/workers/charge-worker.ts <db> <userId> <mode> <count> <start> <cost>
 *   mode = distinct | same
 * 输出：最后一行 `RESULT {json}`
 */
import { InsufficientCreditsError, Ledger } from "../../src/credits/ledger.js";
import { openDatabase } from "../../src/db/open.js";

const [dbFile, userId, mode, countArg, startArg, cost] = process.argv.slice(2);

if (!dbFile || !userId || !mode || !countArg || !startArg || !cost) {
  process.stderr.write("缺少参数\n");
  process.exit(2);
}

const count = Number(countArg);
const start = Number(startArg);

const db = openDatabase({ file: dbFile });
const ledger = new Ledger(db);

let charged = 0;
let insufficient = 0;
let duplicate = 0;
let other = 0;
let mismatch = 0;
const eventIds = new Set<string>();
const errors: string[] = [];

for (let i = 0; i < count; i += 1) {
  const callId = mode === "same" ? "shared-call" : `call-${start + i}`;
  try {
    const result = ledger.chargeOnce(callId, { in: 100, out: 50 }, cost, {
      userId,
      node: "script",
      projectId: "p-concurrency",
    });
    if (result.status === "charged") charged += 1;
    else duplicate += 1;
    if (result.mismatch) mismatch += 1;
    eventIds.add(result.eventId);
  } catch (error) {
    if (error instanceof InsufficientCreditsError) insufficient += 1;
    else {
      other += 1;
      errors.push((error as Error).message);
    }
  }
}

db.close();

process.stdout.write(
  `RESULT ${JSON.stringify({
    charged,
    insufficient,
    duplicate,
    other,
    mismatch,
    events: [...eventIds],
    errors: errors.slice(0, 3),
  })}\n`,
);
