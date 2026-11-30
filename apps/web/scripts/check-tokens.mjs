#!/usr/bin/env node
/**
 * 令牌守卫：
 *  - 除 src/styles/tokens.css 外，CSS 里不许出现颜色字面量（hex / rgb / rgba）
 *  - 除 tokens.css 外，CSS 里 font-size 不许写死 px
 *  - TSX/TS 里不许写 hex 颜色；颜色只能来自 spec 数据或 var(--*)
 *
 * 例外：src/lib/api/fixtures.ts 里的 hex 是 brand kit 内容数据（theme.palette）。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const SRC = join(ROOT, "src");
const ALLOW_HEX = new Set(["src/lib/api/fixtures.ts"]);

const HEX = /#[0-9a-fA-F]{3,8}\b/g;
const RGB_LITERAL = /\brgba?\(\s*\d/g;
const FONT_PX = /font-size\s*:\s*\d+(\.\d+)?px/g;
const INLINE_FONT_PX = /fontSize\s*:\s*["']?\d+(\.\d+)?px/g;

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
  const rel = relative(ROOT, file).split(sep).join("/");
  const isCss = file.endsWith(".css");
  const isCode = file.endsWith(".ts") || file.endsWith(".tsx");
  if (!isCss && !isCode) continue;

  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (isCss && rel.endsWith("styles/tokens.css")) return;
    if (ALLOW_HEX.has(rel)) return;

    const hits = [];
    if (!ALLOW_HEX.has(rel) && HEX.test(line)) hits.push("颜色字面量（用 var(--*)）");
    if (RGB_LITERAL.test(line)) hits.push("rgb/rgba 字面量（用 color-mix）");
    if (isCss && FONT_PX.test(line)) hits.push("font-size 写死 px（用 var(--fs-*)）");
    if (isCode && INLINE_FONT_PX.test(line)) hits.push("内联 fontSize 写死 px（用 var(--fs-*)）");
    if (hits.length > 0) violations.push(`${rel}:${index + 1}  ${hits.join(" · ")}  →  ${line.trim().slice(0, 96)}`);
  });
}

if (violations.length > 0) {
  console.error(`✗ 令牌检查失败：${violations.length} 处`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}

console.log("✓ 令牌检查通过：颜色只在 tokens.css / 品牌数据里，字号全部走 --fs-*");
