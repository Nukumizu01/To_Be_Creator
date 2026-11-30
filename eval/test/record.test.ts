import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Metrics } from "../src/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");

const metrics: Metrics = {
  passRate: 1,
  passed: 20,
  total: 20,
  humanMedian: 23.5,
  humanTopShare: 0.25,
  previewMs: { samples: 4, p50: 4000, p90: 5000, max: 6000 },
  renderMs: { samples: 4, p50: 8000, p90: 9000, max: 10000 },
  consistency: { framesCompared: 20, framesMatched: 20, ratio: 1, shotKeysStable: true, mp4FramesEqual: true },
  tokens: { in: 0, out: 0 },
  credits: 0,
  elapsedMs: 1000,
};

function liveBaselineFile(dir: string): string {
  const file = path.join(dir, "baseline", "report.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        generatedAt: "2026-12-01T00:00:00.000Z",
        environment: { node: "v22", platform: "test", cpus: 1, producer: "live@1", producerKind: "live" },
        producerSplitDate: "2026-12-01",
        renderedCases: ["tech-01"],
        cases: [],
        metrics,
        thresholds: {},
        gate: { ok: true, checks: [], failures: [] },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return file;
}

function runRecord(dir: string, extra: string[] = []) {
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      "--record",
      "--render=off",
      "--quiet",
      `--out=${path.join(dir, "out")}`,
      `--baseline=${path.join(dir, "baseline", "report.json")}`,
      ...extra,
    ],
    { cwd: evalRoot, encoding: "utf8", timeout: 180_000 },
  );
}

test("stub 覆盖 live 基线：无 --accept-producer-switch 时拒绝且不改文件", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "eval-record-"));
  const file = liveBaselineFile(dir);
  const before = readFileSync(file, "utf8");

  const result = runRecord(dir);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr ?? "", /拒绝覆盖不同 producer 的基线/u);
  assert.match(result.stderr ?? "", /git tag baseline-live-2026-12-01/u);
  assert.equal(readFileSync(file, "utf8"), before, "拒绝时不得改写基线");
  assert.ok(!existsSync(path.join(dir, "baseline", "archive")), "拒绝时不得归档");
});

test("带 --accept-producer-switch 时先归档旧基线，再写新基线", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "eval-record-"));
  const file = liveBaselineFile(dir);

  const result = runRecord(dir, ["--accept-producer-switch", "--split-date=2026-12-02"]);
  assert.equal(result.status, 0, result.stderr);

  const archive = path.join(dir, "baseline", "archive", "live-2026-12-01.json");
  assert.ok(existsSync(archive), "旧基线必须归档");
  const archived = JSON.parse(readFileSync(archive, "utf8")) as { environment: { producerKind: string } };
  assert.equal(archived.environment.producerKind, "live");

  const current = JSON.parse(readFileSync(file, "utf8")) as {
    environment: { producerKind: string };
    producerSplitDate: string;
  };
  assert.equal(current.environment.producerKind, "stub");
  assert.equal(current.producerSplitDate, "2026-12-02");
});
