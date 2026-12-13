import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeNextOtpFailure,
  createInMemoryRateLimiter,
  evaluateAccountLockout,
} from './otpPolicy.ts';

test('evaluateAccountLockout unlocks when lockedUntil is missing or elapsed', () => {
  const now = new Date('2026-11-26T12:00:00.000Z');
  assert.deepEqual(evaluateAccountLockout({ failedAttempts: 0, lockedUntil: null, now }), {
    locked: false,
    retryAfterSeconds: 0,
    lockedUntil: null,
  });
  assert.deepEqual(
    evaluateAccountLockout({
      failedAttempts: 3,
      lockedUntil: new Date('2026-11-26T12:00:00.000Z'),
      now,
    }),
    {
      locked: false,
      retryAfterSeconds: 0,
      lockedUntil: null,
    }
  );
  assert.deepEqual(
    evaluateAccountLockout({
      failedAttempts: 3,
      lockedUntil: new Date('2026-11-26T12:00:30.000Z'),
      now,
    }),
    {
      locked: true,
      retryAfterSeconds: 30,
      lockedUntil: new Date('2026-11-26T12:00:30.000Z'),
    }
  );
});

test('computeNextOtpFailure applies progressive cooldowns and invalidates code at 5 attempts', () => {
  const now = new Date('2026-11-26T12:00:00.000Z');

  const first = computeNextOtpFailure({ failedAttempts: 0, now });
  assert.deepEqual(first, {
    failedAttempts: 1,
    lockedUntil: null,
    retryAfterSeconds: 0,
    invalidateCode: false,
  });

  const second = computeNextOtpFailure({ failedAttempts: first.failedAttempts, now });
  assert.deepEqual(second, {
    failedAttempts: 2,
    lockedUntil: null,
    retryAfterSeconds: 0,
    invalidateCode: false,
  });

  const third = computeNextOtpFailure({ failedAttempts: second.failedAttempts, now });
  assert.equal(third.failedAttempts, 3);
  assert.equal(third.retryAfterSeconds, 30);
  assert.equal(third.invalidateCode, false);
  assert.equal(third.lockedUntil?.toISOString(), '2026-11-26T12:00:30.000Z');

  const fourth = computeNextOtpFailure({ failedAttempts: third.failedAttempts, now });
  assert.equal(fourth.failedAttempts, 4);
  assert.equal(fourth.retryAfterSeconds, 120);
  assert.equal(fourth.invalidateCode, false);
  assert.equal(fourth.lockedUntil?.toISOString(), '2026-11-26T12:02:00.000Z');

  const fifth = computeNextOtpFailure({ failedAttempts: fourth.failedAttempts, now });
  assert.equal(fifth.failedAttempts, 5);
  assert.equal(fifth.retryAfterSeconds, 900);
  assert.equal(fifth.invalidateCode, true);
  assert.equal(fifth.lockedUntil?.toISOString(), '2026-11-26T12:15:00.000Z');
});

test('createInMemoryRateLimiter enforces window limits and resets after expiry', async () => {
  const limiter = createInMemoryRateLimiter();
  const t0 = new Date('2026-11-26T12:00:00.000Z');
  assert.equal(await limiter.checkRateLimit('acct:a@b.com', 2, 60_000, t0), true);
  assert.equal(await limiter.checkRateLimit('acct:a@b.com', 2, 60_000, t0), true);
  assert.equal(await limiter.checkRateLimit('acct:a@b.com', 2, 60_000, t0), false);
  assert.equal(await limiter.checkRateLimit('acct:other@b.com', 2, 60_000, t0), true);

  const afterWindow = new Date('2026-11-26T12:01:01.000Z');
  assert.equal(await limiter.checkRateLimit('acct:a@b.com', 2, 60_000, afterWindow), true);
});
