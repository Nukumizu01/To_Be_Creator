/**
 * 验证码（最小实现，先用 mock 通道）。
 *
 * 生产替换点只有 CodeSender（接短信/邮件服务商）；验证码生成、过期、限流、
 * 尝试次数、重放防护都在这里，和通道无关。
 *
 * 安全细节：
 *   - 只存 code 的 sha256（标识 + code + 随机盐），不存明文；
 *   - challengeId 是随机值，和标识解耦，日志/URL 不泄露手机号；
 *   - 校验用 timingSafeEqual；
 *   - 同一标识 30s 内只能发一次，5 次错误即作废。
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Identifier } from "./identifiers.js";

export interface CodeSender {
  readonly channel: "sms" | "email" | "mock";
  send(message: { identifier: Identifier; code: string; expiresAt: number }): Promise<void>;
}

/** Mock 通道：不联网，把最近一次验证码留在内存里供开发/测试读取。 */
export class MockCodeSender implements CodeSender {
  readonly channel = "mock" as const;
  readonly outbox: { identifier: Identifier; code: string; expiresAt: number; sentAt: number }[] = [];

  async send(message: { identifier: Identifier; code: string; expiresAt: number }): Promise<void> {
    this.outbox.push({ ...message, sentAt: Date.now() });
    if (this.outbox.length > 50) this.outbox.shift();
  }

  lastCodeFor(value: string): string | undefined {
    for (let i = this.outbox.length - 1; i >= 0; i -= 1) {
      if (this.outbox[i]!.identifier.value === value) return this.outbox[i]!.code;
    }
    return undefined;
  }
}

export interface OtpChallenge {
  challengeId: string;
  identifier: Identifier;
  expiresAt: number;
  /** 仅 mock 通道返回，方便本地联调；真实通道必须为 undefined */
  previewCode?: string;
}

export interface OtpServiceOptions {
  sender: CodeSender;
  ttlMs?: number;
  resendIntervalMs?: number;
  maxAttempts?: number;
  now?: () => number;
  /** 测试可注入固定验证码 */
  codeGenerator?: () => string;
}

export class OtpError extends Error {
  override readonly name = "OtpError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

interface ChallengeState {
  challengeId: string;
  identifier: Identifier;
  secretHash: Buffer;
  salt: Buffer;
  expiresAt: number;
  attempts: number;
  consumed: boolean;
}

export class OtpService {
  readonly #sender: CodeSender;
  readonly #ttlMs: number;
  readonly #resendIntervalMs: number;
  readonly #maxAttempts: number;
  readonly #now: () => number;
  readonly #codeGenerator: () => string;
  readonly #challenges = new Map<string, ChallengeState>();
  readonly #lastSentAt = new Map<string, number>();

  constructor(options: OtpServiceOptions) {
    this.#sender = options.sender;
    this.#ttlMs = options.ttlMs ?? 5 * 60_000;
    this.#resendIntervalMs = options.resendIntervalMs ?? 30_000;
    this.#maxAttempts = options.maxAttempts ?? 5;
    this.#now = options.now ?? (() => Date.now());
    this.#codeGenerator =
      options.codeGenerator ?? (() => String(randomInt(0, 1_000_000)).padStart(6, "0"));
  }

  async request(identifier: Identifier): Promise<OtpChallenge> {
    const now = this.#now();
    const key = `${identifier.kind}:${identifier.value}`;
    const last = this.#lastSentAt.get(key);
    if (last !== undefined && now - last < this.#resendIntervalMs) {
      throw new OtpError(
        "OTP_TOO_FREQUENT",
        `请求过于频繁，请 ${Math.ceil((this.#resendIntervalMs - (now - last)) / 1000)}s 后再试`,
      );
    }

    this.#gc(now);

    const code = this.#codeGenerator();
    const salt = randomBytes(16);
    const challengeId = randomBytes(24).toString("base64url");
    const expiresAt = now + this.#ttlMs;

    this.#challenges.set(challengeId, {
      challengeId,
      identifier,
      secretHash: hashCode(identifier, code, salt),
      salt,
      expiresAt,
      attempts: 0,
      consumed: false,
    });
    this.#lastSentAt.set(key, now);

    await this.#sender.send({ identifier, code, expiresAt });

    return {
      challengeId,
      identifier,
      expiresAt,
      ...(this.#sender.channel === "mock" ? { previewCode: code } : {}),
    };
  }

  /** 校验成功后 challenge 立即作废（防重放）。 */
  verify(challengeId: string, code: string): Identifier {
    const now = this.#now();
    const state = this.#challenges.get(challengeId);
    if (!state) throw new OtpError("OTP_NOT_FOUND", "验证码不存在或已失效，请重新获取");
    if (state.consumed) throw new OtpError("OTP_CONSUMED", "验证码已使用，请重新获取");
    if (now > state.expiresAt) {
      this.#challenges.delete(challengeId);
      throw new OtpError("OTP_EXPIRED", "验证码已过期，请重新获取");
    }
    if (state.attempts >= this.#maxAttempts) {
      this.#challenges.delete(challengeId);
      throw new OtpError("OTP_TOO_MANY_ATTEMPTS", "尝试次数过多，请重新获取验证码");
    }

    state.attempts += 1;
    const expected = state.secretHash;
    const actual = hashCode(state.identifier, code.trim(), state.salt);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new OtpError("OTP_MISMATCH", "验证码错误");
    }

    state.consumed = true;
    this.#challenges.delete(challengeId);
    return state.identifier;
  }

  #gc(now: number): void {
    for (const [id, state] of this.#challenges) {
      if (state.consumed || now > state.expiresAt) this.#challenges.delete(id);
    }
    for (const [key, at] of this.#lastSentAt) {
      if (now - at > this.#resendIntervalMs * 2) this.#lastSentAt.delete(key);
    }
  }
}

function hashCode(identifier: Identifier, code: string, salt: Buffer): Buffer {
  return createHash("sha256")
    .update(identifier.kind)
    .update("\u0000")
    .update(identifier.value)
    .update("\u0000")
    .update(code)
    .update(salt)
    .digest();
}
