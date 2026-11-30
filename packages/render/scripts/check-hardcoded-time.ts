/**
 * 静态检查：渲染源码里不许出现写死的时间 / 非确定性来源。
 *
 * 扫描范围是「会进入浏览器 bundle 的源码」：
 *   src/components, src/recipes, src/compositions, src/text, src/anim.ts, src/theme.ts
 * 只允许帧号与相对比例；毫秒、秒、CSS 动画、Date.now、Math.random 一律拦下。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targets = [
  "src/components",
  "src/recipes",
  "src/compositions",
  "src/text",
  "src/anim.ts",
  "src/theme.ts",
];

const RULES: Array<{ id: string; pattern: RegExp; hint: string }> = [
  { id: "date-now", pattern: /\bDate\.now\b/, hint: "用 useCurrentFrame()" },
  { id: "math-random", pattern: /\bMath\.random\b/, hint: "用确定性帧函数" },
  { id: "set-timeout", pattern: /\bsetTimeout\b/, hint: "用帧驱动的 interpolate" },
  { id: "set-interval", pattern: /\bsetInterval\b/, hint: "用帧驱动的 interpolate" },
  { id: "raf", pattern: /\brequestAnimationFrame\b/, hint: "用帧驱动的 interpolate" },
  { id: "css-animation", pattern: /\b(animation|transition)\s*:/, hint: "禁止 CSS 动画，用帧计算" },
  { id: "second-literal", pattern: /["'`][^"'`]*\b\d+(?:\.\d+)?\s*(?:ms|s)\b[^"'`]*["'`]/, hint: "时间必须是帧数或帧比例" },
];

/** 去掉注释后再匹配，避免文档里写「禁止 Date.now」反而被自己拦下。 */
function stripComments(source: string): string {
  let result = "";
  let inBlock = false;
  let inLine = false;
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        result += ch;
      } else {
        result += " ";
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        result += "  ";
        i += 1;
      } else {
        result += ch === "\n" ? "\n" : " ";
      }
      continue;
    }
    if (quote) {
      result += ch;
      if (ch === "\\") {
        result += next ?? "";
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      result += "  ";
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      result += "  ";
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    result += ch;
  }
  return result;
}

function walk(target: string): string[] {
  const full = path.join(root, target);
  if (statSync(full).isFile()) return [full];
  const out: string[] = [];
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...walk(path.relative(root, path.join(full, entry.name))));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path.join(full, entry.name));
  }
  return out;
}

const files = targets.flatMap(walk);
const findings: Array<{ file: string; line: number; rule: string; hint: string; text: string }> = [];

for (const file of files) {
  const source = stripComments(readFileSync(file, "utf8")).split(/\r?\n/);
  source.forEach((text, index) => {
    for (const rule of RULES) {
      if (rule.pattern.test(text)) {
        findings.push({
          file: path.relative(root, file),
          line: index + 1,
          rule: rule.id,
          hint: rule.hint,
          text: text.trim(),
        });
      }
    }
  });
}

if (findings.length > 0) {
  console.log(`FAIL · ${findings.length} 处写死时间/非确定性来源：`);
  for (const finding of findings) {
    console.log(`  ${finding.file}:${finding.line} [${finding.rule}] ${finding.text}`);
    console.log(`    → ${finding.hint}`);
  }
  process.exitCode = 1;
} else {
  console.log(`PASS · 扫描 ${files.length} 个文件，0 处写死时间/非确定性来源`);
}
