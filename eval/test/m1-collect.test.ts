import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectM1 } from "../src/m1/collect.js";
import { loadM1Inputs, M1InputError } from "../src/m1/inputs.js";
import type { M1Metrics } from "../src/m1/types.js";
import {
  buildM1Spec,
  buildStoryboard,
  buildVerifyReport,
  writeInputDir,
} from "./m1-fixtures.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");
const spec = buildM1Spec();

function emptyDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "m1-collect-"));
}

function inputDir(caseId = "m1-01"): string {
  const dir = path.join(emptyDir(), caseId);
  mkdirSync(dir, { recursive: true });
  writeInputDir(dir, spec);
  return dir;
}

function throwsInputError(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof M1InputError, `期望 M1InputError，收到 ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("缺全部输入：显式 M1_INPUT_MISSING，不补默认值", () => {
  throwsInputError(() => loadM1Inputs(emptyDir()), "M1_INPUT_MISSING");
});

test("缺一份输入（storyboard.json）：报出具体文件名", () => {
  const dir = emptyDir();
  writeFileSync(path.join(dir, "spec.json"), `${JSON.stringify(spec)}\n`, "utf8");
  assert.throws(
    () => loadM1Inputs(dir),
    (error: unknown) => {
      assert.ok(error instanceof M1InputError);
      assert.equal(error.code, "M1_INPUT_MISSING");
      assert.match(error.message, /storyboard\.json/u);
      return true;
    },
  );
});

test("trace 坏行：带行号失败，不跳过", () => {
  const dir = inputDir();
  writeFileSync(
    path.join(dir, "trace.jsonl"),
    '{"runId":"run_fixture","tool":"beats.write","result":"ok","cost":{"llmCalls":0,"llmTokens":0,"gpuSeconds":0,"ttsSeconds":0,"frames":0,"wallMs":0}}\n{"tool":\n',
    "utf8",
  );
  throwsInputError(() => loadM1Inputs(dir), "M1_TRACE_INVALID");
});

test("storyboard 与 verify 报告过期：propsHash 不一致直接拒绝", () => {
  const dir = emptyDir();
  const storyboard = buildStoryboard(spec);
  const verify = buildVerifyReport(spec, storyboard);
  const stale = {
    ...verify,
    evidence: { ...verify.evidence, manifestPropsHash: "stale-props-hash" },
  };
  writeInputDir(dir, spec, { storyboard, verifyStills: stale });
  throwsInputError(() => loadM1Inputs(dir), "M1_INPUT_STALE");
});

test("trace 含多个 runId：拒绝混算", () => {
  const dir = inputDir();
  const lines = readFileSync(path.join(dir, "trace.jsonl"), "utf8")
    .split(/\r?\n/u)
    .filter(Boolean);
  const first = JSON.parse(lines[0]!) as Record<string, unknown>;
  lines.push(JSON.stringify({ ...first, runId: "run_other" }));
  writeFileSync(path.join(dir, "trace.jsonl"), `${lines.join("\n")}\n`, "utf8");
  throwsInputError(() => loadM1Inputs(dir), "M1_TRACE_MULTI_RUN");
});

test("合法输入：输出 metrics.json + report.md，且验收通过", () => {
  const dir = inputDir();
  const outDir = path.join(emptyDir(), "out");
  const result = collectM1({
    inputDir: dir,
    outDir,
    generatedAt: "2026-12-05T00:00:00.000Z",
  });

  assert.equal(result.caseId, "m1-01");
  assert.equal(result.metrics.acceptance.ok, true, JSON.stringify(result.metrics.acceptance.checks.filter((c) => !c.ok)));
  assert.ok(existsSync(result.metricsFile));
  assert.ok(existsSync(result.reportFile));

  const written = JSON.parse(readFileSync(result.metricsFile, "utf8")) as M1Metrics;
  assert.equal(written.caseId, "m1-01");
  assert.equal(written.generatedAt, "2026-12-05T00:00:00.000Z");
  assert.equal(written.inputs.length, 4);
  assert.deepEqual(
    written.inputs.map((file) => file.name),
    ["spec.json", "storyboard.json", "verify-stills.json", "trace.jsonl"],
  );
  assert.match(written.inputs[0]!.sha256, /^[a-f0-9]{64}$/u);

  const markdown = readFileSync(result.reportFile, "utf8");
  assert.match(markdown, /# M1 指标报告/u);
  assert.match(markdown, /纯文字镜头/u);
  assert.match(markdown, /M1 实测后校准/u);
});

test("CLI：缺输入时退出码 1 且打印错误码", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/m1-collect.ts", `--input=${emptyDir()}`, "--case=m1-01", "--quiet"],
    { cwd: evalRoot, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /M1_INPUT_MISSING/u);
});
