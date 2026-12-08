/**
 * 段尾停顿表（design §6.1 / T1 §二）。
 *
 * 两条不可破坏的性质：
 * 1. 表是**唯一**节奏控制点：改节奏只改这里，不动模型、不动切句。
 * 2. 表带版本；缓存键同时吃 `PAUSE_TABLE_VERSION` 和表内容的哈希，
 *    所以**改表即失效**，不存在“表变了但缓存还命中”的窗口。
 *
 * 时间仍然只走整数采样点：毫秒 × 采样率经 `roundDiv` 落成整数，
 * 绝不把采样点除以采样率去做浮点秒累加。
 */

import { contentHash, roundDiv, type PauseKind } from "@video/spec";

/** 只有当表结构本身需要升级时才动它；改数值用不着升版本（内容哈希会兜住）。 */
export const PAUSE_TABLE_VERSION = "pause-table.v1";

export type PauseTable = Readonly<Record<PauseKind, number>>;

/**
 * 段尾静音毫秒。
 * `none` 是「超 32 字强制断」这类没有标点的断点，必须为 0：
 * 话还在继续，只是换了一个合成请求。
 *
 * 注意：切句器对 >32 字的句内软切（在 `，、：；` 处断开）**不额外加静音**，
 * 因为模型已经在标点处停过；表里的 `，、：；` 值只保留给手工/旧调用。
 */
export const PAUSE_TABLE: PauseTable = Object.freeze({
  "。": 600,
  "！": 600,
  "？": 450,
  "；": 350,
  "：": 200,
  "，": 180,
  "、": 150,
  none: 0,
});

/** 会产生停顿的标点（`none` 不是标点）。 */
export const PAUSE_PUNCTUATIONS = Object.freeze(["。", "！", "？", "；", "：", "，", "、"] as const);

const PAUSE_KINDS: ReadonlySet<string> = new Set(Object.keys(PAUSE_TABLE));

export function isPauseKind(value: unknown): value is PauseKind {
  return typeof value === "string" && PAUSE_KINDS.has(value);
}

function assertPauseKind(kind: PauseKind): void {
  if (!isPauseKind(kind)) {
    throw new RangeError(`未知的 pauseKind：${String(kind)}`);
  }
}

/** 标点 → 段尾静音毫秒（整数）。 */
export function pauseMsFor(kind: PauseKind, table: PauseTable = PAUSE_TABLE): number {
  assertPauseKind(kind);
  const ms = table[kind];
  if (!Number.isInteger(ms) || ms < 0) {
    throw new RangeError(`停顿表里 ${kind} 的值必须是非负整数，实际 ${String(ms)}`);
  }
  return ms;
}

/** 标点 → 段尾静音采样点（整数，四舍五入）。 */
export function pauseSamplesFor(
  kind: PauseKind,
  sampleRate: number,
  table: PauseTable = PAUSE_TABLE,
): number {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`sampleRate 必须是正整数，实际 ${String(sampleRate)}`);
  }
  return roundDiv(pauseMsFor(kind, table) * sampleRate, 1000);
}

/**
 * 表内容指纹（不含版本号；版本由 `chapterKey` 单独记账）。
 * 用 `canonicalJson` 的键排序保证跨机器稳定。
 */
export function pauseTableFingerprint(table: PauseTable = PAUSE_TABLE): string {
  const ordered: Record<string, number> = {};
  for (const kind of Object.keys(table).sort()) {
    const ms = table[kind as PauseKind];
    if (!Number.isInteger(ms) || (ms as number) < 0) {
      throw new RangeError(`停顿表里 ${kind} 的值必须是非负整数，实际 ${String(ms)}`);
    }
    ordered[kind] = ms as number;
  }
  return contentHash(ordered);
}
