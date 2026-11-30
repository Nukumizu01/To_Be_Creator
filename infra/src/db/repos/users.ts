/**
 * users / credits 行级仓储。只做数据访问，不做业务判断（业务在 auth、credits）。
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../open.js";
import { withTransaction } from "../tx.js";

export interface UserRow {
  id: string;
  email: string | null;
  phone: string | null;
  password_hash: string | null;
  display_name: string | null;
  status: "active" | "disabled";
  created_at: number;
  updated_at: number;
}

export class DuplicateUserError extends Error {
  override readonly name = "DuplicateUserError";
  readonly code = "DUPLICATE_USER";
  constructor(readonly field: "email" | "phone") {
    super(`该${field === "email" ? "邮箱" : "手机号"}已注册`);
  }
}

export interface CreateUserInput {
  email?: string | null;
  phone?: string | null;
  passwordHash?: string | null;
  displayName?: string | null;
  id?: string;
  now?: number;
}

export class UserRepo {
  constructor(private readonly db: Db) {}

  create(input: CreateUserInput): UserRow {
    const id = input.id ?? randomUUID();
    const now = input.now ?? Date.now();
    const email = input.email ?? null;
    const phone = input.phone ?? null;
    if (!email && !phone) throw new Error("users 至少需要 email 或 phone");

    try {
      withTransaction(this.db, () => {
        this.db
          .prepare(
            `INSERT INTO users (id, email, phone, password_hash, display_name, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
          )
          .run(id, email, phone, input.passwordHash ?? null, input.displayName ?? null, now, now);
        // 账户与用户同事务创建：不允许"有用户没账户"的中间态。
        this.db
          .prepare("INSERT INTO credits (user_id, updated_at) VALUES (?, ?)")
          .run(id, now);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/users_email_uq|UNIQUE constraint failed: users\.email/i.test(message)) {
        throw new DuplicateUserError("email");
      }
      if (/users_phone_uq|UNIQUE constraint failed: users\.phone/i.test(message)) {
        throw new DuplicateUserError("phone");
      }
      throw error;
    }

    return this.getById(id)!;
  }

  getById(id: string): UserRow | undefined {
    return this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
  }

  findByEmail(email: string): UserRow | undefined {
    return this.db.prepare("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
  }

  findByPhone(phone: string): UserRow | undefined {
    return this.db.prepare("SELECT * FROM users WHERE phone = ?").get(phone) as UserRow | undefined;
  }

  setPasswordHash(userId: string, passwordHash: string, now = Date.now()): void {
    this.db
      .prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
      .run(passwordHash, now, userId);
  }

  /** 补绑邮箱/手机号（另一个标识）。 */
  bind(userId: string, patch: { email?: string | null; phone?: string | null }, now = Date.now()): void {
    try {
      this.db
        .prepare(
          `UPDATE users
              SET email = COALESCE(?, email),
                  phone = COALESCE(?, phone),
                  updated_at = ?
            WHERE id = ?`,
        )
        .run(patch.email ?? null, patch.phone ?? null, now, userId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/users_email_uq|users\.email/i.test(message)) throw new DuplicateUserError("email");
      if (/users_phone_uq|users\.phone/i.test(message)) throw new DuplicateUserError("phone");
      throw error;
    }
  }

  setDisplayName(userId: string, displayName: string, now = Date.now()): void {
    this.db
      .prepare("UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?")
      .run(displayName, now, userId);
  }

  setStatus(userId: string, status: "active" | "disabled", now = Date.now()): void {
    this.db.prepare("UPDATE users SET status = ?, updated_at = ? WHERE id = ?").run(status, now, userId);
  }
}
