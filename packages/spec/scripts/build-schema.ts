/**
 * 导出 JSON Schema 到 dist/spec.schema.json。
 *
 * 运行：pnpm --filter @video/spec build:schema
 * 落盘前会先跑一遍 fixtures：schema 导出成功 ≠ 契约能跑，两个门一起过才算数。
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { JSON_SCHEMA_ID, buildJsonSchema } from "../src/json-schema.js";
import { safeParseSpec } from "../src/parse.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const validDir = resolve(root, "fixtures", "valid");
const distDir = resolve(root, "dist");

const schema = buildJsonSchema();
const schemaJson = `${JSON.stringify(schema, null, 2)}\n`;

let validCount = 0;
for (const file of readdirSync(validDir).filter((name) => name.endsWith(".json")).sort()) {
  const spec: unknown = JSON.parse(readFileSync(resolve(validDir, file), "utf8"));
  const result = safeParseSpec(spec);
  if (!result.success) {
    process.stderr.write(`[spec] fixture 不合法：${file}\n${result.error.message}\n`);
    process.exit(1);
  }
  validCount += 1;
}

mkdirSync(distDir, { recursive: true });
const outFile = resolve(distDir, "spec.schema.json");
writeFileSync(outFile, schemaJson, "utf8");

process.stdout.write(
  `[spec] ${validCount} 个合法 fixture 通过；JSON Schema → ${outFile}\n[spec] $id = ${JSON_SCHEMA_ID}\n`,
);
