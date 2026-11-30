/**
 * Golden set 加载与结构校验。
 *
 * 固定 20 条 / 四领域各 5 条 / id 唯一。任何一条不合 schema 直接拒绝运行，
 * 避免「少跑一条也能绿」。
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOMAINS, GoldenCaseSchema, humanTotal, type Domain, type GoldenCase } from "./types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(here, "..");
export const CASES_DIR = path.join(PACKAGE_ROOT, "cases");

export interface GoldenSet {
  cases: GoldenCase[];
  byId: Map<string, GoldenCase>;
  /** 集合内容哈希：报告里记录，防止「偷偷改 golden set 让门禁变绿」。 */
  hash: string;
}

export const EXPECTED_CASES = 20;
export const EXPECTED_PER_DOMAIN = 5;

export function loadGoldenSet(dir: string = CASES_DIR): GoldenSet {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  if (files.length === 0) throw new Error(`golden set 为空：${dir}`);

  const cases: GoldenCase[] = [];
  const byId = new Map<string, GoldenCase>();

  for (const file of files) {
    const raw = readFileSync(path.join(dir, file), "utf8");
    const parsed = GoldenCaseSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`golden case 校验失败 ${file} -> ${detail}`);
    }
    const value = parsed.data;
    if (path.basename(file, ".json") !== value.id) {
      throw new Error(`文件名必须等于 case.id：${file} vs ${value.id}`);
    }
    if (byId.has(value.id)) throw new Error(`case.id 重复：${value.id}`);
    byId.set(value.id, value);
    cases.push(value);
  }

  assertShape(cases);
  const hash = createHash("sha256")
    .update(JSON.stringify(cases.map((item) => [item.id, item.expect, item.human.scores, item.input])))
    .digest("hex")
    .slice(0, 16);

  return { cases: sortCases(cases), byId, hash };
}

function assertShape(cases: readonly GoldenCase[]): void {
  if (cases.length !== EXPECTED_CASES) {
    throw new Error(`golden set 必须正好 ${EXPECTED_CASES} 条，当前 ${cases.length} 条`);
  }
  for (const domain of DOMAINS) {
    const count = cases.filter((item) => item.domain === domain).length;
    if (count !== EXPECTED_PER_DOMAIN) {
      throw new Error(`领域 ${domain} 必须 ${EXPECTED_PER_DOMAIN} 条，当前 ${count} 条`);
    }
  }
}

const DOMAIN_ORDER = new Map<Domain, number>(DOMAINS.map((domain, index) => [domain, index]));

function sortCases(cases: readonly GoldenCase[]): GoldenCase[] {
  return [...cases].sort((left, right) => {
    const domain = (DOMAIN_ORDER.get(left.domain) ?? 0) - (DOMAIN_ORDER.get(right.domain) ?? 0);
    return domain !== 0 ? domain : left.id.localeCompare(right.id);
  });
}

/** 报告用：人工参考分（只读，运行期不允许写回）。 */
export function humanMedian(cases: readonly GoldenCase[]): number {
  const totals = cases.map((item) => humanTotal(item.human)).sort((left, right) => left - right);
  if (totals.length === 0) return 0;
  const mid = Math.floor(totals.length / 2);
  return totals.length % 2 === 1 ? totals[mid]! : (totals[mid - 1]! + totals[mid]!) / 2;
}

export function humanTopShare(cases: readonly GoldenCase[], threshold = 26): number {
  if (cases.length === 0) return 0;
  return cases.filter((item) => humanTotal(item.human) >= threshold).length / cases.length;
}
