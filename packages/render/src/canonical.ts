/** 稳定 JSON + sha256。缓存键与 manifest 都用它，键序不影响哈希。 */

import { createHash } from "node:crypto";

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, child]) => [key, sortValue(child)]));
  }
  if (typeof value === "number" && Object.is(value, -0)) return 0;
  return value;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** 短哈希，用于缓存目录名。 */
export function contentHash(value: unknown): string {
  return sha256(canonicalJson(value));
}
