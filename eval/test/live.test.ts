import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadGoldenSet } from "../src/cases.js";
import { resolveProducer } from "../src/producer/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");

/**
 * live producer 没接入时，评测必须**显式失败**，不能：
 * - 静默回退到 offline-stub 还输出 100%
 * - 把 stub 的契约通过率当成模型质量
 */
test("--producer=live 未接入时显式失败（不静默回退 stub）", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "eval-live-"));
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      "--producer=live",
      "--render=off",
      "--quiet",
      `--out=${path.join(dir, "out")}`,
      `--baseline=${path.join(dir, "baseline.json")}`,
    ],
    { cwd: evalRoot, encoding: "utf8", timeout: 180_000 },
  );

  assert.equal(result.status, 1, result.stderr);
  const stderr = result.stderr ?? "";
  assert.match(stderr, /producer=live 尚未接入/u);
  assert.match(stderr, /不代表模型质量/u);
  assert.ok(!/门禁: 通过/u.test(result.stdout ?? ""), "live 未接入时不得输出通过报告");
});

test("golden set 不因 producer 选择而变形（live 未接入不影响只读数据）", () => {
  const golden = loadGoldenSet();
  assert.equal(golden.cases.length, 20);
});

test("producer 开关：默认 stub，live 在 ready() 就失败，未知名字直接拒", async () => {
  const stub = resolveProducer("stub");
  assert.equal(stub.name, "stub");
  assert.doesNotThrow(() => stub.ready());

  const live = resolveProducer("live");
  assert.equal(live.name, "live");
  assert.throws(() => live.ready(), /producer=live 尚未接入/u);
  assert.throws(() => live.ready(), /不代表模型质量/u);

  const golden = loadGoldenSet();
  await assert.rejects(live.produce(golden.cases[0]!), /producer=live 尚未接入/u);
  assert.throws(() => resolveProducer("draft"), /只接受 stub \| live/u);
});
