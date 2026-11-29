/**
 * 规范序列化 + 内容哈希（闸门 5）。
 *
 * `canonicalJson` 的两条保证：
 * 1. 对象键按 UTF-16 code unit 升序（不依赖 locale/ICU，跨机器一致）
 * 2. 数字只接受有限值；`-0` 归一为 `0`；`undefined` 在对象里跳过、在数组里变 `null`
 *
 * `contentHash` = `sha256:<hex>`，与 AssetId 同格式，可直接当缓存键 / 内容寻址 id。
 */

import { createHash } from "node:crypto";

function writeValue(value: unknown, stack: object[]): string | undefined {
  if (value === null) return "null";

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number": {
      if (!Number.isFinite(value)) {
        throw new TypeError(`canonicalJson: 数字必须是有限值，收到 ${String(value)}`);
      }
      return Object.is(value, -0) ? "0" : JSON.stringify(value);
    }
    case "undefined":
      return undefined;
    case "object":
      break;
    default:
      throw new TypeError(`canonicalJson: 不支持 ${typeof value} 类型`);
  }

  const object = value as object;
  if (stack.includes(object)) {
    throw new TypeError("canonicalJson: 检测到循环引用");
  }
  stack.push(object);

  try {
    if (Array.isArray(object)) {
      const items = object.map((item) => writeValue(item, stack) ?? "null");
      return `[${items.join(",")}]`;
    }

    const prototype = Object.getPrototypeOf(object) as unknown;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("canonicalJson: 只接受纯对象与数组（Date/Map/Set 请先转成 JSON 结构）");
    }

    const record = object as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const written = writeValue(record[key], stack);
      if (written === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${written}`);
    }
    return `{${parts.join(",")}}`;
  } finally {
    stack.pop();
  }
}

/** 稳定序列化：同一内容 → 同一字节序列，与键序、缩进无关。 */
export function canonicalJson(value: unknown): string {
  const written = writeValue(value, []);
  if (written === undefined) {
    throw new TypeError("canonicalJson: 顶层值不能是 undefined");
  }
  return written;
}

/**
 * 内容哈希。注意：本函数**不做 schema 校验**——
 * 业务侧必须先 `parseSpec(input)`，再对返回的 spec 求哈希。
 */
export function contentHash(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value), "utf8").digest("hex")}`;
}

/** 便于按镜头 / 章节做增量缓存。 */
export function contentHashOfChapter(chapter: unknown): string {
  return contentHash(chapter);
}
