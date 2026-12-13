import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { createInMemoryRateLimiter } from '../../lib/otpPolicy.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import type { PersistedPricingVersionRow } from './pricingVersionDrafts.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'pricing_pub_otp_unit_test_unused';
process.env.SQL_USER = 'pricing_pub_otp_unit_test_unused';
process.env.SQL_PASSWORD = 'pricing_pub_otp_unit_test_unused';

const [
  { db, schema },
  { sanitizeAuditMetadata },
  {
    buildExpiredPricingChallengesDeleteQuery,
    cleanupExpiredPricingChallenges,
    computePricingOtpHash,
    createDefaultStepUpEmailSender,
    evaluateSafePricingRetirement,
    formatKolkataIsoDate,
    generatePricingOtp,
    getPricingOtpSecret,
    isStepUpEmailConfigured,
    maskRecipientEmail,
    PricingPublicationError,
    publishPricingVersion,
    requestPricingPublicationChallenge,
    retirePricingVersion,
    verifyPricingOtpHash,
  },
] = await Promise.all([
  import('../../db/index.ts'),
  import('../audit.ts'),
  import('./pricingPublicationOtp.ts'),
]);

type PricingPublicationChallengeRow =
  import('./pricingPublicationOtp.ts').PricingPublicationChallengeRow;
type PricingPublicationRepository =
  import('./pricingPublicationOtp.ts').PricingPublicationRepository;
type PricingPublicationTx = import('./pricingPublicationOtp.ts').PricingPublicationTx;

interface StoredAuditLog {
  organizationId: number;
  actorUserId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
}

function cloneVersion(row: PersistedPricingVersionRow): PersistedPricingVersionRow {
  return {
    ...row,
    createdAt: new Date(row.createdAt.getTime()),
    publishedAt: row.publishedAt ? new Date(row.publishedAt.getTime()) : null,
  };
}

function cloneChallenge(row: PricingPublicationChallengeRow): PricingPublicationChallengeRow {
  return {
    ...row,
    expiresAt: new Date(row.expiresAt.getTime()),
    lockedUntil: row.lockedUntil ? new Date(row.lockedUntil.getTime()) : null,
    consumedAt: row.consumedAt ? new Date(row.consumedAt.getTime()) : null,
    invalidatedAt: row.invalidatedAt ? new Date(row.invalidatedAt.getTime()) : null,
    createdAt: new Date(row.createdAt.getTime()),
  };
}

class InMemoryUnitPublicationRepository implements PricingPublicationRepository {
  versions = new Map<string, PersistedPricingVersionRow>();
  challenges = new Map<string, PricingPublicationChallengeRow>();
  auditLogs: StoredAuditLog[] = [];
  users = new Map<number, { id: number; name: string; isActive: boolean; role: string; orgSlug: string }>([
    [1, { id: 1, name: 'Platform Admin', isActive: true, role: 'ADMIN', orgSlug: PLATFORM_ORG_SLUG }],
    [2, { id: 2, name: 'Inactive Admin', isActive: false, role: 'ADMIN', orgSlug: PLATFORM_ORG_SLUG }],
  ]);
  activeSessions = new Set<string>(['1:11111111-1111-4111-8111-111111111111']);
  enableRowLocking = true;
  beforeConsumeHook: (() => Promise<void>) | null = null;
  private lockTail: Promise<void> = Promise.resolve();

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.enableRowLocking) return fn();
    const previous = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async transaction<T>(fn: (tx: PricingPublicationTx) => Promise<T>): Promise<T> {
    return this.withLock(async () => {
      const workingVersions = new Map(
        Array.from(this.versions.entries(), ([k, v]) => [k, cloneVersion(v)])
      );
      const workingChallenges = new Map(
        Array.from(this.challenges.entries(), ([k, v]) => [k, cloneChallenge(v)])
      );
      const workingAudits = this.auditLogs.map((a) => structuredClone(a));

      const tx: PricingPublicationTx = {
        verifyActivePlatformAdmin: async (actorUserId, sessionId) => {
          const user = this.users.get(actorUserId);
          return {
            activeAdmin: Boolean(
              user && user.isActive && user.role === 'ADMIN' && user.orgSlug === PLATFORM_ORG_SLUG
            ),
            activeSession: this.activeSessions.has(`${actorUserId}:${sessionId}`),
          };
        },
        lockVersionById: async (versionId) => {
          const row = workingVersions.get(versionId);
          return row ? cloneVersion(row) : null;
        },
        listPublishedByOfferForUpdate: async (offer) => {
          return Array.from(workingVersions.values())
            .filter((row) => row.offer === offer && row.status === 'PUBLISHED')
            .sort((a, b) => a.versionId.localeCompare(b.versionId))
            .map(cloneVersion);
        },
        hasConflictingOfferEffectiveDate: async ({ offer, effectiveFrom, excludeVersionId }) => {
          for (const row of workingVersions.values()) {
            if (
              row.versionId !== excludeVersionId &&
              row.offer === offer &&
              row.effectiveFrom === effectiveFrom
            ) {
              return true;
            }
          }
          return false;
        },
        invalidateActiveChallenges: async ({ actorUserId, action, versionId, now }) => {
          for (const [id, ch] of workingChallenges.entries()) {
            if (
              ch.actorUserId === actorUserId &&
              ch.action === action &&
              ch.versionId === versionId &&
              ch.consumedAt === null &&
              ch.invalidatedAt === null
            ) {
              workingChallenges.set(id, { ...ch, invalidatedAt: new Date(now.getTime()) });
            }
          }
        },
        insertChallenge: async (row) => {
          const created: PricingPublicationChallengeRow = {
            ...row,
            createdAt: new Date('2026-11-27T12:00:00.000Z'),
          };
          workingChallenges.set(created.challengeId, cloneChallenge(created));
          return cloneChallenge(created);
        },
        lockChallengeById: async (challengeId) => {
          const ch = workingChallenges.get(challengeId);
          return ch ? cloneChallenge(ch) : null;
        },
        updateChallengeFailure: async ({ challengeId, attemptCount, lockedUntil, invalidatedAt }) => {
          const targetMap = this.enableRowLocking ? workingChallenges : this.challenges;
          const ch = targetMap.get(challengeId);
          if (!ch) return;
          const updated: PricingPublicationChallengeRow = {
            ...ch,
            attemptCount,
            lockedUntil: lockedUntil ? new Date(lockedUntil.getTime()) : null,
            invalidatedAt: invalidatedAt ? new Date(invalidatedAt.getTime()) : null,
          };
          workingChallenges.set(challengeId, cloneChallenge(updated));
          if (!this.enableRowLocking) {
            this.challenges.set(challengeId, cloneChallenge(updated));
          }
        },
        consumeChallenge: async (params) => {
          if (this.beforeConsumeHook) {
            await this.beforeConsumeHook();
          }
          const targetMap = this.enableRowLocking ? workingChallenges : this.challenges;
          const ch = targetMap.get(params.challengeId);
          if (
            !ch ||
            ch.actorUserId !== params.actorUserId ||
            ch.sessionId !== params.sessionId ||
            ch.action !== params.action ||
            ch.versionId !== params.versionId ||
            ch.expectedRevision !== params.expectedRevision ||
            ch.effectiveFrom !== params.effectiveFrom ||
            ch.consumedAt !== null ||
            ch.invalidatedAt !== null ||
            ch.expiresAt.getTime() <= params.now.getTime()
          ) {
            return null;
          }
          const consumed: PricingPublicationChallengeRow = {
            ...ch,
            consumedAt: new Date(params.now.getTime()),
          };
          workingChallenges.set(params.challengeId, cloneChallenge(consumed));
          if (!this.enableRowLocking) {
            this.challenges.set(params.challengeId, cloneChallenge(consumed));
          }
          return cloneChallenge(consumed);
        },
        publishVersion: async ({
          versionId,
          expectedRevision,
          effectiveFrom,
          publishedByUserId,
          publishedAt,
        }) => {
          const targetMap = this.enableRowLocking ? workingVersions : this.versions;
          const row = targetMap.get(versionId);
          if (!row || row.status !== 'DRAFT' || row.revision !== expectedRevision) {
            return null;
          }
          const updated: PersistedPricingVersionRow = {
            ...row,
            status: 'PUBLISHED',
            effectiveFrom,
            publishedByUserId,
            publishedAt: new Date(publishedAt.getTime()),
          };
          workingVersions.set(versionId, cloneVersion(updated));
          if (!this.enableRowLocking) {
            this.versions.set(versionId, cloneVersion(updated));
          }
          return cloneVersion(updated);
        },
        retireVersion: async ({ versionId, expectedRevision }) => {
          const targetMap = this.enableRowLocking ? workingVersions : this.versions;
          const row = targetMap.get(versionId);
          if (!row || row.status !== 'PUBLISHED' || row.revision !== expectedRevision) {
            return null;
          }
          const updated: PersistedPricingVersionRow = {
            ...row,
            status: 'RETIRED',
          };
          workingVersions.set(versionId, cloneVersion(updated));
          if (!this.enableRowLocking) {
            this.versions.set(versionId, cloneVersion(updated));
          }
          return cloneVersion(updated);
        },
        findUserSummary: async (userId) => {
          const u = this.users.get(userId);
          return u ? { id: u.id, name: u.name } : null;
        },
        auditExecutor: {
          insert: (table) => ({
            values: async (values) => {
              assert.equal(table, schema.auditLogs);
              workingAudits.push({
                organizationId: values.organizationId,
                actorUserId: values.actorUserId ?? null,
                actorName: values.actorName,
                actorRole: values.actorRole,
                action: values.action,
                entityType: values.entityType,
                entityId: values.entityId,
                metadata: (values.metadata ?? {}) as Record<string, unknown>,
              });
            },
          }),
        },
      };

      const result = await fn(tx);
      if (this.enableRowLocking) {
        this.versions = workingVersions;
        this.challenges = workingChallenges;
      }
      this.auditLogs = workingAudits;
      return result;
    });
  }

  async invalidateChallengeById(challengeId: string, now: Date): Promise<void> {
    const ch = this.challenges.get(challengeId);
    if (ch && ch.consumedAt === null && ch.invalidatedAt === null) {
      this.challenges.set(challengeId, { ...ch, invalidatedAt: new Date(now.getTime()) });
    }
  }

  async deleteChallengesPastRetention(cutoff: Date): Promise<number> {
    let deleted = 0;
    for (const [id, ch] of this.challenges.entries()) {
      const expiredPast = ch.expiresAt.getTime() <= cutoff.getTime();
      const consumedPast = ch.consumedAt !== null && ch.consumedAt.getTime() <= cutoff.getTime();
      const invalidatedPast =
        ch.invalidatedAt !== null && ch.invalidatedAt.getTime() <= cutoff.getTime();
      if (expiredPast || consumedPast || invalidatedPast) {
        this.challenges.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }
}

function makeVersion(
  overrides: Partial<PersistedPricingVersionRow> = {}
): PersistedPricingVersionRow {
  return {
    versionId: 'launch-v1',
    offer: 'LAUNCH',
    effectiveFrom: '2026-12-01',
    firstPropertyMonthlyPaise: 5_000n,
    additionalPropertyMonthlyPaise: 5_000n,
    perBedMonthlyPaise: 100n,
    minimumMonthlyPaise: 9_900n,
    annualDiscountBasisPoints: 1_000,
    trialDurationDays: 30,
    priceLockMonths: 12,
    whatsappUtilityPerMessagePaise: 18n,
    whatsappMarketingPerMessagePaise: 135n,
    emailFreePerBedPerMonth: 10,
    inAppPerMessagePaise: 0n,
    status: 'DRAFT',
    revision: 1,
    createdByUserId: 1,
    createdAt: new Date('2026-11-27T10:00:00.000Z'),
    publishedByUserId: null,
    publishedAt: null,
    ...overrides,
  };
}

test('sanitizeAuditMetadata strips suffixed OTP and sessionId keys while preserving challengeId, tokenVersion, and requestId', () => {
  const sanitized = sanitizeAuditMetadata({
    challengeId: 'ch-123',
    tokenVersion: 4,
    requestId: 'req-audit-001',
    otp: '123456',
    stepUpOtp: '654321',
    otpHash: 'abc',
    otpSecret: 'sec',
    sessionId: 'sess-1',
    userSessionId: 'sess-2',
    nested: {
      actorSessionId: 'sess-3',
      pricingOtpCode: '999999',
      safe: 'retained',
    },
  });

  assert.deepEqual(sanitized, {
    challengeId: 'ch-123',
    tokenVersion: 4,
    requestId: 'req-audit-001',
    nested: {
      safe: 'retained',
    },
  });
  assert.doesNotMatch(
    JSON.stringify(sanitized),
    /123456|654321|abc|sec|sess-1|sess-2|sess-3|999999/
  );
});

test('OTP generation and HMAC action-bound verification enforce full 6-digit range and strict field bindings', () => {
  for (let i = 0; i < 50; i += 1) {
    const otp = generatePricingOtp();
    assert.match(otp, /^\d{6}$/);
  }

  const secret = 'test-pricing-otp-secret-with-sufficient-entropy-32chars';
  const baseParams = {
    challengeId: '11111111-1111-4111-8111-111111111111',
    action: 'PUBLISH' as const,
    versionId: 'launch-2026-12',
    expectedRevision: 1,
    effectiveFrom: '2026-12-01',
    actorUserId: 1,
    sessionId: '22222222-2222-4222-8222-222222222222',
    otp: '004219',
  };

  const hash = computePricingOtpHash(baseParams, secret);
  assert.equal(hash.length, 64);
  assert.equal(verifyPricingOtpHash(baseParams, hash, secret), true);
  assert.equal(verifyPricingOtpHash({ ...baseParams, otp: '004218' }, hash, secret), false);
  assert.equal(verifyPricingOtpHash({ ...baseParams, action: 'RETIRE' }, hash, secret), false);
  assert.equal(
    verifyPricingOtpHash({ ...baseParams, versionId: 'launch-2027-01' }, hash, secret),
    false
  );
  assert.equal(
    verifyPricingOtpHash({ ...baseParams, expectedRevision: 2 }, hash, secret),
    false
  );
  assert.equal(
    verifyPricingOtpHash({ ...baseParams, effectiveFrom: '2026-12-02' }, hash, secret),
    false
  );
  assert.equal(verifyPricingOtpHash({ ...baseParams, actorUserId: 2 }, hash, secret), false);
  assert.equal(
    verifyPricingOtpHash(
      { ...baseParams, sessionId: '33333333-3333-4333-8333-333333333333' },
      hash,
      secret
    ),
    false
  );
  assert.equal(verifyPricingOtpHash(baseParams, 'not-hex', secret), false);
  assert.equal(verifyPricingOtpHash(baseParams, '', secret), false);

  assert.equal(
    getPricingOtpSecret({ NODE_ENV: 'production', PRICING_OTP_SECRET: secret }),
    secret
  );
  assert.throws(
    () => getPricingOtpSecret({ NODE_ENV: 'production', PRICING_OTP_SECRET: 'weak' }),
    /at least 32 characters/
  );
});

test('step-up email readiness and default sender are independent of REQUIRE_EMAIL_VERIFICATION and fail closed when unconfigured', async (t) => {
  assert.equal(
    isStepUpEmailConfigured({ REQUIRE_EMAIL_VERIFICATION: 'false' }),
    false
  );
  assert.equal(
    isStepUpEmailConfigured({
      REQUIRE_EMAIL_VERIFICATION: 'false',
      RESEND_API_KEY: 're_test_key',
    }),
    true
  );
  assert.equal(
    isStepUpEmailConfigured({
      REQUIRE_EMAIL_VERIFICATION: 'false',
      EMAIL_WEBHOOK_URL: 'https://mail.example.invalid/hook',
    }),
    true
  );

  const unconfiguredSender = createDefaultStepUpEmailSender({
    REQUIRE_EMAIL_VERIFICATION: 'false',
  });
  let fetchCalled = false;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ id: 'unexpected' }), { status: 200 });
  });
  const unconfiguredResult = await unconfiguredSender({
    to: 'admin@example.test',
    actorName: 'Platform Admin',
    action: 'PUBLISH',
    versionId: 'launch-v1',
    offer: 'LAUNCH',
    revision: 1,
    effectiveFrom: '2026-12-01',
    otp: '123456',
    expiresAt: new Date('2026-11-27T12:05:00.000Z'),
    challengeId: 'ch-1',
  });
  assert.deepEqual(unconfiguredResult, { delivered: false, reason: 'unconfigured' });
  assert.equal(fetchCalled, false);

  assert.equal(maskRecipientEmail('admin@example.test'), 'ad***@example.test');
  assert.equal(maskRecipientEmail('a@example.test'), 'a***@example.test');
  assert.equal(maskRecipientEmail('invalid'), '***');
});

test('evaluateSafePricingRetirement and Asia/Kolkata boundary block unsafe retirement and allow safe cases', () => {
  assert.equal(formatKolkataIsoDate(new Date('2026-11-30T18:00:00.000Z')), '2026-11-30');
  assert.equal(formatKolkataIsoDate(new Date('2026-11-30T19:00:00.000Z')), '2026-12-01');

  const older = makeVersion({
    versionId: 'launch-oct',
    effectiveFrom: '2026-10-01',
    status: 'PUBLISHED',
  });
  const current = makeVersion({
    versionId: 'launch-nov',
    effectiveFrom: '2026-11-01',
    status: 'PUBLISHED',
  });
  const future = makeVersion({
    versionId: 'launch-dec',
    effectiveFrom: '2026-12-15',
    status: 'PUBLISHED',
  });

  // Sole currently effective -> blocked
  assert.deepEqual(
    evaluateSafePricingRetirement({
      target: current,
      publishedSameOfferVersions: [current],
      asOfDate: '2026-11-27',
    }),
    { safe: false, reason: 'SOLE_EFFECTIVE', currentEffectiveVersionId: 'launch-nov' }
  );

  // Newest effective with older published beneath -> blocked (no fallback)
  assert.deepEqual(
    evaluateSafePricingRetirement({
      target: current,
      publishedSameOfferVersions: [older, current, future],
      asOfDate: '2026-11-27',
    }),
    { safe: false, reason: 'FALLBACK_TO_OLDER', currentEffectiveVersionId: 'launch-nov' }
  );

  // Already-superseded historical -> allowed
  assert.deepEqual(
    evaluateSafePricingRetirement({
      target: older,
      publishedSameOfferVersions: [older, current, future],
      asOfDate: '2026-11-27',
    }),
    { safe: true }
  );

  // Future-scheduled -> allowed
  assert.deepEqual(
    evaluateSafePricingRetirement({
      target: future,
      publishedSameOfferVersions: [older, current, future],
      asOfDate: '2026-11-27',
    }),
    { safe: true }
  );
});

test('service enforces actor constraints, fail-closed email invalidation, conditional challenge race safety, and retire trigger SQL', async () => {
  const repo = new InMemoryUnitPublicationRepository();
  repo.versions.set('launch-v1', makeVersion({ versionId: 'launch-v1', status: 'DRAFT' }));
  const actor = {
    id: 1,
    organizationId: 10,
    organizationSlug: PLATFORM_ORG_SLUG,
    name: 'Platform Admin',
    email: 'admin@example.test',
    role: 'ADMIN',
    isActive: true,
    sessionId: '11111111-1111-4111-8111-111111111111',
  };

  // Inactive actor / wrong role / wrong org / missing email / missing session
  for (const badActor of [
    { ...actor, isActive: false },
    { ...actor, role: 'OWNER' },
    { ...actor, organizationSlug: 'other-org' },
    { ...actor, email: '   ' },
    { ...actor, sessionId: undefined },
  ]) {
    await assert.rejects(
      () =>
        requestPricingPublicationChallenge(
          {
            versionId: 'launch-v1',
            input: { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-01' },
            actor: badActor,
          },
          { repository: repo, rateLimiter: createInMemoryRateLimiter() }
        ),
      PricingPublicationError
    );
  }

  // Email delivery failure invalidates newly issued challenge and returns 503
  await assert.rejects(
    () =>
      requestPricingPublicationChallenge(
        {
          versionId: 'launch-v1',
          input: { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-01' },
          actor,
        },
        {
          repository: repo,
          rateLimiter: createInMemoryRateLimiter(),
          sendStepUpEmail: async () => {
            throw new Error('provider down');
          },
          now: () => new Date('2026-11-27T12:00:00.000Z'),
        }
      ),
    (err: unknown) =>
      err instanceof PricingPublicationError &&
      err.statusCode === 503 &&
      err.code === 'STEP_UP_EMAIL_UNAVAILABLE'
  );
  assert.equal(repo.challenges.size, 1);
  const failedCh = Array.from(repo.challenges.values())[0]!;
  assert.notEqual(failedCh.invalidatedAt, null);

  // Concurrent publish race with row locking disabled verifies atomic consumeChallenge barrier
  let capturedOtp = '';
  const summary = await requestPricingPublicationChallenge(
    {
      versionId: 'launch-v1',
      input: { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-01' },
      actor,
    },
    {
      repository: repo,
      rateLimiter: createInMemoryRateLimiter(),
      sendStepUpEmail: async (mail) => {
        capturedOtp = mail.otp;
        return { delivered: true };
      },
      now: () => new Date('2026-11-27T12:01:00.000Z'),
    }
  );

  repo.enableRowLocking = false;
  let arrived = 0;
  let releaseBarrier!: () => void;
  const barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });
  repo.beforeConsumeHook = async () => {
    arrived += 1;
    if (arrived === 2) releaseBarrier();
    else await barrier;
  };

  const results = await Promise.allSettled([
    publishPricingVersion(
      {
        versionId: 'launch-v1',
        input: {
          challengeId: summary.challengeId,
          otp: capturedOtp,
          revision: 1,
          effectiveFrom: '2026-12-01',
        },
        actor,
        requestId: 'req-race-1',
      },
      { repository: repo, now: () => new Date('2026-11-27T12:02:00.000Z') }
    ),
    publishPricingVersion(
      {
        versionId: 'launch-v1',
        input: {
          challengeId: summary.challengeId,
          otp: capturedOtp,
          revision: 1,
          effectiveFrom: '2026-12-01',
        },
        actor,
        requestId: 'req-race-2',
      },
      { repository: repo, now: () => new Date('2026-11-27T12:02:00.000Z') }
    ),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal((rejected[0] as PromiseRejectedResult).reason.statusCode, 409);
  assert.equal(repo.versions.get('launch-v1')!.status, 'PUBLISHED');
  assert.equal(repo.auditLogs.length, 1);

  // Verify Drizzle retire UPDATE only touches `status` (trigger compatibility with 0018_dark_lizard.sql)
  const retireSql = db
    .update(schema.pricingVersions)
    .set({ status: 'RETIRED' })
    .where(eq(schema.pricingVersions.versionId, 'launch-v1'))
    .toSQL().sql;
  assert.match(retireSql, /set\s+"status"\s*=\s*\$1\s+where/i);
  assert.equal(typeof retirePricingVersion, 'function');
});

test('cleanupExpiredPricingChallenges removes challenges past retention while preserving active and recent rows', async () => {
  const repo = new InMemoryUnitPublicationRepository();
  const baseTime = new Date('2026-11-27T12:00:00.000Z');
  const oldCutoff = new Date('2026-11-26T10:00:00.000Z');
  const recentTime = new Date('2026-11-27T11:30:00.000Z');
  const futureTime = new Date('2026-11-27T12:05:00.000Z');

  const mkChallenge = (
    id: string,
    patch: Partial<PricingPublicationChallengeRow>
  ): PricingPublicationChallengeRow => ({
    challengeId: id,
    actorUserId: 1,
    sessionId: 'sess-1',
    action: 'PUBLISH',
    versionId: 'v1',
    expectedRevision: 1,
    effectiveFrom: '2026-12-01',
    otpHash: 'hash',
    expiresAt: futureTime,
    attemptCount: 0,
    maxAttempts: 5,
    lockedUntil: null,
    consumedAt: null,
    invalidatedAt: null,
    createdAt: oldCutoff,
    ...patch,
  });

  repo.challenges.set('active', mkChallenge('active', { expiresAt: futureTime }));
  repo.challenges.set('recent-expired', mkChallenge('recent-expired', { expiresAt: recentTime }));
  repo.challenges.set('old-expired', mkChallenge('old-expired', { expiresAt: oldCutoff }));
  repo.challenges.set(
    'old-consumed',
    mkChallenge('old-consumed', { expiresAt: futureTime, consumedAt: oldCutoff })
  );
  repo.challenges.set(
    'old-invalidated',
    mkChallenge('old-invalidated', { expiresAt: futureTime, invalidatedAt: oldCutoff })
  );

  const deletedCount = await cleanupExpiredPricingChallenges(baseTime, 2 * 60 * 60 * 1000, repo);
  assert.equal(deletedCount, 3);
  assert.deepEqual(Array.from(repo.challenges.keys()).sort(), ['active', 'recent-expired']);

  const sqlInfo = buildExpiredPricingChallengesDeleteQuery(
    new Date('2026-11-26T12:00:00.000Z'),
    db
  ).toSQL();
  assert.match(sqlInfo.sql, /delete\s+from\s+"pricing_publication_challenges"/i);
  assert.match(sqlInfo.sql, /"expires_at"\s*<=/i);
  assert.match(sqlInfo.sql, /"consumed_at"\s*<=/i);
  assert.match(sqlInfo.sql, /"invalidated_at"\s*<=/i);
});
