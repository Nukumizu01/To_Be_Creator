/**
 * 会话令牌：HMAC-SHA256 签名的无状态 token（不落库，不引 JWT 依赖）。
 *
 * 格式：`vs1.<base64url(payload)>.<base64url(hmac)>`
 * payload = { uid, iat, exp }
 *
 * 取舍：无状态意味着"立即注销"只能靠 users.status=disabled 或换密钥；
 * v1 的会话 TTL 默认 7 天，够用且不引入 session 表（表清单里没有它）。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface SessionPayload {
  uid: string;
  iat: number;
  exp: number;
}

export class SessionError extends Error {
  override readonly name = "SessionError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const PREFIX = "vs1";
const MAX_TOKEN_LENGTH = 4096;

export interface SessionOptions {
  secret: string;
  ttlMs?: number;
  now?: () => number;
  /** 允许的时钟偏差 */
  clockSkewMs?: number;
}

export class SessionService {
  readonly #secret: string;
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #skewMs: number;

  constructor(options: SessionOptions) {
    if (!options.secret || options.secret.length < 16) {
      throw new SessionError("SESSION_SECRET_TOO_SHORT", "会话密钥至少 16 字符");
    }
    this.#secret = options.secret;
    this.#ttlMs = options.ttlMs ?? 7 * 24 * 60 * 60 * 1000;
    this.#now = options.now ?? (() => Date.now());
    this.#skewMs = options.clockSkewMs ?? 60_000;
  }

  issue(userId: string): { token: string; expiresAt: number } {
    const iat = this.#now();
    const exp = iat + this.#ttlMs;
    const payload: SessionPayload = { uid: userId, iat, exp };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return { token: `${PREFIX}.${encoded}.${this.#sign(encoded)}`, expiresAt: exp };
  }

  verify(token: string): SessionPayload {
    if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
      throw new SessionError("SESSION_INVALID", "会话令牌无效");
    }
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== PREFIX) {
      throw new SessionError("SESSION_INVALID", "会话令牌格式错误");
    }
    const [, encoded, signature] = parts as [string, string, string];

    const expected = Buffer.from(this.#sign(encoded), "utf8");
    const actual = Buffer.from(signature, "utf8");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new SessionError("SESSION_BAD_SIGNATURE", "会话令牌签名不匹配");
    }

    let payload: SessionPayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    } catch {
      throw new SessionError("SESSION_INVALID", "会话令牌负载损坏");
    }

    if (typeof payload.uid !== "string" || payload.uid.length === 0) {
      throw new SessionError("SESSION_INVALID", "会话令牌缺少用户");
    }
    if (typeof payload.exp !== "number" || payload.exp + this.#skewMs < this.#now()) {
      throw new SessionError("SESSION_EXPIRED", "会话已过期，请重新登录");
    }
    return payload;
  }

  #sign(encodedPayload: string): string {
    return createHmac("sha256", this.#secret).update(`${PREFIX}.${encodedPayload}`).digest("base64url");
  }
}
