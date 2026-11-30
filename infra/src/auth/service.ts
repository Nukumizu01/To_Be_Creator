/**
 * 鉴权门面：注册=首次验证码登录（自动建档），登录=密码或验证码。
 *
 * 最小实现范围（按任务要求）：
 *   - 邮箱 / 手机号二选一即可建档；两者可后绑（bindIdentifier）
 *   - 密码可选；验证码通道默认 MockCodeSender
 *   - 会话 = HMAC token（见 session.ts）
 * 不做：找回密码、多设备管理、OAuth、风控。
 */
import type { Db } from "../db/open.js";
import { UserRepo, DuplicateUserError, type UserRow } from "../db/repos/users.js";
import { parseIdentifier, type Identifier, type IdentifierKind } from "./identifiers.js";
import { MockCodeSender, OtpService, type CodeSender, type OtpChallenge } from "./otp.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { SessionService } from "./session.js";

export class AuthError extends Error {
  override readonly name = "AuthError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface AuthServiceOptions {
  db: Db;
  /** 生产必须显式传或设 VIBE_SESSION_SECRET；缺失时用临时随机密钥（重启即失效） */
  sessionSecret?: string;
  sender?: CodeSender;
  now?: () => number;
  sessionTtlMs?: number;
  otpTtlMs?: number;
}

export interface AuthResult {
  user: UserRow;
  token: string;
  expiresAt: number;
  isNewUser: boolean;
}

export class AuthService {
  readonly users: UserRepo;
  readonly #sessions: SessionService;
  readonly #otp: OtpService;
  readonly #sender: CodeSender;
  readonly #now: () => number;

  constructor(options: AuthServiceOptions) {
    this.users = new UserRepo(options.db);
    this.#now = options.now ?? (() => Date.now());

    const secret = options.sessionSecret ?? resolveSessionSecret();
    this.#sessions = new SessionService({
      secret,
      ttlMs: options.sessionTtlMs,
      now: this.#now,
    });

    this.#sender = options.sender ?? new MockCodeSender();
    this.#otp = new OtpService({
      sender: this.#sender,
      ttlMs: options.otpTtlMs,
      now: this.#now,
    });
  }

  /** 发验证码；新用户在此阶段不建档（验证通过才建档）。 */
  async startVerification(raw: string, kind?: IdentifierKind): Promise<OtpChallenge> {
    return this.#otp.request(parseIdentifier(raw, kind));
  }

  /** 验证码校验通过：不存在则建档，然后签发会话。 */
  async completeVerification(challengeId: string, code: string): Promise<AuthResult> {
    const identifier = this.#otp.verify(challengeId, code);
    const existing = this.#find(identifier);
    let user = existing;
    let isNewUser = false;

    if (!user) {
      try {
        user = this.users.create(userRowFor(identifier, this.#now()));
        isNewUser = true;
      } catch (error) {
        // 并发验证码登录：另一个请求刚建档，回读即可（不能重复建档）
        if (!(error instanceof DuplicateUserError)) throw error;
        user = this.#find(identifier);
        if (!user) throw error;
      }
    }
    if (user.status !== "active") throw new AuthError("USER_DISABLED", "账号已被禁用");
    return { ...this.#issue(user.id), user, isNewUser };
  }

  loginWithPassword(raw: string, password: string, kind?: IdentifierKind): AuthResult {
    const identifier = parseIdentifier(raw, kind);
    const user = this.#find(identifier);
    const generic = new AuthError("BAD_CREDENTIALS", "账号或密码错误");
    if (!user || !user.password_hash) throw generic;
    if (!verifyPassword(password, user.password_hash)) throw generic;
    if (user.status !== "active") throw new AuthError("USER_DISABLED", "账号已被禁用");
    return { ...this.#issue(user.id), user, isNewUser: false };
  }

  setPassword(userId: string, password: string): void {
    const user = this.users.getById(userId);
    if (!user) throw new AuthError("USER_NOT_FOUND", `用户不存在: ${userId}`);
    this.users.setPasswordHash(userId, hashPassword(password));
  }

  issueToken(userId: string): { token: string; expiresAt: number } {
    const user = this.users.getById(userId);
    if (!user) throw new AuthError("USER_NOT_FOUND", `用户不存在: ${userId}`);
    if (user.status !== "active") throw new AuthError("USER_DISABLED", "账号已被禁用");
    return this.#issue(userId);
  }

  /** API 中间件用：token -> user（同时校验账号状态）。 */
  authenticate(token: string): UserRow {
    const payload = this.#sessions.verify(token);
    const user = this.users.getById(payload.uid);
    if (!user) throw new AuthError("USER_NOT_FOUND", "会话对应的用户不存在");
    if (user.status !== "active") throw new AuthError("USER_DISABLED", "账号已被禁用");
    return user;
  }

  /** 给已登录用户补绑另一种标识（邮箱/手机号）。 */
  bindIdentifier(userId: string, raw: string, kind?: IdentifierKind): void {
    const identifier = parseIdentifier(raw, kind);
    const user = this.users.getById(userId);
    if (!user) throw new AuthError("USER_NOT_FOUND", `用户不存在: ${userId}`);
    const occupied = this.#find(identifier);
    if (occupied && occupied.id !== userId) {
      throw new AuthError("IDENTIFIER_TAKEN", "该标识已被其他账号使用");
    }
    const patch =
      identifier.kind === "email" ? { email: identifier.value } : { phone: identifier.value };
    this.users.bind(userId, patch);
  }

  #find(identifier: Identifier): UserRow | undefined {
    return identifier.kind === "email"
      ? this.users.findByEmail(identifier.value)
      : this.users.findByPhone(identifier.value);
  }

  #issue(userId: string): { token: string; expiresAt: number } {
    return this.#sessions.issue(userId);
  }
}

function userRowFor(identifier: Identifier, now: number) {
  return {
    email: identifier.kind === "email" ? identifier.value : null,
    phone: identifier.kind === "phone" ? identifier.value : null,
    now,
  };
}

let ephemeralSecret: string | undefined;

export function resolveSessionSecret(explicit?: string): string {
  if (explicit) return explicit;
  const fromEnv = process.env["VIBE_SESSION_SECRET"];
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  if (!ephemeralSecret) {
    ephemeralSecret = `ephemeral-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    process.stderr.write(
      "[infra/auth] VIBE_SESSION_SECRET 未设置，已生成临时密钥（进程重启后所有会话失效）\n",
    );
  }
  return ephemeralSecret;
}
