import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

function treeSignature(dir: string): string {
  const hash = createHash("sha256");
  for (const file of listFiles(dir).sort()) {
    const stat = statSync(file);
    hash.update(path.relative(dir, file));
    hash.update(`${stat.size}:${stat.mtimeMs}`);
    hash.update(readFileSync(file));
  }
  return hash.digest("hex");
}

test("评测源码不引用 packages/spec/fixtures（与 fixture 解耦）", () => {
  const offenders: string[] = [];
  for (const file of listFiles(path.join(evalRoot, "src"))) {
    if (!file.endsWith(".ts")) continue;
    const text = readFileSync(file, "utf8");
    if (/spec[\\/]fixtures|fixtures[\\/](valid|invalid)|@video\/spec\/fixtures/.test(text)) {
      offenders.push(path.relative(evalRoot, file));
    }
  }
  assert.deepEqual(offenders, []);
});

test("golden case 不含 fixture 路径或文件引用", () => {
  for (const file of listFiles(path.join(evalRoot, "cases"))) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/fixture/i.test(text), `${path.basename(file)} 含 fixture 引用`);
  }
});

test("跑评测不会改 golden set / 人工分（分数只读）", () => {
  const casesDir = path.join(evalRoot, "cases");
  const before = treeSignature(casesDir);
  const dir = mkdtempSync(path.join(os.tmpdir(), "eval-integrity-"));
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      "--render=off",
      "--quiet",
      `--out=${path.join(dir, "out")}`,
      `--baseline=${path.join(dir, "baseline.json")}`,
    ],
    { cwd: evalRoot, encoding: "utf8", timeout: 180_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  const after = treeSignature(casesDir);
  assert.equal(after, before, "cases/ 被运行期改写了");
});

test("golden set 的输入/预期/人工分可哈希，报告可复现", () => {
  const first = treeSignature(path.join(evalRoot, "cases"));
  const second = treeSignature(path.join(evalRoot, "cases"));
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
});
