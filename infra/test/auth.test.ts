import assert from "node:assert/strict";
import test from "node:test";
import { AuthService } from "../src/auth/service.js";
import { MockCodeSender, OtpError } from "../src/auth/otp.js";
import { SessionService, SessionError } from "../src/auth/session.js";
import { hashPassword, verifyPassword, PasswordError } from "../src/auth/passwords.js";
import { normalizeEmail, normalizePhone, parseIdentifier, InvalidIdentifierError } from "../src/auth/identifiers.js";
import { memoryDb } from "./helpers.js";

function setup() {
  const db = memoryDb();
  const sender = new MockCodeSender();
  let clock = 1_700_000_000_000;
  const now = () => clock;
  const auth = new AuthService({ db, sessionSecret: "test-secret-0123456789", sender, now });
  return { db, sender, auth, advance: (ms: number) => (clock += ms), clock: () => clock };
}

test("邮箱验证码：错误码拒绝、大小写/空格归一化", async () => {
  const { auth, sender, db } = setup();
  try {
    const challenge = await auth.startVerification(" Alice@Example.COM ");
    assert.equal(challenge.identifier.value, "alice@example.com");
    assert.equal(challenge.previewCode, sender.lastCodeFor("alice@example.com"));

    const wrong = challenge.previewCode === "000000" ? "111111" : "000000";
    await assert.rejects(() => auth.completeVerification(challenge.challengeId, wrong), OtpError);

    const session = await auth.completeVerification(challenge.challengeId, challenge.previewCode!);
    assert.equal(session.isNewUser, true);
    assert.equal(session.user.email, "alice@example.com");
  } finally {
    db.close();
  }
});

test("邮箱注册（真实流程）：新用户建档 + token 可认证 + 二次登录不是新用户", async () => {
  const { auth, sender, db, advance } = setup();
  try {
    const first = await auth.startVerification("Alice@Example.com");
    const session1 = await auth.completeVerification(first.challengeId, first.previewCode!);
    assert.equal(session1.isNewUser, true);
    assert.equal(session1.user.email, "alice@example.com");
    assert.equal(session1.user.phone, null);

    const authenticated = auth.authenticate(session1.token);
    assert.equal(authenticated.id, session1.user.id);

    // 验证码一次性
    await assert.rejects(
      () => auth.completeVerification(first.challengeId, first.previewCode!),
      OtpError,
    );

    advance(31_000);
    const second = await auth.startVerification("alice@example.com");
    const session2 = await auth.completeVerification(second.challengeId, second.previewCode!);
    assert.equal(session2.isNewUser, false);
    assert.equal(session2.user.id, session1.user.id);
    assert.equal(sender.outbox.length, 2);
  } finally {
    db.close();
  }
});

test("手机号 + 密码登录", async () => {
  const { auth, db } = setup();
  try {
    const challenge = await auth.startVerification("138 0013 8000");
    const session = await auth.completeVerification(challenge.challengeId, challenge.previewCode!);
    assert.equal(session.user.phone, "+8613800138000");
    assert.equal(session.user.email, null);

    auth.setPassword(session.user.id, "correct-horse-battery");
    const login = auth.loginWithPassword("13800138000", "correct-horse-battery");
    assert.equal(login.user.id, session.user.id);

    assert.throws(() => auth.loginWithPassword("13800138000", "wrong-password"), /账号或密码错误/);
    assert.throws(() => auth.loginWithPassword("13900139000", "correct-horse-battery"), /账号或密码错误/);
  } finally {
    db.close();
  }
});

test("验证码限流 + 过期 + 尝试次数上限", async () => {
  const { auth, advance, db } = setup();
  try {
    const challenge = await auth.startVerification("rate@example.com");
    await assert.rejects(() => auth.startVerification("rate@example.com"), (error: unknown) => {
      return error instanceof OtpError && error.code === "OTP_TOO_FREQUENT";
    });

    advance(31_000);
    const second = await auth.startVerification("rate@example.com");

    for (let i = 0; i < 4; i += 1) {
      await assert.rejects(() => auth.completeVerification(second.challengeId, "999999"), OtpError);
    }
    await assert.rejects(() => auth.completeVerification(second.challengeId, "999999"), OtpError); // 第 5 次
    await assert.rejects(
      () => auth.completeVerification(second.challengeId, second.previewCode!),
      (error: unknown) => error instanceof OtpError && error.code === "OTP_TOO_MANY_ATTEMPTS",
    );

    advance(31_000);
    const third = await auth.startVerification("rate@example.com");
    advance(5 * 60_000 + 1);
    await assert.rejects(
      () => auth.completeVerification(third.challengeId, third.previewCode!),
      (error: unknown) => error instanceof OtpError && error.code === "OTP_EXPIRED",
    );

    // 第一个 challenge 已被限流窗口覆盖，且已过期，不能复用
    await assert.rejects(() => auth.completeVerification(challenge.challengeId, challenge.previewCode!), OtpError);
  } finally {
    db.close();
  }
});

test("会话令牌：签名、篡改、过期、禁用账号", async () => {
  const { auth, db, advance } = setup();
  try {
    const challenge = await auth.startVerification("session@example.com");
    const session = await auth.completeVerification(challenge.challengeId, challenge.previewCode!);

    const [prefix, payload, signature] = session.token.split(".");
    assert.throws(() => auth.authenticate(`${prefix}.${payload}.${signature}x`), SessionError);
    assert.throws(() => auth.authenticate("garbage"), SessionError);

    advance(7 * 24 * 60 * 60 * 1000 + 2 * 60_000);
    assert.throws(
      () => auth.authenticate(session.token),
      (error: unknown) => error instanceof SessionError && error.code === "SESSION_EXPIRED",
    );

    const fresh = auth.issueToken(session.user.id);
    auth.users.setStatus(session.user.id, "disabled");
    assert.throws(
      () => auth.authenticate(fresh.token),
      (error: unknown) => error instanceof Error && /禁用/.test(error.message),
    );
  } finally {
    db.close();
  }
});

test("密码哈希：scrypt 随机盐，验证正确/错误密码", () => {
  const hash1 = hashPassword("s3cret-password");
  const hash2 = hashPassword("s3cret-password");
  assert.notEqual(hash1, hash2);
  assert.match(hash1, /^scrypt\$N=16384,r=8,p=1\$/);
  assert.equal(verifyPassword("s3cret-password", hash1), true);
  assert.equal(verifyPassword("wrong", hash1), false);
  assert.equal(verifyPassword("s3cret-password", "not-a-hash"), false);
  assert.throws(() => hashPassword("short"), PasswordError);
});

test("标识归一化", () => {
  assert.equal(normalizeEmail(" A@B.CO "), "a@b.co");
  assert.throws(() => normalizeEmail("not-an-email"), InvalidIdentifierError);
  assert.equal(normalizePhone("138 0013 8000"), "+8613800138000");
  assert.equal(normalizePhone("010-1234-5678"), "+861012345678");
  assert.equal(normalizePhone("+1 (415) 555-0100"), "+14155550100");
  assert.throws(() => normalizePhone("123"), InvalidIdentifierError);
  assert.deepEqual(parseIdentifier("x@y.co"), { kind: "email", value: "x@y.co" });
  assert.deepEqual(parseIdentifier("13800138000"), { kind: "phone", value: "+8613800138000" });
});

test("补绑标识：同标识不能被两个账号占用", async () => {
  const { auth, db } = setup();
  try {
    const a = await auth.startVerification("a@example.com");
    const userA = (await auth.completeVerification(a.challengeId, a.previewCode!)).user;
    const b = await auth.startVerification("b@example.com");
    const userB = (await auth.completeVerification(b.challengeId, b.previewCode!)).user;

    auth.bindIdentifier(userA.id, "13800138000");
    assert.throws(() => auth.bindIdentifier(userB.id, "13800138000"), /已被其他账号使用/);

    const bound = auth.users.getById(userA.id)!;
    assert.equal(bound.phone, "+8613800138000");
  } finally {
    db.close();
  }
});

test("SessionService 单独使用：issue/verify", () => {
  let clock = 1_000_000;
  const sessions = new SessionService({ secret: "0123456789abcdef", ttlMs: 1_000, now: () => clock });
  const { token, expiresAt } = sessions.issue("user-1");
  assert.equal(expiresAt, clock + 1_000);
  assert.equal(sessions.verify(token).uid, "user-1");
  clock += 120_000;
  assert.throws(() => sessions.verify(token), SessionError);
  assert.throws(() => new SessionService({ secret: "short" }), SessionError);
});
