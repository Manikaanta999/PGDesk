import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  ACCOUNT_OTP_VERIFY_PURPOSE,
  deriveRateLimitKey,
  EMAIL_CHANGE_OTP_PURPOSE,
  generateSixDigitOtp,
  getResetOtpHmacKeyring,
  getSessionSecret,
  hashAccountOtp,
  hashPassword,
  hashPasswordResetOtp,
  hashToken,
  isDemoModeEnabled,
  isSessionRecordActive,
  isTokenVersionCurrent,
  isValidSessionId,
  PASSWORD_RESET_OTP_PURPOSE,
  PASSWORD_VERIFY_MAX_LENGTH,
  PHONE_CHANGE_OTP_PURPOSE,
  ResetOtpConfigError,
  signSessionToken,
  toUtcTimestampWithoutTimezone,
  validateSessionSecret,
  verifyAccountOtp,
  verifyPassword,
  verifyPasswordResetOtp,
  verifySessionToken,
} from './security.ts';

const VALID_SID = '123e4567-e89b-42d3-a456-426614174000';
const STRONG_SECRET = 'pgdesk-test-secret-' + 'x'.repeat(32);

function withSessionSecret<T>(value: string | undefined, nodeEnv: string | undefined, run: () => T): T {
  const previousSecret = process.env.SESSION_SECRET;
  const previousEnv = process.env.NODE_ENV;
  if (value === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = value;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  try {
    return run();
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  }
}

test('valid session signing and verification round-trips a valid sid', () => {
  withSessionSecret(STRONG_SECRET, 'test', () => {
    const token = signSessionToken({
      userId: 12,
      organizationId: 4,
      role: 'OWNER',
      sid: VALID_SID,
      tv: 3,
    });
    const parsed = verifySessionToken(token);
    assert.equal(parsed?.userId, 12);
    assert.equal(parsed?.organizationId, 4);
    assert.equal(parsed?.role, 'OWNER');
    assert.equal(parsed?.sid, VALID_SID);
  });
});

test('production secret validation rejects missing, weak and placeholder secrets', () => {
  assert.throws(
    () => validateSessionSecret({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    /required/i
  );
  assert.throws(
    () => validateSessionSecret({
      NODE_ENV: 'production',
      SESSION_SECRET: 'too-short',
    } as NodeJS.ProcessEnv),
    /32 bytes/i
  );
  assert.throws(
    () => validateSessionSecret({
      NODE_ENV: 'production',
      SESSION_SECRET: 'pgdesk-dev-session-secret-change-in-production-2026',
    } as NodeJS.ProcessEnv),
    /known placeholder/i
  );
  assert.throws(
    () => validateSessionSecret({
      NODE_ENV: 'production',
      SESSION_SECRET: 'replace-with-32-char-random-secret',
    } as NodeJS.ProcessEnv),
    /known placeholder/i
  );
});

test('production accepts a generated 32-byte canonical base64url secret', () => {
  const secret = crypto.randomBytes(32).toString('base64url');
  const env = {
    NODE_ENV: 'production',
    SESSION_SECRET: secret,
  } as NodeJS.ProcessEnv;

  assert.equal(validateSessionSecret(env), undefined);
  assert.equal(getSessionSecret(env), secret);
});

test('production cannot enable demo login', () => {
  const env = {
    NODE_ENV: 'production',
    SESSION_SECRET: crypto.randomBytes(32).toString('base64url'),
    ENABLE_DEMO_MODE: 'true',
  } as NodeJS.ProcessEnv;

  assert.equal(isDemoModeEnabled(env), false);
  assert.throws(() => validateSessionSecret(env), /ENABLE_DEMO_MODE must be disabled/i);
});

test('local authentication test mode always disables demo seeding', () => {
  assert.equal(
    isDemoModeEnabled({
      NODE_ENV: 'development',
      ENABLE_DEMO_MODE: 'true',
      PGDESK_AUTH_TEST_MODE: 'true',
    } as NodeJS.ProcessEnv),
    false
  );
});

test('production rejects malformed and non-canonical base64url secrets', () => {
  const secret = crypto.randomBytes(32).toString('base64url');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const lastCharacterIndex = alphabet.indexOf(secret.charAt(secret.length - 1));
  const nonCanonicalLastCharacter = alphabet[(lastCharacterIndex & ~3) | 1];
  const nonCanonical = `${secret.slice(0, -1)}${nonCanonicalLastCharacter}`;

  for (const invalidSecret of [`${secret}=`, `${secret}!`, ` ${secret}`, nonCanonical]) {
    assert.throws(
      () => validateSessionSecret({
        NODE_ENV: 'production',
        SESSION_SECRET: invalidSecret,
      } as NodeJS.ProcessEnv),
      /canonical base64url/i
    );
  }
});

test('production rejects canonical base64url secrets that decode to the wrong length', () => {
  for (const secret of [
    crypto.randomBytes(31).toString('base64url'),
    crypto.randomBytes(33).toString('base64url'),
  ]) {
    assert.throws(
      () => validateSessionSecret({
        NODE_ENV: 'production',
        SESSION_SECRET: secret,
      } as NodeJS.ProcessEnv),
      /exactly 32 bytes/i
    );
  }
});

test('development and test modes generate a cached 32-byte random secret', () => {
  for (const nodeEnv of ['development', 'test']) {
    const first = getSessionSecret({ NODE_ENV: nodeEnv } as NodeJS.ProcessEnv);
    const second = getSessionSecret({ NODE_ENV: nodeEnv } as NodeJS.ProcessEnv);
    assert.equal(first, second);
    assert.ok(Buffer.byteLength(first, 'utf8') >= 32);
  }
});

test('wrong secret rejects a signed token', () => {
  const token = withSessionSecret(STRONG_SECRET, 'test', () =>
    signSessionToken({
      userId: 1,
      organizationId: 1,
      role: 'MANAGER',
      sid: VALID_SID,
    })
  );
  withSessionSecret(STRONG_SECRET + '-different', 'test', () => {
    assert.equal(verifySessionToken(token), null);
  });
});

test('expired and malformed tokens are rejected', () => {
  withSessionSecret(STRONG_SECRET, 'test', () => {
    const expired = signSessionToken(
      {
        userId: 1,
        organizationId: 1,
        role: 'TENANT',
        sid: VALID_SID,
      },
      -1
    );
    assert.equal(verifySessionToken(expired), null);
    assert.equal(verifySessionToken('not-a-token'), null);
    assert.equal(verifySessionToken('bad.signature'), null);
  });
});

test('signature tampering is rejected', () => {
  withSessionSecret(STRONG_SECRET, 'test', () => {
    const token = signSessionToken({
      userId: 1,
      organizationId: 1,
      role: 'TENANT',
      sid: VALID_SID,
    });
    const [body, signature] = token.split('.');
    const replacement = signature[0] === 'A' ? 'B' : 'A';
    assert.equal(verifySessionToken(`${body}.${replacement}${signature.slice(1)}`), null);
  });
});

test('missing and empty sid values are rejected', () => {
  withSessionSecret(STRONG_SECRET, 'test', () => {
    const signRaw = (payload: Record<string, unknown>): string => {
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const signature = crypto
        .createHmac('sha256', STRONG_SECRET)
        .update(body)
        .digest('base64url');
      return `${body}.${signature}`;
    };
    const exp = Math.floor(Date.now() / 1000) + 60;
    assert.equal(
      verifySessionToken(signRaw({
        userId: 1,
        organizationId: 1,
        role: 'TENANT',
        exp,
      })),
      null
    );
    assert.equal(
      verifySessionToken(signRaw({
        userId: 1,
        organizationId: 1,
        role: 'TENANT',
        sid: '',
        exp,
      })),
      null
    );
    assert.equal(
      verifySessionToken(signRaw({
        userId: 1,
        organizationId: 1,
        role: 'TENANT',
        sid: VALID_SID,
        exp,
      })),
      null
    );
    assert.equal(
      verifySessionToken(signRaw({
        userId: 1,
        organizationId: 1,
        role: 'TENANT',
        sid: VALID_SID,
        tv: 0,
        exp,
      })),
      null
    );
    assert.equal(
      verifySessionToken(signRaw({
        userId: 1,
        organizationId: 1,
        role: 'TENANT',
        sid: VALID_SID,
        tv: '1',
        exp,
      })),
      null
    );
  });
});

test('valid sid format is accepted and invalid sid format is rejected', () => {
  assert.equal(isValidSessionId(VALID_SID), true);
  assert.equal(isValidSessionId(''), false);
  assert.equal(isValidSessionId('session-from-old-token'), false);
  assert.equal(isValidSessionId(undefined), false);
});

test('existing scrypt passwords remain verifiable and oversized passwords are rejected before scryptSync', () => {
  const password = 'existing-authorized-password';
  const passwordHash = hashPassword(password);

  assert.equal(verifyPassword(password, passwordHash), true);
  assert.equal(verifyPassword(`${password}-wrong`, passwordHash), false);
  assert.equal(verifyPassword('demo1234', hashPassword('demo1234')), true);

  const oversized = 'A'.repeat(PASSWORD_VERIFY_MAX_LENGTH + 1);
  assert.throws(() => hashPassword(oversized), /256/);
  assert.throws(() => hashPassword(''), /256/);
  assert.equal(verifyPassword(oversized, passwordHash), false);
  assert.equal(verifyPassword('A'.repeat(PASSWORD_VERIFY_MAX_LENGTH), hashPassword('A'.repeat(PASSWORD_VERIFY_MAX_LENGTH))), true);
});

test('hashAccountOtp and verifyAccountOtp enforce domain separation across account OTP purposes', () => {
  const key = crypto.randomBytes(32).toString('base64url');
  const env = {
    NODE_ENV: 'test',
    SESSION_SECRET: crypto.randomBytes(32).toString('base64url'),
    PGDESK_RESET_OTP_HMAC_KEY: key,
  } as NodeJS.ProcessEnv;

  const verifyHash = hashAccountOtp({ userId: 7, otp: '123456', purpose: ACCOUNT_OTP_VERIFY_PURPOSE }, env);
  const emailHash = hashAccountOtp({ userId: 7, otp: '123456', purpose: EMAIL_CHANGE_OTP_PURPOSE }, env);
  const phoneHash = hashAccountOtp({ userId: 7, otp: '123456', purpose: PHONE_CHANGE_OTP_PURPOSE }, env);

  assert.notEqual(verifyHash, emailHash);
  assert.notEqual(emailHash, phoneHash);
  assert.equal(verifyAccountOtp({ userId: 7, otp: '123456', storedHash: verifyHash, purpose: ACCOUNT_OTP_VERIFY_PURPOSE }, env), true);
  assert.equal(verifyAccountOtp({ userId: 7, otp: '123456', storedHash: verifyHash, purpose: EMAIL_CHANGE_OTP_PURPOSE }, env), false);
  assert.equal(verifyAccountOtp({ userId: 7, otp: '123456', storedHash: emailHash, purpose: PHONE_CHANGE_OTP_PURPOSE }, env), false);
  assert.equal(verifyAccountOtp({ userId: 7, otp: '123456', storedHash: phoneHash, purpose: PHONE_CHANGE_OTP_PURPOSE }, env), true);
});

test('revoked sessions and stale token versions remain inactive', () => {
  assert.equal(isSessionRecordActive({ revokedAt: null }), true);
  assert.equal(isSessionRecordActive({ revokedAt: new Date() }), false);
  assert.equal(isSessionRecordActive(undefined), false);
  assert.equal(isTokenVersionCurrent(4, 4), true);
  assert.equal(isTokenVersionCurrent(3, 4), false);
  assert.equal(isTokenVersionCurrent(undefined, 4), true);
});

test('sensitive rate-limit keys are keyed, scoped, deterministic, and do not contain identifiers', () => {
  const email = 'owner@example.com';
  const first = deriveRateLimitKey('forgot-password-account', email, STRONG_SECRET);

  assert.equal(first, deriveRateLimitKey('forgot-password-account', email, STRONG_SECRET));
  assert.notEqual(first, deriveRateLimitKey('reset-password-account', email, STRONG_SECRET));
  assert.notEqual(first, deriveRateLimitKey('forgot-password-account', email, `${STRONG_SECRET}-other`));
  assert.ok(!first.includes(email));
});

test('rate-limit timestamps stay UTC-naive under a non-UTC process timezone', () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Asia/Kolkata';

  try {
    const timestamp = new Date('2026-11-25T13:14:00.000Z');
    assert.equal(timestamp.getTimezoneOffset(), -330);
    assert.equal(toUtcTimestampWithoutTimezone(timestamp), '2026-11-25T13:14:00.000');
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test('generateSixDigitOtp produces full zero-padded 6-digit range 000000-999999', () => {
  let sawLeadingZero = false;
  for (let i = 0; i < 600; i += 1) {
    const code = generateSixDigitOtp();
    assert.match(code, /^\d{6}$/);
    if (code.startsWith('0')) {
      sawLeadingZero = true;
    }
  }
  assert.equal(sawLeadingZero, true, 'Expected leading-zero 6-digit OTPs in full 000000-999999 range');
});

test('getResetOtpHmacKeyring fails closed on missing, weak, placeholder, and SESSION_SECRET-colliding keys', () => {
  const sessionSecret = crypto.randomBytes(32).toString('base64url');
  const resetKey = crypto.randomBytes(32).toString('base64url');

  // Missing PGDESK_RESET_OTP_HMAC_KEY (never falls back to SESSION_SECRET)
  assert.throws(
    () => getResetOtpHmacKeyring({ NODE_ENV: 'development', SESSION_SECRET: sessionSecret } as NodeJS.ProcessEnv),
    ResetOtpConfigError
  );
  assert.throws(
    () => getResetOtpHmacKeyring({ NODE_ENV: 'production', SESSION_SECRET: sessionSecret } as NodeJS.ProcessEnv),
    ResetOtpConfigError
  );

  // Weak / low-diversity / placeholder keys
  for (const badKey of [
    '',
    'short-key',
    'a'.repeat(40),
    'replace-with-32-char-reset-otp-hmac-key',
    'REPLACE_WITH_32_BYTE_BASE64URL_RESET_OTP_HMAC_KEY',
    'change_me_to_something_longer_than_32',
  ]) {
    assert.throws(
      () =>
        getResetOtpHmacKeyring({
          NODE_ENV: 'test',
          SESSION_SECRET: sessionSecret,
          PGDESK_RESET_OTP_HMAC_KEY: badKey,
        } as NodeJS.ProcessEnv),
      ResetOtpConfigError
    );
  }

  // Collision with SESSION_SECRET
  assert.throws(
    () =>
      getResetOtpHmacKeyring({
        NODE_ENV: 'test',
        SESSION_SECRET: sessionSecret,
        PGDESK_RESET_OTP_HMAC_KEY: sessionSecret,
      } as NodeJS.ProcessEnv),
    /distinct from SESSION_SECRET/i
  );

  // Collision inside PGDESK_RESET_OTP_HMAC_KEYS
  assert.throws(
    () =>
      getResetOtpHmacKeyring({
        NODE_ENV: 'test',
        SESSION_SECRET: sessionSecret,
        PGDESK_RESET_OTP_HMAC_KEY: resetKey,
        PGDESK_RESET_OTP_HMAC_KEY_ID: 'k2',
        PGDESK_RESET_OTP_HMAC_KEYS: JSON.stringify({ k1: sessionSecret }),
      } as NodeJS.ProcessEnv),
    /distinct from SESSION_SECRET/i
  );

  // Active key mismatch between PGDESK_RESET_OTP_HMAC_KEY and PGDESK_RESET_OTP_HMAC_KEYS
  assert.throws(
    () =>
      getResetOtpHmacKeyring({
        NODE_ENV: 'test',
        PGDESK_RESET_OTP_HMAC_KEY: resetKey,
        PGDESK_RESET_OTP_HMAC_KEY_ID: 'k1',
        PGDESK_RESET_OTP_HMAC_KEYS: JSON.stringify({ k1: crypto.randomBytes(32).toString('base64url') }),
      } as NodeJS.ProcessEnv),
    /does not match/i
  );
});

test('hashPasswordResetOtp and verifyPasswordResetOtp enforce domain separation, strict format, and key rotation', () => {
  const key1 = crypto.randomBytes(32).toString('base64url');
  const key2 = crypto.randomBytes(32).toString('base64url');
  const sessionSecret = crypto.randomBytes(32).toString('base64url');
  const envV1 = {
    NODE_ENV: 'test',
    SESSION_SECRET: sessionSecret,
    PGDESK_RESET_OTP_HMAC_KEY: key1,
    PGDESK_RESET_OTP_HMAC_KEY_ID: 'k1',
  } as NodeJS.ProcessEnv;

  const otp = '042199';
  const digest = hashPasswordResetOtp({ userId: 42, otp }, envV1);
  assert.match(digest, /^hmac-sha256:v1:k1:[0-9a-f]{64}$/);
  assert.ok(!digest.includes(otp));

  // Correct OTP (including whitespace trimming)
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: digest }, envV1), true);
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp: ` ${otp} `, storedHash: digest }, envV1), true);

  // Incorrect OTP
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp: '042198', storedHash: digest }, envV1), false);

  // Wrong userId
  assert.equal(verifyPasswordResetOtp({ userId: 43, otp, storedHash: digest }, envV1), false);

  // Wrong purpose
  assert.equal(
    verifyPasswordResetOtp(
      { userId: 42, otp, storedHash: digest, purpose: 'email_change' },
      envV1
    ),
    false
  );
  const otherPurposeDigest = hashPasswordResetOtp(
    { userId: 42, otp, purpose: 'email_change' },
    envV1
  );
  assert.notEqual(otherPurposeDigest, digest);
  assert.equal(
    verifyPasswordResetOtp(
      { userId: 42, otp, storedHash: otherPurposeDigest, purpose: PASSWORD_RESET_OTP_PURPOSE },
      envV1
    ),
    false
  );

  // Legacy 64-hex SHA-256 and malformed digests must be rejected (no legacy SHA fallback)
  const legacySha = hashToken(otp);
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: legacySha }, envV1), false);
  for (const malformed of [
    null,
    undefined,
    '',
    'v1:k1:abcd',
    'hmac-sha256:v2:k1:' + 'a'.repeat(64),
    'hmac-sha256:v1:k1:' + 'a'.repeat(63),
    'hmac-sha256:v1:k1:' + 'z'.repeat(64),
    'hmac-sha256:v1:unknown:' + 'a'.repeat(64),
    `${digest}:extra`,
  ]) {
    assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: malformed }, envV1), false);
  }

  // Key rotation: k2 becomes active while k1 remains in PGDESK_RESET_OTP_HMAC_KEYS
  const envRotated = {
    NODE_ENV: 'test',
    SESSION_SECRET: sessionSecret,
    PGDESK_RESET_OTP_HMAC_KEY: key2,
    PGDESK_RESET_OTP_HMAC_KEY_ID: 'k2',
    PGDESK_RESET_OTP_HMAC_KEYS: JSON.stringify({ k1: key1 }),
  } as NodeJS.ProcessEnv;

  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: digest }, envRotated), true);
  const digestV2 = hashPasswordResetOtp({ userId: 42, otp }, envRotated);
  assert.match(digestV2, /^hmac-sha256:v1:k2:[0-9a-f]{64}$/);
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: digestV2 }, envRotated), true);
  // Unknown keyId in envV1 rejects digestV2
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: digestV2 }, envV1), false);

  // Once rotation window ends (k1 removed), old k1 digest is rejected
  const envPostRotation = {
    NODE_ENV: 'test',
    SESSION_SECRET: sessionSecret,
    PGDESK_RESET_OTP_HMAC_KEY: key2,
    PGDESK_RESET_OTP_HMAC_KEY_ID: 'k2',
  } as NodeJS.ProcessEnv;
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: digest }, envPostRotation), false);
  assert.equal(verifyPasswordResetOtp({ userId: 42, otp, storedHash: digestV2 }, envPostRotation), true);
});
