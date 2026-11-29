/**
 * 打印 fixtures 体检报告：合法样本的 hash、坏样本命中的错误（code + jsonPath）。
 *
 * 运行：pnpm --filter @video/spec fixtures:report
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalJson, contentHash, parseSpec, safeParseSpec, summarizeSpec } from "../src/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}

/** 递归反转对象键序，模拟「同一份 spec 被不同序列化器写过」。 */
function reverseKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => reverseKeys(item)) as unknown as T;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const reversed: Record<string, unknown> = {};
    for (const key of Object.keys(record).reverse()) reversed[key] = reverseKeys(record[key]);
    return reversed as T;
  }
  return value;
}

const validDir = resolve(root, "fixtures", "valid");
const invalidDir = resolve(root, "fixtures", "invalid");

process.stdout.write("== 合法样本 ==\n");
for (const file of readdirSync(validDir).filter((name) => name.endsWith(".json")).sort()) {
  const raw = readJson(resolve(validDir, file));
  const spec = parseSpec(raw);
  const summary = summarizeSpec(spec);
  const hash = contentHash(spec);
  const reordered = contentHash(reverseKeys(spec));
  process.stdout.write(
    [
      file,
      `  ${summary.chapters} 章 / ${summary.segments} 段 / ${summary.words} 字 / ${summary.shots} 镜`,
      `  ${summary.durationMs}ms / ${summary.totalFrames} 帧`,
      `  hash          = ${hash}`,
      `  键序反转 hash = ${reordered}  ${hash === reordered ? "（相同 ✓）" : "（不同 ✗）"}`,
      `  canonical 字节 = ${canonicalJson(spec).length}`,
      "",
    ].join("\n"),
  );
}

process.stdout.write("== 坏样本 ==\n");
for (const file of readdirSync(invalidDir).filter((name) => name.endsWith(".json")).sort()) {
  const result = safeParseSpec(readJson(resolve(invalidDir, file)));
  if (result.success) {
    process.stdout.write(`${file}: 竟然通过了 ✗\n`);
    continue;
  }
  process.stdout.write(`${file}: ${result.error.issues.length} 条错误\n`);
  for (const issue of result.error.issues) {
    process.stdout.write(
      `  [恒等式 ${issue.identity ?? "-"}] ${issue.code}\n    ${issue.jsonPath}\n    ${issue.message}\n`,
    );
  }
  process.stdout.write("\n");
}
