#!/usr/bin/env node
/**
 * 文案守卫：用户可见的中文串里不允许出现内部节点名。
 *
 * 只检查含中日韩字符的字符串字面量（模板串也检查），所以变量名/类型名不会误报。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const SRC = join(ROOT, "src");

const BANNED = [
  "intake",
  "confirmBrief",
  "confirmOutline",
  "awaitRender",
  "writeOutline",
  "writeScript",
  "split",
  "synth",
  "concat",
  "align",
  "resolve",
  "validate",
  "critique",
  "节点",
];

const CJK = /[\u4e00-\u9fff]/;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const violations = [];

for (const file of walk(SRC)) {
  if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
  const rel = relative(ROOT, file).split(sep).join("/");
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    const literals = line.match(/'[^']*'|"[^"]*"|`[^`]*`/g) ?? [];
    for (const literal of literals) {
      if (!CJK.test(literal)) continue;
      for (const word of BANNED) {
        if (literal.includes(word)) {
          violations.push(`${rel}:${index + 1}  含「${word}」  →  ${line.trim().slice(0, 100)}`);
        }
      }
    }
  });
}

if (violations.length > 0) {
  console.error(`✗ 文案检查失败：${violations.length} 处出现内部节点名`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}

console.log("✓ 文案检查通过：用户可见文案不含内部节点名");
