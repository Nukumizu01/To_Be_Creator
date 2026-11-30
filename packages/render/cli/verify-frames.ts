import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertPhysicalProps } from "../src/props";
import { ensureBundle } from "../src/pipeline/bundle";
import { compareFrames, frameDigest } from "../src/pipeline/frames";
import { runProject } from "../src/pipeline/run";
import { asString, parseArgs } from "./args";

/**
 * 复现性验收：同一份 props 再渲一遍，逐帧比对。
 *
 *   pnpm --filter @video/render verify:frames
 *   pnpm --filter @video/render verify:frames -- --ratio 9x16
 *
 * 比对的是 PNG 解码后的逐帧字节（无损），不是 mp4 容器哈希
 * （容器里可能有写入时间，不能证明像素一致）。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();
const demoRoot = path.resolve(root, asString(args.demo, path.join("out", "demo")));
const ratioArg = asString(args.ratio, "both");
const ratios = ratioArg === "both" ? ["9x16", "16x9"] : [ratioArg];

const proof: Record<string, unknown> = {};
let allEqual = true;

for (const ratio of ratios) {
  const runDir = path.join(demoRoot, ratio);
  const propsFile = path.join(runDir, "props.json");
  if (!existsSync(propsFile)) {
    console.log(`跳过 ${ratio}：没有 ${path.relative(root, propsFile)}（先跑 demo）`);
    continue;
  }

  const props = assertPhysicalProps(JSON.parse(readFileSync(propsFile, "utf8")));
  const baseline = path.join(runDir, `demo-${ratio}-final.mp4`);
  if (!existsSync(baseline)) throw new Error(`没有基准成片：${baseline}`);

  const verifyDir = path.join(root, "out", "verify", ratio);
  mkdirSync(verifyDir, { recursive: true });
  console.log(`\n[${ratio}] 重渲 ${props.durationInFrames} 帧…`);
  const started = Date.now();
  const publicDir = path.join(root, "public");
  const bundleResult = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    publicDir,
  });
  const rerun = await runProject({
    name: `verify-${ratio}`,
    chapters: [props],
    outDir: verifyDir,
    cacheDir: path.join(root, "out", ".cache"),
    publicDir,
    force: true,
    screenshots: [],
  });
  const rerenderMs = Date.now() - started;

  const a = await frameDigest(baseline);
  const b = await frameDigest(rerun.finalFile);
  const comparison = compareFrames(a, b);
  allEqual &&= comparison.equal;

  console.log(
    `[${ratio}] 帧数 ${a.frames} / ${b.frames} · 一致 ${comparison.equalFrames} · 首个不一致 ${
      comparison.firstMismatch === null ? "无" : comparison.firstMismatch
    } · 重渲 ${(rerenderMs / 1000).toFixed(1)}s`,
  );
  console.log(`[${ratio}] digest A ${a.digest}`);
  console.log(`[${ratio}] digest B ${b.digest}`);

  proof[ratio] = {
    baseline: path.relative(root, baseline),
    rerendered: path.relative(root, rerun.finalFile),
    bundleCached: bundleResult.cached,
    rerenderMs,
    frames: a.frames,
    equalFrames: comparison.equalFrames,
    equal: comparison.equal,
    digestA: a.digest,
    digestB: b.digest,
    firstMismatch: comparison.firstMismatch,
  };
}

mkdirSync(path.join(root, "out"), { recursive: true });
const proofFile = path.join(root, "out", "frame-proof.json");
writeFileSync(proofFile, `${JSON.stringify({ allEqual, ratios: proof }, null, 2)}\n`, "utf8");
console.log(`\n${allEqual ? "PASS" : "FAIL"} · ${path.relative(root, proofFile)}`);

if (!allEqual) process.exitCode = 1;
