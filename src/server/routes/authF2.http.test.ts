import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import {
  ACCOUNT_OTP_VERIFY_PURPOSE,
  EMAIL_CHANGE_OTP_PURPOSE,
  hashAccountOtp,
  hashPasswordResetOtp,
  hashToken,
  PHONE_CHANGE_OTP_PURPOSE,
  signSessionToken,
} from '../../lib/security.ts';
import type { AuthRequest } from '../../middleware/auth.ts';
import type { OtpGuardStore, OtpGuardTransaction, OtpGuardUserRecord } from '../otpGuard.ts';

const TEST_RESET_OTP_HMAC_KEY = crypto.randomBytes(32).toString('base64url');
const TEST_SESSION_SECRET = crypto.randomBytes(32).toString('base64url');

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'auth_f2_http_test_unused';
process.env.SQL_USER = 'auth_f2_http_test_unused';
process.env.SQL_PASSWORD = 'auth_f2_http_test_unused';

const [{ createMemoryOtpGuardStore }, { createAccountRouter }, { createAuthRouter }] =
  await Promise.all([
    import('../otpGuard.ts'),
    import('./account.ts'),
    import('./auth.ts'),
  ]);

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('F-2 auth and account verification/reset endpoints remain disabled by default', async () => {
  const store = createMemoryOtpGuardStore([{ id: 1, email: 'user@example.com' }]);
  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      env: {} as NodeJS.ProcessEnv,
      ensureReady: async () => {},
    })
  );
  app.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      env: {} as NodeJS.ProcessEnv,
      authMiddleware: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 1,
          organizationId: 1,
          name: 'User',
          email: 'user@example.com',
          phone: null,
          role: 'TENANT',
          assignedPropertyIds: [],
        };
        next();
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const verifyOtp = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com', otp: '123456' }),
    });
    assert.equal(verifyOtp.status, 410);

    const forgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'user@example.com' }),
    });
    assert.equal(forgot.status, 503);

    const reset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'user@example.com', code: '123456', newPassword: 'secret123' }),
    });
    assert.equal(reset.status, 503);

    const confirmEmail = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    });
    assert.equal(confirmEmail.status, 410);

    const confirmPhone = await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    });
    assert.equal(confirmPhone.status, 410);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/auth/verify-otp enforces per-account lockout across distributed IPs and invalidates code at 5 attempts', async () => {
  let currentNow = new Date('2026-11-26T12:00:00.000Z');
  const validOtp = '654321';
  const otpEnv = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;
  const store = createMemoryOtpGuardStore(
    [
      {
        id: 10,
        email: 'tenant@example.com',
        role: 'TENANT',
        emailVerified: false,
        otpCodeHash: hashAccountOtp(
          { userId: 10, otp: validOtp, purpose: ACCOUNT_OTP_VERIFY_PURPOSE },
          otpEnv
        ),
        otpExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
      {
        id: 11,
        email: 'recover@example.com',
        role: 'TENANT',
        emailVerified: false,
        otpCodeHash: hashAccountOtp(
          { userId: 11, otp: validOtp, purpose: ACCOUNT_OTP_VERIFY_PURPOSE },
          otpEnv
        ),
        otpExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
    ],
    () => currentNow
  );

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: otpEnv,
      ensureReady: async () => {},
      loadOrganization: async (organizationId) =>
        ({ id: organizationId, name: 'Test Org' }) as never,
      issueSession: async (_req, _res, user) => ({
        token: `session-token-${user.id}-v${user.tokenVersion}`,
        cookieOnly: false,
        sessionId: 'sess-1',
      }),
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const attemptWrong = async (email: string, ip: string) =>
      fetch(`${baseUrl}/api/auth/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify({ email, otp: '000000' }),
      });

    // Attempts 1 & 2 from different IPs -> 400
    assert.equal((await attemptWrong('tenant@example.com', '10.0.0.1')).status, 400);
    assert.equal((await attemptWrong('tenant@example.com', '10.0.0.2')).status, 400);

    // Attempt 3 -> 30s cooldown with Retry-After
    const a3 = await attemptWrong('tenant@example.com', '10.0.0.3');
    assert.equal(a3.status, 429);
    assert.equal(a3.headers.get('retry-after'), '30');
    assert.equal((await a3.json()).code, 'ACCOUNT_OTP_LOCKED');

    // Immediate retry with valid OTP is still blocked during cooldown
    const blockedValid = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.4' },
      body: JSON.stringify({ email: 'tenant@example.com', otp: validOtp }),
    });
    assert.equal(blockedValid.status, 429);

    // Advance 31s -> attempt 4 triggers 120s cooldown
    currentNow = new Date(currentNow.getTime() + 31_000);
    const a4 = await attemptWrong('tenant@example.com', '10.0.0.5');
    assert.equal(a4.status, 429);
    assert.equal(a4.headers.get('retry-after'), '120');

    // Advance 121s -> attempt 5 triggers 900s lockout and invalidates OTP
    currentNow = new Date(currentNow.getTime() + 121_000);
    const a5 = await attemptWrong('tenant@example.com', '10.0.0.6');
    assert.equal(a5.status, 429);
    assert.equal(a5.headers.get('retry-after'), '900');

    const lockedUser = store.getUsers().find((u) => u.id === 10)!;
    assert.equal(lockedUser.otpFailedAttempts, 5);
    assert.equal(lockedUser.otpCodeHash, null);
    assert.equal(lockedUser.otpExpiresAt, null);

    // Even after 901s lockout expires, the invalidated OTP can no longer be used
    currentNow = new Date(currentNow.getTime() + 901_000);
    const afterInvalidation = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.7' },
      body: JSON.stringify({ email: 'tenant@example.com', otp: validOtp }),
    });
    assert.equal(afterInvalidation.status, 400);

    // Separate user succeeds after 2 wrong attempts -> resets counters
    assert.equal((await attemptWrong('recover@example.com', '10.0.1.1')).status, 400);
    assert.equal((await attemptWrong('recover@example.com', '10.0.1.2')).status, 400);
    const successRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.1.3' },
      body: JSON.stringify({ email: 'recover@example.com', otp: validOtp }),
    });
    assert.equal(successRes.status, 200);
    const recoveredUser = store.getUsers().find((u) => u.id === 11)!;
    assert.equal(recoveredUser.otpFailedAttempts, 0);
    assert.equal(recoveredUser.otpLockedUntil, null);
    assert.equal(recoveredUser.emailVerified, true);
  } finally {
    await closeServer(server);
  }
});

test('forgot-password preserves active lockout and reset-password revokes tokens/sessions on success', async () => {
  let currentNow = new Date('2026-11-26T12:00:00.000Z');
  const sentEmails: Array<{ to: string; text: string }> = [];
  const revokedSessionUsers: number[] = [];
  const revokedFirebaseUids: string[] = [];

  const store = createMemoryOtpGuardStore(
    [
      {
        id: 20,
        uid: 'firebase-uid-20',
        email: 'owner@example.com',
        role: 'OWNER',
        tokenVersion: 3,
      },
      {
        id: 21,
        email: 'flood@example.com',
        role: 'OWNER',
      },
    ],
    () => currentNow
  );

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
        PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        sentEmails.push({ to: payload.to, text: payload.text });
        return { sent: true, channel: 'console' };
      },
      revokeFirebaseTokens: async (uid) => {
        if (uid) revokedFirebaseUids.push(uid);
        return { ok: true };
      },
      revokeAllUserSessions: async (userId) => {
        revokedSessionUsers.push(userId);
      },
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Issue initial reset code
    const forgot1 = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.0.1' },
      body: JSON.stringify({ identifier: 'owner@example.com' }),
    });
    assert.equal(forgot1.status, 200);
    assert.equal(sentEmails.length, 1);
    const codeMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
    assert.ok(codeMatch);
    const issuedCode = codeMatch[1];

    // 2. Trigger 3 wrong reset attempts -> 30s lockout
    for (let i = 1; i <= 2; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.1.0.${i + 1}` },
        body: JSON.stringify({ identifier: 'owner@example.com', code: '000000', newPassword: 'NewPassword1!' }),
      });
      assert.equal(res.status, 400);
    }
    const lockRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.0.4' },
      body: JSON.stringify({ identifier: 'owner@example.com', code: '000000', newPassword: 'NewPassword1!' }),
    });
    assert.equal(lockRes.status, 400);
    assert.equal(lockRes.headers.get('retry-after'), null);

    // 3. Calling forgot-password while locked must NOT clear lockout or issue a new code
    const forgotWhileLocked = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.0.5' },
      body: JSON.stringify({ identifier: 'owner@example.com' }),
    });
    assert.equal(forgotWhileLocked.status, 200);
    assert.equal(sentEmails.length, 1);
    const stillLockedUser = store.getUsers().find((u) => u.id === 20)!;
    assert.equal(stillLockedUser.resetFailedAttempts, 3);
    assert.ok(stillLockedUser.resetLockedUntil && stillLockedUser.resetLockedUntil.getTime() > currentNow.getTime());

    // 4. After 31s cooldown expires, valid code succeeds and revokes Firebase + sessions + resets counters
    currentNow = new Date(currentNow.getTime() + 31_000);
    const resetOk = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.0.6' },
      body: JSON.stringify({ identifier: 'owner@example.com', code: issuedCode, newPassword: 'NewPassword1!' }),
    });
    assert.equal(resetOk.status, 200);
    const updatedUser = store.getUsers().find((u) => u.id === 20)!;
    assert.equal(updatedUser.resetFailedAttempts, 0);
    assert.equal(updatedUser.resetLockedUntil, null);
    assert.equal(updatedUser.resetTokenHash, null);
    assert.equal(updatedUser.tokenVersion, 4);
    assert.deepEqual(revokedFirebaseUids, ['firebase-uid-20']);
    assert.deepEqual(revokedSessionUsers, [20]);

    const replayedReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.0.7' },
      body: JSON.stringify({
        identifier: 'owner@example.com',
        code: issuedCode,
        newPassword: 'AnotherPassword1!',
      }),
    });
    assert.equal(replayedReset.status, 400, 'A successfully consumed reset code cannot be replayed');
    assert.equal(store.getUsers().find((u) => u.id === 20)?.tokenVersion, 4);

    // 5. Per-account rate limit on forgot-password (3 per 15m) keeps the generic response
    for (let i = 1; i <= 3; i += 1) {
      const r = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.2.0.${i}` },
        body: JSON.stringify({ identifier: 'flood@example.com' }),
      });
      assert.equal(r.status, 200);
    }
    const r4 = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.2.0.4' },
      body: JSON.stringify({ identifier: 'flood@example.com' }),
    });
    assert.equal(r4.status, 200);
    assert.equal(r4.headers.get('retry-after'), null);
    assert.equal(
      (await r4.json()).message,
      'If an account matches that email or mobile number, a 6-digit reset code has been sent.'
    );
    assert.equal(sentEmails.length, 4, 'Rate-limited account should not receive another reset email');

    currentNow = new Date(currentNow.getTime() + 15 * 60 * 1000 + 1);
    const recoveredQuota = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.2.0.5' },
      body: JSON.stringify({ identifier: 'flood@example.com' }),
    });
    assert.equal(recoveredQuota.status, 200);
    assert.equal(sentEmails.length, 5, 'Account-level request throttling recovers after its window');
  } finally {
    await closeServer(server);
  }
});

test('account email-change/confirm and phone-change/confirm enforce F-2 lockout and invalidate at 5 attempts', async () => {
  let currentNow = new Date('2026-11-26T12:00:00.000Z');
  const syncedContacts: Array<{ userId: number; email?: string; phone?: string }> = [];
  const accountOtpEnv = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_SMS_OTP_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;
  const store = createMemoryOtpGuardStore(
    [
      {
        id: 30,
        email: 'old@example.com',
        phone: '9876543210',
        role: 'TENANT',
        pendingEmail: 'new@example.com',
        pendingEmailCodeHash: hashAccountOtp(
          { userId: 30, otp: '111222', purpose: EMAIL_CHANGE_OTP_PURPOSE },
          accountOtpEnv
        ),
        pendingEmailExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingPhone: '9123456789',
        pendingPhoneCodeHash: hashAccountOtp(
          { userId: 30, otp: '333444', purpose: PHONE_CHANGE_OTP_PURPOSE },
          accountOtpEnv
        ),
        pendingPhoneExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
      {
        id: 31,
        email: 'ok@example.com',
        phone: '9876543211',
        role: 'TENANT',
        pendingEmail: 'oknew@example.com',
        pendingEmailCodeHash: hashAccountOtp(
          { userId: 31, otp: '555666', purpose: EMAIL_CHANGE_OTP_PURPOSE },
          accountOtpEnv
        ),
        pendingEmailExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingPhone: '9000000001',
        pendingPhoneCodeHash: hashAccountOtp(
          { userId: 31, otp: '777888', purpose: PHONE_CHANGE_OTP_PURPOSE },
          accountOtpEnv
        ),
        pendingPhoneExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
    ],
    () => currentNow
  );

  const app = express();
  app.use(express.json());
  app.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      now: () => currentNow,
      env: accountOtpEnv,
      authMiddleware: (req: AuthRequest, _res, next) => {
        const userId = Number(req.headers['x-test-user'] || 30);
        const u = store.getUsers().find((x) => x.id === userId)!;
        req.user = {
          id: u.id,
          organizationId: u.organizationId,
          name: u.name,
          email: u.email,
          phone: u.phone,
          role: 'TENANT',
          assignedPropertyIds: [],
        };
        next();
      },
      syncTenantContact: async ({ userId, email, phone }) => {
        syncedContacts.push({ userId, email, phone });
      },
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Email-change confirm: 5 wrong attempts -> lockout + invalidation
    assert.equal(
      (
        await fetch(`${baseUrl}/api/account/email-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
          body: JSON.stringify({ code: '000000' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/account/email-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
          body: JSON.stringify({ code: '000000' }),
        })
      ).status,
      400
    );
    const e3 = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(e3.status, 429);
    assert.equal(e3.headers.get('retry-after'), '30');

    currentNow = new Date(currentNow.getTime() + 31_000);
    const e4 = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(e4.status, 429);
    assert.equal(e4.headers.get('retry-after'), '120');

    currentNow = new Date(currentNow.getTime() + 121_000);
    const e5 = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(e5.status, 429);
    assert.equal(e5.headers.get('retry-after'), '900');

    const u30AfterEmailLock = store.getUsers().find((u) => u.id === 30)!;
    assert.equal(u30AfterEmailLock.pendingEmail, null);
    assert.equal(u30AfterEmailLock.pendingEmailCodeHash, null);

    // Phone-change confirm: 5 wrong attempts -> lockout + invalidation
    assert.equal(
      (
        await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
          body: JSON.stringify({ code: '000000' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
          body: JSON.stringify({ code: '000000' }),
        })
      ).status,
      400
    );
    const p3 = await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(p3.status, 429);
    assert.equal(p3.headers.get('retry-after'), '30');

    currentNow = new Date(currentNow.getTime() + 31_000);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
          body: JSON.stringify({ code: '000000' }),
        })
      ).status,
      429
    );

    currentNow = new Date(currentNow.getTime() + 121_000);
    const p5 = await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '30' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(p5.status, 429);
    assert.equal(p5.headers.get('retry-after'), '900');

    const u30AfterPhoneLock = store.getUsers().find((u) => u.id === 30)!;
    assert.equal(u30AfterPhoneLock.pendingPhone, null);
    assert.equal(u30AfterPhoneLock.pendingPhoneCodeHash, null);

    // User 31 succeeds on both -> syncs tenant contact & clears pending fields
    const emailOk = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '31' },
      body: JSON.stringify({ code: '555666' }),
    });
    assert.equal(emailOk.status, 200);

    const phoneOk = await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '31' },
      body: JSON.stringify({ code: '777888' }),
    });
    assert.equal(phoneOk.status, 200);

    const u31 = store.getUsers().find((u) => u.id === 31)!;
    assert.equal(u31.email, 'oknew@example.com');
    assert.equal(u31.phone, '9000000001');
    assert.equal(u31.pendingEmailFailedAttempts, 0);
    assert.equal(u31.pendingPhoneFailedAttempts, 0);
    assert.deepEqual(syncedContacts, [
      { userId: 31, email: 'oknew@example.com', phone: undefined },
      { userId: 31, email: undefined, phone: '9000000001' },
    ]);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/auth/logout-all revokes all sessions, increments tokenVersion, supports ADMIN, and fails closed if Firebase revocation fails', async () => {
  let firebaseShouldFail = true;
  const revokedSessions: number[] = [];
  const store = createMemoryOtpGuardStore([
    {
      id: 40,
      uid: 'uid-owner-40',
      email: 'owner40@example.com',
      role: 'OWNER',
      tokenVersion: 1,
    },
    {
      id: 41,
      uid: null,
      email: 'admin41@example.com',
      role: 'ADMIN',
      tokenVersion: 2,
    },
  ]);

  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      resolveAuth: async (req) => {
        const header = req.headers.authorization;
        if (!header?.startsWith('Bearer ')) return null;
        const [idPart, versionPart] = header.slice(7).split(':v');
        const userId = Number(idPart);
        const tokenVersion = Number(versionPart);
        const u = store.getUsers().find((x) => x.id === userId);
        if (!u || (u.tokenVersion ?? 1) !== tokenVersion) return null;
        return {
          user: {
            id: u.id,
            organizationId: u.organizationId,
            name: u.name,
            email: u.email,
            phone: u.phone,
            role: u.role as 'OWNER' | 'ADMIN',
            assignedPropertyIds: [],
          },
          sessionId: `sess-${u.id}`,
          authMethod: 'SESSION',
        };
      },
      revokeFirebaseTokens: async () =>
        firebaseShouldFail ? { ok: false, reason: 'REVOCATION_FAILED' } : { ok: true },
      revokeAllUserSessions: async (userId) => {
        revokedSessions.push(userId);
      },
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/auth/logout-all`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    // Firebase failure -> 503 fail closed, tokenVersion unchanged, sessions not revoked
    const fbFail = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: 'Bearer 40:v1' },
    });
    assert.equal(fbFail.status, 503);
    assert.equal((await fbFail.json()).code, 'FIREBASE_REVOCATION_FAILED');
    assert.equal(store.getUsers().find((u) => u.id === 40)!.tokenVersion, 1);
    assert.deepEqual(revokedSessions, []);

    // Firebase succeeds -> 200, tokenVersion incremented, session revoked, cookie cleared, old token rejected
    firebaseShouldFail = false;
    const ownerOk = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: 'Bearer 40:v1' },
    });
    assert.equal(ownerOk.status, 200);
    assert.match(ownerOk.headers.get('set-cookie') || '', /pgdesk_session=;/);
    assert.equal(store.getUsers().find((u) => u.id === 40)!.tokenVersion, 2);
    assert.deepEqual(revokedSessions, [40]);

    const staleTokenRetry = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: 'Bearer 40:v1' },
    });
    assert.equal(staleTokenRetry.status, 401);

    // ADMIN user can also call logout-all
    const adminOk = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: { Authorization: 'Bearer 41:v2' },
    });
    assert.equal(adminOk.status, 200);
    assert.equal(store.getUsers().find((u) => u.id === 41)!.tokenVersion, 3);
    assert.deepEqual(revokedSessions, [40, 41]);
  } finally {
    await closeServer(server);
  }
});

test('post-lockout-expiry invalidated-token retries return 400 without re-locking on reset-password, email-change/confirm, and phone-change/confirm', async () => {
  let currentNow = new Date('2026-11-26T12:00:00.000Z');
  const postExpiryAccountEnv = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_SMS_OTP_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;
  const store = createMemoryOtpGuardStore(
    [
      {
        id: 50,
        email: 'reset-expiry@example.com',
        phone: '9888877777',
        role: 'TENANT',
        resetTokenHash: hashPasswordResetOtp(
          { userId: 50, otp: '123456' },
          {
            SESSION_SECRET: TEST_SESSION_SECRET,
            PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
          } as NodeJS.ProcessEnv
        ),
        resetTokenExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingEmail: 'new-expiry@example.com',
        pendingEmailCodeHash: hashAccountOtp(
          { userId: 50, otp: '234567', purpose: EMAIL_CHANGE_OTP_PURPOSE },
          postExpiryAccountEnv
        ),
        pendingEmailExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingPhone: '9777766666',
        pendingPhoneCodeHash: hashAccountOtp(
          { userId: 50, otp: '345678', purpose: PHONE_CHANGE_OTP_PURPOSE },
          postExpiryAccountEnv
        ),
        pendingPhoneExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
    ],
    () => currentNow
  );

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
        PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async () => ({ sent: true, channel: 'console' }),
      recordAudit: async () => {},
    })
  );
  app.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      now: () => currentNow,
      env: postExpiryAccountEnv,
      authMiddleware: (req: AuthRequest, _res, next) => {
        const u = store.getUsers().find((x) => x.id === 50)!;
        req.user = {
          id: u.id,
          organizationId: u.organizationId,
          name: u.name,
          email: u.email,
          phone: u.phone,
          role: 'TENANT',
          assignedPropertyIds: [],
        };
        next();
      },
      checkEmailConflict: async () => false,
      isEmailConfigured: () => true,
      sendEmail: async () => ({ sent: true, channel: 'console' }),
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Trigger 5 wrong attempts; reset verification uses a generic response for account lockout.
    const trigger5 = async (fn: (i: number) => Promise<Response>, resetRoute = false) => {
      assert.equal((await fn(1)).status, 400);
      assert.equal((await fn(2)).status, 400);
      assert.equal((await fn(3)).status, resetRoute ? 400 : 429);
      currentNow = new Date(currentNow.getTime() + 31_000);
      assert.equal((await fn(4)).status, resetRoute ? 400 : 429);
      currentNow = new Date(currentNow.getTime() + 121_000);
      assert.equal((await fn(5)).status, resetRoute ? 400 : 429);
    };

    await trigger5((i) =>
      fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.5.0.${i}` },
        body: JSON.stringify({
          identifier: 'reset-expiry@example.com',
          code: '000000',
          newPassword: 'NewPassword1!',
        }),
      }),
      true
    );

    // Advance past 900s lockout -> retrying with invalidated token must return 400 and NOT re-lock
    currentNow = new Date(currentNow.getTime() + 901_000);
    const resetPostExpiry = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.5.0.9' },
      body: JSON.stringify({
        identifier: 'reset-expiry@example.com',
        code: '123456',
        newPassword: 'NewPassword1!',
      }),
    });
    assert.equal(resetPostExpiry.status, 400);
    const afterReset = store.getUsers().find((u) => u.id === 50)!;
    assert.equal(afterReset.resetFailedAttempts, 5);
    assert.equal(afterReset.resetTokenHash, null);

    const resetRecovery = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.5.0.10' },
      body: JSON.stringify({ identifier: 'reset-expiry@example.com' }),
    });
    assert.equal(resetRecovery.status, 200);
    const recoveredResetUser = store.getUsers().find((u) => u.id === 50)!;
    assert.equal(recoveredResetUser.resetFailedAttempts, 0);
    assert.ok(recoveredResetUser.resetTokenHash);

    // 2. Trigger 5 wrong attempts on /email-change/confirm -> post-expiry returns 400 and /email-change/request succeeds
    await trigger5(() =>
      fetch(`${baseUrl}/api/account/email-change/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '000000' }),
      })
    );
    currentNow = new Date(currentNow.getTime() + 901_000);
    const emailConfirmPostExpiry = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '234567' }),
    });
    assert.equal(emailConfirmPostExpiry.status, 400);
    assert.equal(store.getUsers().find((u) => u.id === 50)!.pendingEmailFailedAttempts, 5);

    const emailReqAfterExpiry = await fetch(`${baseUrl}/api/account/email-change/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newEmail: 'fresh-expiry@example.com' }),
    });
    assert.equal(emailReqAfterExpiry.status, 200);
    assert.equal(store.getUsers().find((u) => u.id === 50)!.pendingEmailFailedAttempts, 0);

    // 3. Trigger 5 wrong attempts on /phone-change/confirm -> post-expiry returns 400 and /phone-change/request succeeds
    await trigger5(() =>
      fetch(`${baseUrl}/api/account/phone-change/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '000000' }),
      })
    );
    currentNow = new Date(currentNow.getTime() + 901_000);
    const phoneConfirmPostExpiry = await fetch(`${baseUrl}/api/account/phone-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '345678' }),
    });
    assert.equal(phoneConfirmPostExpiry.status, 400);
    assert.equal(store.getUsers().find((u) => u.id === 50)!.pendingPhoneFailedAttempts, 5);

    const phoneReqAfterExpiry = await fetch(`${baseUrl}/api/account/phone-change/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPhone: '9666655555' }),
    });
    assert.equal(phoneReqAfterExpiry.status, 200);
    assert.equal(store.getUsers().find((u) => u.id === 50)!.pendingPhoneFailedAttempts, 0);
  } finally {
    await closeServer(server);
  }
});

test('email and +91 phone share one per-account rate-limit quota and 10-digit emails never collide with phone accounts', async () => {
  const currentNow = new Date('2026-11-26T12:00:00.000Z');
  const sentEmails: Array<{ to: string; text: string }> = [];
  const store = createMemoryOtpGuardStore(
    [
      {
        id: 60,
        email: 'target@example.com',
        phone: '9876543210',
        role: 'TENANT',
      },
    ],
    () => currentNow
  );

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
        PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        sentEmails.push({ to: payload.to, text: payload.text });
        return { sent: true, channel: 'console' };
      },
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. 10-digit email must NOT match or increment victim with phone 9876543210
    const spoofedEmailReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.6.0.1' },
      body: JSON.stringify({
        identifier: 'attacker9876543210@evil.com',
        code: '000000',
        newPassword: 'NewPassword1!',
      }),
    });
    assert.equal(spoofedEmailReset.status, 400);
    assert.equal(store.getUsers().find((u) => u.id === 60)!.resetFailedAttempts, 0);

    // 2. Exhausting forgot-password via email (3 requests) blocks +91<phone> for the same account
    for (let i = 1; i <= 3; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.6.1.${i}` },
        body: JSON.stringify({ identifier: 'target@example.com' }),
      });
      assert.equal(res.status, 200);
    }
    assert.equal(sentEmails.length, 3);

    const switchedToPhone = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.6.1.4' },
      body: JSON.stringify({ identifier: '+919876543210' }),
    });
    assert.equal(switchedToPhone.status, 200);
    assert.equal(switchedToPhone.headers.get('retry-after'), null);
    assert.equal(sentEmails.length, 3);
  } finally {
    await closeServer(server);
  }
});

test('password reset is enumeration-resistant, expires and consumes codes once, and serializes concurrent resets', async () => {
  let currentNow = new Date('2026-11-26T12:00:00.000Z');
  const sentEmails: string[] = [];
  const store = createMemoryOtpGuardStore(
    [
      { id: 80, email: 'first@example.com', role: 'OWNER' },
      { id: 81, email: 'second@example.com', role: 'OWNER' },
      {
        id: 82,
        email: 'expired@example.com',
        role: 'OWNER',
        resetTokenHash: hashPasswordResetOtp(
          { userId: 82, otp: '111111' },
          {
            SESSION_SECRET: TEST_SESSION_SECRET,
            PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
          } as NodeJS.ProcessEnv
        ),
        resetTokenExpiresAt: new Date(currentNow.getTime() - 1),
      },
      {
        id: 83,
        email: 'concurrent@example.com',
        role: 'OWNER',
        resetTokenHash: hashPasswordResetOtp(
          { userId: 83, otp: '222222' },
          {
            SESSION_SECRET: TEST_SESSION_SECRET,
            PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
          } as NodeJS.ProcessEnv
        ),
        resetTokenExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
      },
    ],
    () => currentNow
  );
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
        PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        sentEmails.push(payload.to);
        return { sent: true, channel: 'console' };
      },
      revokeAllUserSessions: async () => {},
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  const forgot = (identifier: string, ip: string) =>
    fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify({ identifier }),
    });
  const reset = (identifier: string, code: string, ip: string) =>
    fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify({ identifier, code, newPassword: 'NewPassword1!' }),
    });

  try {
    const first = await forgot('first@example.com', '10.7.0.1');
    const second = await forgot('second@example.com', '10.7.0.1');
    const unknown = await forgot('unknown@example.com', '10.7.0.1');
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(unknown.status, 200);
    const firstBody = await first.json();
    const secondBody = await second.json();
    const unknownBody = await unknown.json();
    assert.deepEqual(firstBody, secondBody);
    assert.deepEqual(secondBody, unknownBody);
    assert.deepEqual(sentEmails, ['first@example.com', 'second@example.com']);

    const expiredKnown = await reset('expired@example.com', '111111', '10.7.0.2');
    const unknownReset = await reset('unknown@example.com', '111111', '10.7.0.3');
    assert.equal(expiredKnown.status, 400);
    assert.equal(unknownReset.status, 400);
    assert.deepEqual(await expiredKnown.json(), await unknownReset.json());
    assert.equal(store.getUsers().find((user) => user.id === 82)?.resetFailedAttempts, 1);

    const concurrent = await Promise.all([
      reset('concurrent@example.com', '222222', '10.7.0.4'),
      reset('concurrent@example.com', '222222', '10.7.0.5'),
    ]);
    assert.deepEqual(
      concurrent.map((response) => response.status).sort(),
      [200, 400],
      'Exactly one concurrent reset may consume the code'
    );
    assert.equal(store.getUsers().find((user) => user.id === 83)?.tokenVersion, 2);
    assert.equal(store.getUsers().find((user) => user.id === 83)?.resetTokenHash, null);
  } finally {
    await closeServer(server);
  }
});

test('Firebase and HMAC application sessions share revocation, token-version, and platform-admin enforcement', async () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.SESSION_SECRET = 'auth-session-revocation-test-secret';
  process.env.NODE_ENV = 'test';

  try {
    const [{ createRequireAuth, createRequirePlatformAdmin, resolveAuthUser }, { PLATFORM_ORG_SLUG }] =
      await Promise.all([
        import('../../middleware/auth.ts'),
        import('../../lib/platformAuth.ts'),
      ]);
    const userId = 70;
    const organizationId = 700;
    const googleSid = '123e4567-e89b-42d3-a456-426614174070';
    const hmacSid = '123e4567-e89b-42d3-a456-426614174071';
    const logoutSid = '123e4567-e89b-42d3-a456-426614174072';
    const mismatchSid = '123e4567-e89b-42d3-a456-426614174075';
    const store = createMemoryOtpGuardStore([
      {
        id: userId,
        uid: 'firebase-admin-70',
        organizationId,
        email: 'platform-admin@example.com',
        role: 'ADMIN',
        tokenVersion: 1,
      },
    ]);
    const activeSessions = new Set(
      [`${userId}:${googleSid}`, `${userId}:${hmacSid}`, `${userId}:${logoutSid}`, `${userId}:${mismatchSid}`]
    );
    let omitTokenVersion = false;

    const resolveForTest = (req: Parameters<typeof resolveAuthUser>[0]) =>
      resolveAuthUser(req, {
        loadUser: async (id, expectedTokenVersion) => {
          const user = store.getUsers().find((candidate) => candidate.id === id);
          if (
            !user ||
            !user.isActive ||
            user.role !== 'ADMIN' ||
            user.tokenVersion !== expectedTokenVersion
          ) {
            return null;
          }
          return {
            id: user.id,
            organizationId: user.organizationId,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: 'ADMIN',
            assignedPropertyIds: [],
            tokenVersion: omitTokenVersion ? undefined : user.tokenVersion,
          };
        },
        isSessionActive: async (id, sessionId) => activeSessions.has(`${id}:${sessionId}`),
      });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/auth',
      createAuthRouter({
        otpGuard: store,
        resolveAuth: resolveForTest,
        revokeFirebaseTokens: async () => ({ ok: true }),
        revokeSession: async (id, sessionId) => {
          activeSessions.delete(`${id}:${sessionId}`);
        },
        revokeAllUserSessions: async (id) => {
          for (const key of activeSessions) {
            if (key.startsWith(`${id}:`)) activeSessions.delete(key);
          }
        },
        recordAudit: async () => {},
      })
    );

    const platformRouter = express.Router();
    platformRouter.get(
      '/pricing-versions',
      createRequireAuth(resolveForTest),
      createRequirePlatformAdmin(async () => PLATFORM_ORG_SLUG),
      (_req, res) => res.json({ ok: true })
    );
    app.use('/api/platform', platformRouter);

    const { server, baseUrl } = await startServer(app);
    const tokenFor = (sid: string, tokenVersion: number, am: 'SESSION' | 'GOOGLE') =>
      signSessionToken({
        userId,
        organizationId,
        role: 'ADMIN',
        sid,
        tv: tokenVersion,
        am,
      });

    try {
      const googleToken = tokenFor(googleSid, 1, 'GOOGLE');
      const hmacToken = tokenFor(hmacSid, 1, 'SESSION');
      const platformRequest = (token: string) =>
        fetch(`${baseUrl}/api/platform/pricing-versions`, {
          headers: { Authorization: `Bearer ${token}` },
        });

      assert.equal((await platformRequest(googleToken)).status, 200);
      assert.equal((await platformRequest(hmacToken)).status, 200);

      const missingSession = await platformRequest(
        tokenFor('123e4567-e89b-42d3-a456-426614174073', 1, 'GOOGLE')
      );
      assert.equal(missingSession.status, 401);
      assert.equal((await platformRequest(tokenFor(mismatchSid, 2, 'GOOGLE'))).status, 401);

      omitTokenVersion = true;
      assert.equal((await platformRequest(hmacToken)).status, 401);
      omitTokenVersion = false;

      await store.withLockedUser({ kind: 'id', userId }, async (_user, updateUser) => {
        await updateUser({ isActive: false });
      });
      assert.equal((await platformRequest(googleToken)).status, 401);
      await store.withLockedUser({ kind: 'id', userId }, async (_user, updateUser) => {
        await updateUser({ isActive: true });
      });

      const logoutToken = tokenFor(logoutSid, 1, 'SESSION');
      const logoutResponse = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${logoutToken}` },
      });
      assert.equal(logoutResponse.status, 200);
      assert.equal((await platformRequest(logoutToken)).status, 401);

      const logoutAllResponse = await fetch(`${baseUrl}/api/auth/logout-all`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${googleToken}` },
      });
      assert.equal(logoutAllResponse.status, 200);
      assert.equal(store.getUsers().find((user) => user.id === userId)?.tokenVersion, 2);
      assert.equal((await platformRequest(googleToken)).status, 401);
      assert.equal((await platformRequest(hmacToken)).status, 401);

      const staleVersionToken = tokenFor(
        '123e4567-e89b-42d3-a456-426614174074',
        1,
        'GOOGLE'
      );
      assert.equal((await platformRequest(staleVersionToken)).status, 401);
    } finally {
      await closeServer(server);
    }
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test('SEC-01: forgot-password and reset-password fail closed with 503 when PGDESK_RESET_OTP_HMAC_KEY is missing or equals SESSION_SECRET without leaking secrets', async () => {
  const store = createMemoryOtpGuardStore([{ id: 90, email: 'failclosed@example.com', role: 'OWNER' }]);
  const capturedLogs: string[] = [];
  const origError = console.error;
  const origLog = console.log;
  const origWarn = console.warn;
  console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));

  const appMissing = express();
  appMissing.use(express.json());
  appMissing.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async () => ({ sent: true, channel: 'console' }),
    })
  );

  const appColliding = express();
  appColliding.use(express.json());
  appColliding.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
        PGDESK_RESET_OTP_HMAC_KEY: TEST_SESSION_SECRET,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async () => ({ sent: true, channel: 'console' }),
    })
  );

  const s1 = await startServer(appMissing);
  const s2 = await startServer(appColliding);
  try {
    for (const baseUrl of [s1.baseUrl, s2.baseUrl]) {
      const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'failclosed@example.com' }),
      });
      assert.equal(forgotRes.status, 503);
      const forgotText = await forgotRes.text();
      assert.ok(!forgotText.includes(TEST_SESSION_SECRET));
      assert.ok(!forgotText.includes('PGDESK_RESET_OTP_HMAC_KEY'));

      const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: 'failclosed@example.com',
          code: '123456',
          newPassword: 'NewPassword1!',
        }),
      });
      assert.equal(resetRes.status, 503);
      const resetText = await resetRes.text();
      assert.ok(!resetText.includes(TEST_SESSION_SECRET));
      assert.ok(!resetText.includes('PGDESK_RESET_OTP_HMAC_KEY'));
    }

    const joinedLogs = capturedLogs.join('\n');
    assert.ok(!joinedLogs.includes(TEST_SESSION_SECRET));
    assert.equal(store.getUsers().find((u) => u.id === 90)?.resetTokenHash, null);
  } finally {
    console.error = origError;
    console.log = origLog;
    console.warn = origWarn;
    await closeServer(s1.server);
    await closeServer(s2.server);
  }
});

test('SEC-01: password reset uses versioned HMAC, rejects legacy SHA/malformed/wrong-user/replaced codes, supports key rotation, and avoids log/API leaks', async () => {
  let currentNow = new Date('2026-11-26T12:00:00.000Z');
  const key1 = crypto.randomBytes(32).toString('base64url');
  const key2 = crypto.randomBytes(32).toString('base64url');
  let activeEnv: NodeJS.ProcessEnv = {
    AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: key1,
    PGDESK_RESET_OTP_HMAC_KEY_ID: 'k1',
  };
  let emailShouldSend = true;
  const sentEmails: Array<{ to: string; text: string }> = [];
  const capturedLogs: string[] = [];
  const origError = console.error;
  const origLog = console.log;
  const origWarn = console.warn;
  console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));

  const store = createMemoryOtpGuardStore(
    [
      {
        id: 100,
        email: 'alice@example.com',
        phone: '9800000100',
        role: 'OWNER',
        tokenVersion: 1,
      },
      {
        id: 101,
        email: 'bob@example.com',
        phone: '9800000101',
        role: 'OWNER',
        tokenVersion: 1,
      },
      {
        id: 102,
        email: 'legacy@example.com',
        role: 'OWNER',
        resetTokenHash: hashToken('654321'),
        resetTokenExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
      {
        id: 103,
        email: 'malformed@example.com',
        role: 'OWNER',
        resetTokenHash: 'not-a-valid-hmac-digest',
        resetTokenExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
    ],
    () => currentNow
  );

  // Override env dynamically on router via a mutable proxy object so we can test key rotation seamlessly
  const dynamicEnv = new Proxy({} as NodeJS.ProcessEnv, {
    get(_t, prop) {
      return activeEnv[prop as keyof NodeJS.ProcessEnv];
    },
  });

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: dynamicEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        if (!emailShouldSend) return { sent: false, channel: 'console' };
        sentEmails.push({ to: payload.to, text: payload.text });
        return { sent: true, channel: 'console' };
      },
      revokeAllUserSessions: async () => {},
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Legacy 64-hex SHA-256 and malformed digests must be rejected (no legacy fallback)
    const legacyRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.1' },
      body: JSON.stringify({ identifier: 'legacy@example.com', code: '654321', newPassword: 'NewPassword1!' }),
    });
    assert.equal(legacyRes.status, 400);
    assert.equal(store.getUsers().find((u) => u.id === 102)?.resetFailedAttempts, 1);

    const malformedRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.2' },
      body: JSON.stringify({ identifier: 'malformed@example.com', code: '654321', newPassword: 'NewPassword1!' }),
    });
    assert.equal(malformedRes.status, 400);
    assert.equal(store.getUsers().find((u) => u.id === 103)?.resetFailedAttempts, 1);

    // 2. Delivery failure rolls back resetTokenHash and logs no OTP/digest
    emailShouldSend = false;
    const failedSendRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.3' },
      body: JSON.stringify({ identifier: 'alice@example.com' }),
    });
    assert.equal(failedSendRes.status, 200);
    assert.equal(store.getUsers().find((u) => u.id === 100)?.resetTokenHash, null);
    emailShouldSend = true;

    // 3. Issue OTP #1 for Alice -> verify stored digest format, then issue OTP #2 -> OTP #1 is replaced
    const f1 = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.4' },
      body: JSON.stringify({ identifier: 'alice@example.com' }),
    });
    assert.equal(f1.status, 200);
    const f1Body = await f1.text();
    const code1 = sentEmails[0].text.match(/\b(\d{6})\b/)![1];
    const hash1 = store.getUsers().find((u) => u.id === 100)!.resetTokenHash!;
    assert.match(hash1, /^hmac-sha256:v1:k1:[0-9a-f]{64}$/);
    assert.ok(!f1Body.includes(code1) && !f1Body.includes(hash1));

    const f2 = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.5' },
      body: JSON.stringify({ identifier: 'alice@example.com' }),
    });
    assert.equal(f2.status, 200);
    const code2 = sentEmails[1].text.match(/\b(\d{6})\b/)![1];
    const hash2 = store.getUsers().find((u) => u.id === 100)!.resetTokenHash!;

    if (code1 !== code2) {
      const oldReplacedRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.6' },
        body: JSON.stringify({ identifier: 'alice@example.com', code: code1, newPassword: 'NewPassword1!' }),
      });
      assert.equal(oldReplacedRes.status, 400);
    }

    // 4. Wrong-account check: Alice's OTP cannot reset Bob even if Bob has identical digest/code attempt
    const wrongAccountRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.7' },
      body: JSON.stringify({ identifier: 'bob@example.com', code: code2, newPassword: 'NewPassword1!' }),
    });
    assert.equal(wrongAccountRes.status, 400);

    // 5. Key rotation: rotate active key to k2 while keeping k1 in PGDESK_RESET_OTP_HMAC_KEYS -> Alice's k1 code still validates!
    activeEnv = {
      AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
      SESSION_SECRET: TEST_SESSION_SECRET,
      PGDESK_RESET_OTP_HMAC_KEY: key2,
      PGDESK_RESET_OTP_HMAC_KEY_ID: 'k2',
      PGDESK_RESET_OTP_HMAC_KEYS: JSON.stringify({ k1: key1 }),
    };
    const rotatedResetOk = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.8' },
      body: JSON.stringify({ identifier: 'alice@example.com', code: code2, newPassword: 'NewPassword1!' }),
    });
    assert.equal(rotatedResetOk.status, 200);
    const rotatedBody = await rotatedResetOk.text();
    assert.ok(!rotatedBody.includes(code2) && !rotatedBody.includes(hash2));
    assert.equal(store.getUsers().find((u) => u.id === 100)?.tokenVersion, 2);

    // 6. New OTP issued after rotation uses k2, and removing k1 rejects any k1 digest
    const fBob = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.9.0.9' },
      body: JSON.stringify({ identifier: 'bob@example.com' }),
    });
    assert.equal(fBob.status, 200);
    const bobHash = store.getUsers().find((u) => u.id === 101)!.resetTokenHash!;
    assert.match(bobHash, /^hmac-sha256:v1:k2:[0-9a-f]{64}$/);

    // Verify no OTP or digest ever reached console logs
    const joinedLogs = capturedLogs.join('\n');
    for (const secretText of [code1, code2, hash1, hash2, bobHash, key1, key2]) {
      assert.ok(!joinedLogs.includes(secretText));
    }
  } finally {
    console.error = origError;
    console.log = origLog;
    console.warn = origWarn;
    await closeServer(server);
  }
});

test('SEC-01: duplicate non-unique phone lookup is deterministic for single active user and fails safely on ambiguous active phone matches', async () => {
  const currentNow = new Date('2026-11-26T12:00:00.000Z');
  const sentEmails: string[] = [];
  const store = createMemoryOtpGuardStore(
    [
      // Scenario A: Inactive user (id 110) + single active user (id 111) share phone 9911111111
      { id: 110, email: 'inactive-old@example.com', phone: '9911111111', isActive: false, role: 'TENANT' },
      { id: 111, email: 'active-owner@example.com', phone: '9911111111', isActive: true, role: 'OWNER' },
      // Scenario B: Two active users (id 112, id 113) share phone 9922222222 -> ambiguous, must fail safely
      { id: 112, email: 'dup-a@example.com', phone: '9922222222', isActive: true, role: 'TENANT' },
      { id: 113, email: 'dup-b@example.com', phone: '9922222222', isActive: true, role: 'TENANT' },
    ],
    () => currentNow
  );

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: {
        AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
        SESSION_SECRET: TEST_SESSION_SECRET,
        PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
      } as NodeJS.ProcessEnv,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        sentEmails.push(payload.to);
        return { sent: true, channel: 'console' };
      },
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Scenario A: deterministically selects active user 111
    const singleActiveForgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.10.0.1' },
      body: JSON.stringify({ identifier: '9911111111' }),
    });
    assert.equal(singleActiveForgot.status, 200);
    assert.deepEqual(sentEmails, ['active-owner@example.com']);
    assert.equal(store.getUsers().find((u) => u.id === 110)?.resetTokenHash, null);
    assert.ok(store.getUsers().find((u) => u.id === 111)?.resetTokenHash);

    // Scenario B: ambiguous active phone match fails safely without issuing OTP or mutating either account
    const ambiguousForgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.10.0.2' },
      body: JSON.stringify({ identifier: '+919922222222' }),
    });
    assert.equal(ambiguousForgot.status, 200);
    assert.deepEqual(sentEmails, ['active-owner@example.com']);
    assert.equal(store.getUsers().find((u) => u.id === 112)?.resetTokenHash, null);
    assert.equal(store.getUsers().find((u) => u.id === 113)?.resetTokenHash, null);

    // Exact email lookup for dup-a still works unambiguously
    const exactEmailForgot = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.10.0.3' },
      body: JSON.stringify({ identifier: 'dup-a@example.com' }),
    });
    assert.equal(exactEmailForgot.status, 200);
    assert.deepEqual(sentEmails, ['active-owner@example.com', 'dup-a@example.com']);
    assert.ok(store.getUsers().find((u) => u.id === 112)?.resetTokenHash);
    assert.equal(store.getUsers().find((u) => u.id === 113)?.resetTokenHash, null);
  } finally {
    await closeServer(server);
  }
});

test('SEC-01: reset-password executes revokeAllUserSessions atomically inside withLockedUser transaction', async () => {
  const currentNow = new Date('2026-11-26T12:00:00.000Z');
  const env = {
    AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;

  let committedUser: OtpGuardUserRecord = {
    id: 120,
    uid: null,
    organizationId: 1,
    name: 'Tx User',
    email: 'tx-reset@example.com',
    phone: null,
    photoUrl: null,
    passwordHash: 'old-hash',
    role: 'OWNER' as const,
    assignedPropertyIds: [],
    isActive: true,
    emailVerified: true,
    phoneVerified: false,
    emailVerificationTokenHash: null,
    emailVerificationExpiresAt: null,
    tokenVersion: 1,
    lastLoginAt: null,
    notificationPrefs: {
      hostelNotices: true,
      rentReminders: true,
      complaintUpdates: true,
      securityAlerts: true,
    },
    pendingEmail: null,
    pendingEmailCodeHash: null,
    pendingEmailExpiresAt: null,
    pendingEmailFailedAttempts: 0,
    pendingEmailLockedUntil: null,
    pendingPhone: null,
    pendingPhoneCodeHash: null,
    pendingPhoneExpiresAt: null,
    pendingPhoneFailedAttempts: 0,
    pendingPhoneLockedUntil: null,
    otpCodeHash: null,
    otpExpiresAt: null,
    otpFailedAttempts: 0,
    otpLockedUntil: null,
    resetTokenHash: hashPasswordResetOtp({ userId: 120, otp: '135790' }, env),
    resetTokenExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
    resetFailedAttempts: 0,
    resetLockedUntil: null,
    deleteAccountCodeHash: null,
    deleteAccountExpiresAt: null,
    deleteAccountFailedAttempts: 0,
    deleteAccountLockedUntil: null,
    createdAt: currentNow,
    updatedAt: currentNow,
  };

  const fakeTx = { marker: 'tx-120' } as unknown as OtpGuardTransaction;
  const seenTx: unknown[] = [];
  let shouldFailRevocation = true;

  const transactionalStore: OtpGuardStore = {
    async checkRateLimit() {
      return true;
    },
    async withLockedUser(_lookup, fn) {
      let staged = { ...committedUser };
      const result = await fn(
        { ...staged },
        async (patch) => {
          staged = { ...staged, ...patch };
          return { ...staged };
        },
        fakeTx
      );
      committedUser = staged;
      return result;
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: transactionalStore,
      now: () => currentNow,
      env,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      revokeAllUserSessions: async (_userId, _now, tx) => {
        seenTx.push(tx);
        if (shouldFailRevocation) {
          throw new Error('session revocation failure');
        }
      },
      recordAudit: async () => {},
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Failure inside revokeAllUserSessions aborts withLockedUser so committedUser is rolled back (unchanged)
    const failRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'tx-reset@example.com',
        code: '135790',
        newPassword: 'NewPassword1!',
      }),
    });
    assert.equal(failRes.status, 500);
    assert.equal(committedUser.tokenVersion, 1);
    assert.equal(committedUser.passwordHash, 'old-hash');
    assert.ok(committedUser.resetTokenHash);

    // Success passes the active tx into revokeAllUserSessions and commits atomically
    shouldFailRevocation = false;
    const okRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'tx-reset@example.com',
        code: '135790',
        newPassword: 'NewPassword1!',
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(committedUser.tokenVersion, 2);
    assert.equal(committedUser.resetTokenHash, null);
    assert.equal(seenTx.length, 2);
    assert.equal(seenTx[0], fakeTx);
    assert.equal(seenTx[1], fakeTx);
  } finally {
    await closeServer(server);
  }
});

test('SEC-01: /verify-otp, /email-change/*, and /phone-change/* reject legacy SHA-256 hashes, reject cross-purpose HMACs, and fail closed 503 when misconfigured', async () => {
  const currentNow = new Date('2026-11-26T12:00:00.000Z');
  const validEnv = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_SMS_OTP_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;

  const store = createMemoryOtpGuardStore(
    [
      {
        id: 201,
        email: 'legacy-otp@example.com',
        role: 'TENANT',
        otpCodeHash: hashToken('654321'),
        otpExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingEmail: 'new-legacy@example.com',
        pendingEmailCodeHash: hashToken('111222'),
        pendingEmailExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingPhone: '9123456789',
        pendingPhoneCodeHash: hashToken('333444'),
        pendingPhoneExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
      {
        id: 202,
        email: 'cross-purpose@example.com',
        role: 'TENANT',
        otpCodeHash: hashAccountOtp(
          { userId: 202, otp: '654321', purpose: EMAIL_CHANGE_OTP_PURPOSE },
          validEnv
        ),
        otpExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingEmail: 'cross-email@example.com',
        pendingEmailCodeHash: hashAccountOtp(
          { userId: 202, otp: '111222', purpose: PHONE_CHANGE_OTP_PURPOSE },
          validEnv
        ),
        pendingEmailExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
        pendingPhone: '9123456780',
        pendingPhoneCodeHash: hashAccountOtp(
          { userId: 202, otp: '333444', purpose: ACCOUNT_OTP_VERIFY_PURPOSE },
          validEnv
        ),
        pendingPhoneExpiresAt: new Date('2026-11-26T13:00:00.000Z'),
      },
    ],
    () => currentNow
  );

  const appValid = express();
  appValid.use(express.json());
  appValid.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: validEnv,
      ensureReady: async () => {},
      recordAudit: async () => {},
    })
  );
  appValid.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      now: () => currentNow,
      env: validEnv,
      authMiddleware: (req: AuthRequest, _res, next) => {
        const userId = Number(req.headers['x-test-user'] || 201);
        const u = store.getUsers().find((x) => x.id === userId)!;
        req.user = {
          id: u.id,
          organizationId: u.organizationId,
          name: u.name,
          email: u.email,
          phone: u.phone,
          role: 'TENANT',
          assignedPropertyIds: [],
        };
        next();
      },
      checkEmailConflict: async () => false,
      isEmailConfigured: () => true,
      sendEmail: async () => ({ sent: true, channel: 'console' }),
      recordAudit: async () => {},
    })
  );

  const missingKeyEnv = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_SMS_OTP_ENABLED: 'true',
    SESSION_SECRET: TEST_SESSION_SECRET,
  } as NodeJS.ProcessEnv;

  const appMisconfigured = express();
  appMisconfigured.use(express.json());
  appMisconfigured.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env: missingKeyEnv,
      ensureReady: async () => {},
    })
  );
  appMisconfigured.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      now: () => currentNow,
      env: missingKeyEnv,
      authMiddleware: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 201,
          organizationId: 1,
          name: 'Legacy User',
          email: 'legacy-otp@example.com',
          phone: null,
          role: 'TENANT',
          assignedPropertyIds: [],
        };
        next();
      },
      checkEmailConflict: async () => false,
    })
  );

  const sValid = await startServer(appValid);
  const sBad = await startServer(appMisconfigured);
  try {
    // Reject legacy SHA-256 hashes (user 201)
    assert.equal(
      (
        await fetch(`${sValid.baseUrl}/api/auth/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'legacy-otp@example.com', otp: '654321' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${sValid.baseUrl}/api/account/email-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '201' },
          body: JSON.stringify({ code: '111222' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${sValid.baseUrl}/api/account/phone-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '201' },
          body: JSON.stringify({ code: '333444' }),
        })
      ).status,
      400
    );

    // Reject cross-purpose HMAC digests (user 202)
    assert.equal(
      (
        await fetch(`${sValid.baseUrl}/api/auth/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'cross-purpose@example.com', otp: '654321' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${sValid.baseUrl}/api/account/email-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '202' },
          body: JSON.stringify({ code: '111222' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${sValid.baseUrl}/api/account/phone-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-test-user': '202' },
          body: JSON.stringify({ code: '333444' }),
        })
      ).status,
      400
    );

    // /email-change/request and /phone-change/request store HMAC digests (not raw SHA-256)
    const reqEmail = await fetch(`${sValid.baseUrl}/api/account/email-change/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '202' },
      body: JSON.stringify({ newEmail: 'hmac-new@example.com' }),
    });
    assert.equal(reqEmail.status, 200);
    assert.match(
      store.getUsers().find((u) => u.id === 202)?.pendingEmailCodeHash || '',
      /^hmac-sha256:v1:k1:[0-9a-f]{64}$/
    );

    const reqPhone = await fetch(`${sValid.baseUrl}/api/account/phone-change/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': '202' },
      body: JSON.stringify({ newPhone: '9888811111' }),
    });
    assert.equal(reqPhone.status, 200);
    assert.match(
      store.getUsers().find((u) => u.id === 202)?.pendingPhoneCodeHash || '',
      /^hmac-sha256:v1:k1:[0-9a-f]{64}$/
    );

    // Fail closed with 503 when enabled without PGDESK_RESET_OTP_HMAC_KEY
    assert.equal(
      (
        await fetch(`${sBad.baseUrl}/api/auth/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'legacy-otp@example.com', otp: '654321' }),
        })
      ).status,
      503
    );
    assert.equal(
      (
        await fetch(`${sBad.baseUrl}/api/account/email-change/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newEmail: 'another@example.com' }),
        })
      ).status,
      503
    );
    assert.equal(
      (
        await fetch(`${sBad.baseUrl}/api/account/email-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: '111222' }),
        })
      ).status,
      503
    );
    assert.equal(
      (
        await fetch(`${sBad.baseUrl}/api/account/phone-change/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newPhone: '9888822222' }),
        })
      ).status,
      503
    );
    assert.equal(
      (
        await fetch(`${sBad.baseUrl}/api/account/phone-change/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: '333444' }),
        })
      ).status,
      503
    );
  } finally {
    await closeServer(sValid.server);
    await closeServer(sBad.server);
  }
});

test('login blocks unverified OWNER, MANAGER, and TENANT accounts; forgot-password skips unverified users; request-otp enforces 30s cooldown & rejects disposable email; email-change notifies previous email', async () => {
  const { hashPassword } = await import('../../lib/security.ts');
  let currentNow = new Date('2026-12-10T10:00:00.000Z');
  const sentEmails: Array<{ to: string; subject: string }> = [];
  const securityNotifications: Array<{ recipient: unknown; subject: unknown }> = [];

  const env = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
    EMAIL_FROM: 'PGMantra <noreply@pgmantra.in>',
    RESEND_API_KEY: 're_test_dummy',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;

  const passwordHash = hashPassword('StrongPass@123');
  const store = createMemoryOtpGuardStore(
    [
      {
        id: 401,
        organizationId: 10,
        name: 'Unverified Owner',
        email: 'unverified.owner@example.com',
        phone: '9876543210',
        role: 'OWNER',
        emailVerified: false,
      },
      {
        id: 402,
        organizationId: 10,
        name: 'Unverified Manager',
        email: 'unverified.manager@example.com',
        phone: '9876543211',
        role: 'MANAGER',
        emailVerified: false,
      },
      {
        id: 403,
        organizationId: 10,
        name: 'Unverified Tenant',
        email: 'unverified.tenant@example.com',
        phone: '9876543212',
        role: 'TENANT',
        emailVerified: false,
      },
      {
        id: 404,
        organizationId: 10,
        name: 'Verified User',
        email: 'old@example.com',
        phone: '9876543213',
        role: 'OWNER',
        emailVerified: true,
        pendingEmail: 'new@example.com',
        pendingEmailCodeHash: hashAccountOtp(
          { userId: 404, otp: '445566', purpose: EMAIL_CHANGE_OTP_PURPOSE },
          env
        ),
        pendingEmailExpiresAt: new Date('2026-12-10T10:30:00.000Z'),
      },
    ],
    () => currentNow
  );

  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        sentEmails.push({ to: payload.to, subject: payload.subject });
        return { sent: true, channel: 'resend' as const };
      },
      findLoginCandidates: async (identifier) => {
        const user = store.getUsers().find((u) => (u.email ?? '').toLowerCase() === identifier.toLowerCase());
        if (!user) return [];
        return [
          {
            id: user.id,
            organizationId: user.organizationId,
            name: user.name,
            email: user.email,
            phone: user.phone,
            photoUrl: null,
            role: user.role,
            assignedPropertyIds: [],
            passwordHash,
            isActive: true,
            emailVerified: user.emailVerified,
            firebaseUid: null,
            otpCodeHash: null,
            otpExpiresAt: null,
            otpFailedAttempts: 0,
            otpLockedUntil: null,
            resetCodeHash: null,
            resetExpiresAt: null,
            resetFailedAttempts: 0,
            resetLockedUntil: null,
            pendingEmail: null,
            pendingEmailCodeHash: null,
            pendingEmailExpiresAt: null,
            emailChangeFailedAttempts: 0,
            emailChangeLockedUntil: null,
            pendingPhone: null,
            pendingPhoneCodeHash: null,
            pendingPhoneExpiresAt: null,
            phoneChangeFailedAttempts: 0,
            phoneChangeLockedUntil: null,
            tokenVersion: 1,
            notificationPrefs: null,
            lastLoginAt: null,
            createdAt: currentNow,
          },
        ] as never[];
      },
    })
  );
  app.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      now: () => currentNow,
      env,
      authMiddleware: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 404,
          organizationId: 10,
          name: 'Verified User',
          email: 'old@example.com',
          phone: '9876543213',
          role: 'OWNER',
          assignedPropertyIds: [],
        };
        next();
      },
      recordAudit: async () => {},
      enqueueSecurityNotification: async (input) => {
        securityNotifications.push({
          recipient: input.payloadJson?.recipient,
          subject: input.payloadJson?.subject,
        });
        return 1;
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Unverified OWNER, MANAGER, TENANT blocked from password login
    for (const email of [
      'unverified.owner@example.com',
      'unverified.manager@example.com',
      'unverified.tenant@example.com',
    ]) {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password: 'StrongPass@123' }),
      });
      assert.equal(loginRes.status, 403);
      const body = (await loginRes.json()) as { code: string; requiresOtp: boolean };
      assert.equal(body.code, 'EMAIL_NOT_VERIFIED');
      assert.equal(body.requiresOtp, true);
    }

    // /forgot-password returns generic 200 without sending email to unverified users
    const forgotUnverified = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'unverified.owner@example.com' }),
    });
    assert.equal(forgotUnverified.status, 200);
    assert.equal(sentEmails.length, 0);

    // /request-otp rejects disposable domains before cooldown/send
    const disposableRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'throwaway@yopmail.com' }),
    });
    assert.equal(disposableRes.status, 400);
    const disposableBody = (await disposableRes.json()) as { code: string };
    assert.equal(disposableBody.code, 'DISPOSABLE_EMAIL');

    // /request-otp enforces 30s cooldown per user
    const firstOtp = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unverified.owner@example.com' }),
    });
    assert.equal(firstOtp.status, 200);
    assert.equal(sentEmails.length, 1);

    const cooldownOtp = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unverified.owner@example.com' }),
    });
    assert.equal(cooldownOtp.status, 200);
    assert.equal(sentEmails.length, 1, '30s cooldown prevents duplicate OTP dispatch');

    currentNow = new Date(currentNow.getTime() + 31 * 1000);
    const afterCooldownOtp = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unverified.owner@example.com' }),
    });
    assert.equal(afterCooldownOtp.status, 200);
    assert.equal(sentEmails.length, 2);

    // Email change confirmation queues security notification to previous email
    const confirmEmailChange = await fetch(`${baseUrl}/api/account/email-change/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '445566' }),
    });
    assert.equal(confirmEmailChange.status, 200);
    assert.equal(securityNotifications.some((n) => n.recipient === 'old@example.com'), true);
  } finally {
    await closeServer(server);
  }
});

test('M1: /request-otp and /forgot-password report explicit Resend rejections as 503 while preserving nonexistent-user enumeration protection', async () => {
  const currentNow = new Date('2026-12-14T10:00:00.000Z');
  let outboxDispatchCount = 0;

  const env = {
    NODE_ENV: 'development',
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
    RESEND_API_KEY: 're_test_dummy',
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;

  const store = createMemoryOtpGuardStore(
    [
      {
        id: 501,
        organizationId: 10,
        name: 'Existing Owner',
        email: 'owner@example.com',
        phone: '9876543210',
        role: 'OWNER',
        emailVerified: true,
      },
    ],
    () => currentNow
  );

  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendOutboxEmail: async () => {
        outboxDispatchCount += 1;
        return { kind: 'rejected', channel: 'resend', status: 403 };
      },
      validateEmail: async (raw) => ({
        ok: true,
        normalizedEmail: raw.trim().toLowerCase(),
        domain: 'example.com',
        mxStatus: 'SKIPPED',
      }),
    })
  );
  app.use(
    '/api/account',
    createAccountRouter({
      otpGuard: store,
      now: () => currentNow,
      env: { ...env, RESEND_API_KEY: undefined },
      isEmailConfigured: () => false,
      authMiddleware: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 501,
          organizationId: 10,
          name: 'Existing Owner',
          email: 'owner@example.com',
          phone: '9876543210',
          role: 'OWNER',
          assignedPropertyIds: [],
        };
        next();
      },
      validateEmail: async (raw) => ({
        ok: true,
        normalizedEmail: raw.trim().toLowerCase(),
        domain: 'example.com',
        mxStatus: 'SKIPPED',
      }),
      checkEmailConflict: async () => false,
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const missingOtpRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'missing@example.com' }),
    });
    assert.equal(missingOtpRes.status, 200);
    assert.equal(outboxDispatchCount, 0);

    const rejectedOtpRes = await fetch(`${baseUrl}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    assert.equal(rejectedOtpRes.status, 503);
    const rejectedOtpBody = (await rejectedOtpRes.json()) as { code: string };
    assert.equal(rejectedOtpBody.code, 'EMAIL_DELIVERY_REJECTED');
    assert.equal(store.getUsers().find((u) => u.id === 501)?.otpCodeHash, null);

    const missingForgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'missing@example.com' }),
    });
    assert.equal(missingForgotRes.status, 200);

    const rejectedForgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'owner@example.com' }),
    });
    assert.equal(rejectedForgotRes.status, 503);
    const rejectedForgotBody = (await rejectedForgotRes.json()) as { code: string };
    assert.equal(rejectedForgotBody.code, 'EMAIL_DELIVERY_REJECTED');
    assert.equal(store.getUsers().find((u) => u.id === 501)?.resetTokenHash, null);

    const unconfiguredEmailChange = await fetch(`${baseUrl}/api/account/email-change/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newEmail: 'next@example.com', currentPassword: '' }),
    });
    assert.equal(unconfiguredEmailChange.status, 503);
    assert.equal(store.getUsers().find((u) => u.id === 501)?.pendingEmail, null);
    assert.equal(store.getUsers().find((u) => u.id === 501)?.pendingEmailCodeHash, null);
  } finally {
    await closeServer(server);
  }
});
