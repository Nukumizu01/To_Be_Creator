/**
 * 登录标识归一化：邮箱 / 手机号。
 *
 * 归一化后的值就是 users.email / users.phone 里存的值，也是唯一索引的键。
 * 不做格式猜测：调用方必须显式说这是邮箱还是手机号（或由 parseIdentifier 推断）。
 */

export type IdentifierKind = "email" | "phone";

export interface Identifier {
  kind: IdentifierKind;
  /** 归一化后的存储值 */
  value: string;
}

export class InvalidIdentifierError extends Error {
  override readonly name = "InvalidIdentifierError";
  readonly code = "INVALID_IDENTIFIER";
  constructor(message: string) {
    super(message);
  }
}

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeEmail(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (value.length === 0 || value.length > 254) {
    throw new InvalidIdentifierError("邮箱长度非法");
  }
  if (!EMAIL_RE.test(value)) throw new InvalidIdentifierError(`邮箱格式非法: ${raw}`);
  return value;
}

/**
 * 手机号归一化为 E.164 风格字符串（默认国家码 +86）：
 *   "138 0013 8000"     -> "+8613800138000"
 *   "010-1234-5678"     -> "+861012345678"（去掉国内长途前缀 0）
 *   "+1 (415) 555-0100" -> "+14155550100"
 */
export function normalizePhone(raw: string, defaultCountryCode = "86"): string {
  const digits = raw.trim().replace(/[\s\-().]/g, "");
  if (!/^\+?\d{6,20}$/.test(digits)) throw new InvalidIdentifierError(`手机号格式非法: ${raw}`);

  const e164 = digits.startsWith("+")
    ? `+${digits.slice(1).replace(/^0+/, "")}`
    : `+${defaultCountryCode.replace(/^\+/, "")}${digits.replace(/^0+/, "")}`;

  if (!/^\+\d{8,15}$/.test(e164)) throw new InvalidIdentifierError(`手机号格式非法: ${raw}`);
  return e164;
}

/** 含 @ 视为邮箱，否则视为手机号；显式 kind 优先。 */
export function parseIdentifier(raw: string, kind?: IdentifierKind): Identifier {
  const hasAt = raw.includes("@");
  const resolved = kind ?? (hasAt ? "email" : "phone");
  return {
    kind: resolved,
    value: resolved === "email" ? normalizeEmail(raw) : normalizePhone(raw),
  };
}

export function maskIdentifier(identifier: Identifier): string {
  const { kind, value } = identifier;
  if (kind === "email") {
    const [local = "", domain = ""] = value.split("@");
    const head = local.slice(0, 2);
    return `${head}${"*".repeat(Math.max(1, local.length - 2))}@${domain}`;
  }
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}
