/**
 * 密码哈希：scrypt（node:crypto 内置），不引入 bcrypt/argon2 原生依赖。
 *
 * 存储格式：`scrypt$N=16384,r=8,p=1$<salt-base64>$<hash-base64>`
 * 参数写进字符串，未来提高成本参数时可平滑验证旧密码。
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keylen: number;
}

export const DEFAULT_SCRYPT: ScryptParams = { N: 16_384, r: 8, p: 1, keylen: 32 };
const SALT_BYTES = 16;

export class PasswordError extends Error {
  override readonly name = "PasswordError";
  readonly code = "WEAK_PASSWORD";
  constructor(message: string) {
    super(message);
  }
}

export function assertPasswordPolicy(password: string): void {
  if (typeof password !== "string") throw new PasswordError("密码必须是字符串");
  if (password.length < 8) throw new PasswordError("密码至少 8 位");
  if (password.length > 256) throw new PasswordError("密码过长（>256）");
}

export function hashPassword(password: string, params: ScryptParams = DEFAULT_SCRYPT): string {
  assertPasswordPolicy(password);
  const salt = randomBytes(SALT_BYTES);
  const hash = scryptSync(password, salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$N=${params.N},r=${params.r},p=${params.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const paramText = parts[1]!;
  const saltText = parts[2]!;
  const hashText = parts[3]!;

  const match = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(paramText);
  if (!match) return false;
  const N = Number(match[1]);
  const r = Number(match[2]);
  const p = Number(match[3]);

  const expected = Buffer.from(hashText, "base64");
  const actual = scryptSync(password, Buffer.from(saltText, "base64"), expected.length, {
    N,
    r,
    p,
    maxmem: 64 * 1024 * 1024,
  });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
