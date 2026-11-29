import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const VALID_DIR = resolve(PACKAGE_ROOT, "fixtures", "valid");
export const INVALID_DIR = resolve(PACKAGE_ROOT, "fixtures", "invalid");

export function readJson(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
}

export function loadValid(file: string): unknown {
  return readJson(resolve(VALID_DIR, file));
}

export function loadInvalid(file: string): unknown {
  return readJson(resolve(INVALID_DIR, file));
}

export function listValid(): string[] {
  return readdirSync(VALID_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
}

export function listInvalid(): string[] {
  return readdirSync(INVALID_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
}

/** 递归把对象键序倒过来（数组顺序保持不变），用来验证 canonicalJson 与键序无关。 */
export function reverseKeyOrder<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => reverseKeyOrder(item)) as unknown as T;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const reversed: Record<string, unknown> = {};
    for (const key of Object.keys(record).reverse()) {
      reversed[key] = reverseKeyOrder(record[key]);
    }
    return reversed as T;
  }
  return value;
}
