import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import express, { Router } from 'express';
import { createInMemoryRateLimiter } from '../../lib/otpPolicy.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import type { AuthUser } from '../../middleware/auth.ts';
import type {
  NewPricingDraftRow,
  PersistedPricingVersionRow,
  PricingDraftRepository,
  PricingDraftTx,
} from '../pricing/pricingVersionDrafts.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'pricing_pub_http_test_unused';
process.env.SQL_USER = 'pricing_pub_http_test_unused';
process.env.SQL_PASSWORD = 'pricing_pub_http_test_unused';

const [
  { schema },
  { createRequestIdMiddleware },
  { createRequireAuth, createRequirePlatformAdmin },
  { createDefaultStepUpEmailSender },
  { platformRouter },
  {
    createPricingPublicationChallengeHandler,
    createPricingPublishHandler,
    createPricingRetireHandler,
    updatePricingVersionDraftHandler,
  },
] = await Promise.all([
  import('../../db/index.ts'),
  import('../../middleware/requestId.ts'),
  import('../../middleware/auth.ts'),
  import('../pricing/pricingPublicationOtp.ts'),
  import('./platform.ts'),
  import('./platformPricingVersions.ts'),
]);

type PricingPublicationChallengeRow =
  import('../pricing/pricingPublicationOtp.ts').PricingPublicationChallengeRow;
type PricingPublicationRepository =
  import('../pricing/pricingPublicationOtp.ts').PricingPublicationRepository;
type PricingPublicationTx = import('../pricing/pricingPublicationOtp.ts').PricingPublicationTx;
type StepUpEmailDispatchInput =
  import('../pricing/pricingPublicationOtp.ts').StepUpEmailDispatchInput;
type StepUpEmailSender = import('../pricing/pricingPublicationOtp.ts').StepUpEmailSender;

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

class InMemoryPlatformPricingStore
  implements PricingDraftRepository, PricingPublicationRepository
{
  versions = new Map<string, PersistedPricingVersionRow>();
  challenges = new Map<string, PricingPublicationChallengeRow>();
  auditLogs: StoredAuditLog[] = [];
  organizationAssignments: unknown[] = [];

  users = new Map<
    number,
    { id: number; name: string; isActive: boolean; role: string; orgSlug: string }
  >([
    [1, { id: 1, name: 'Platform Admin', isActive: true, role: 'ADMIN', orgSlug: PLATFORM_ORG_SLUG }],
    [2, { id: 2, name: 'Inactive Admin', isActive: false, role: 'ADMIN', orgSlug: PLATFORM_ORG_SLUG }],
    [5, { id: 5, name: 'Second Platform Admin', isActive: true, role: 'ADMIN', orgSlug: PLATFORM_ORG_SLUG }],
  ]);
  activeSessions = new Set<string>([
    '1:11111111-1111-4111-8111-111111111111',
    '1:99999999-9999-4999-8999-999999999999',
    '5:55555555-5555-4555-8555-555555555555',
  ]);

  failNextAuditInsert = false;
  private lockTail: Promise<void> = Promise.resolve();

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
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

  async transaction<T>(fn: (tx: PricingDraftTx & PricingPublicationTx) => Promise<T>): Promise<T> {
    return this.withLock(async () => {
      const workingVersions = new Map(
        Array.from(this.versions.entries(), ([k, v]) => [k, cloneVersion(v)])
      );
      const workingChallenges = new Map(
        Array.from(this.challenges.entries(), ([k, v]) => [k, cloneChallenge(v)])
      );
      const workingAudits = this.auditLogs.map((a) => structuredClone(a));

      const tx: PricingDraftTx & PricingPublicationTx = {
        verifyActivePlatformAdmin: async (actorUserId, sessionId) => {
          const user = this.users.get(actorUserId);
          return {
            activeAdmin: Boolean(
              user && user.isActive && user.role === 'ADMIN' && user.orgSlug === PLATFORM_ORG_SLUG
            ),
            activeSession: this.activeSessions.has(`${actorUserId}:${sessionId}`),
          };
        },
        insertDraft: async (row: NewPricingDraftRow) => {
          const created: PersistedPricingVersionRow = {
            ...row,
            createdAt: currentNow,
            publishedByUserId: null,
            publishedAt: null,
          };
          workingVersions.set(created.versionId, cloneVersion(created));
          return cloneVersion(created);
        },
        lockByVersionId: async (versionId) => {
          const found = workingVersions.get(versionId);
          return found ? cloneVersion(found) : null;
        },
        lockVersionById: async (versionId) => {
          const found = workingVersions.get(versionId);
          return found ? cloneVersion(found) : null;
        },
        conditionalUpdateDraft: async ({ versionId, expectedRevision, nextRevision, patch }) => {
          const current = workingVersions.get(versionId);
          if (!current || current.status !== 'DRAFT' || current.revision !== expectedRevision) {
            return null;
          }
          const updated: PersistedPricingVersionRow = {
            ...current,
            ...patch,
            revision: nextRevision,
          };
          workingVersions.set(versionId, cloneVersion(updated));
          return cloneVersion(updated);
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
            createdAt: new Date(currentNow.getTime()),
          };
          workingChallenges.set(created.challengeId, cloneChallenge(created));
          return cloneChallenge(created);
        },
        lockChallengeById: async (challengeId) => {
          const ch = workingChallenges.get(challengeId);
          return ch ? cloneChallenge(ch) : null;
        },
        updateChallengeFailure: async ({
          challengeId,
          attemptCount,
          lockedUntil,
          invalidatedAt,
        }) => {
          const ch = workingChallenges.get(challengeId);
          if (!ch) return;
          workingChallenges.set(challengeId, {
            ...ch,
            attemptCount,
            lockedUntil: lockedUntil ? new Date(lockedUntil.getTime()) : null,
            invalidatedAt: invalidatedAt ? new Date(invalidatedAt.getTime()) : null,
          });
        },
        consumeChallenge: async (params) => {
          const ch = workingChallenges.get(params.challengeId);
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
          return cloneChallenge(consumed);
        },
        publishVersion: async ({
          versionId,
          expectedRevision,
          effectiveFrom,
          publishedByUserId,
          publishedAt,
        }) => {
          const row = workingVersions.get(versionId);
          if (!row || row.status !== 'DRAFT' || row.revision !== expectedRevision) {
            return null;
          }
          for (const other of workingVersions.values()) {
            if (
              other.versionId !== versionId &&
              other.offer === row.offer &&
              other.effectiveFrom === effectiveFrom
            ) {
              throw Object.assign(
                new Error(
                  'duplicate key value violates unique constraint "pricing_versions_offer_effective_unique_idx"'
                ),
                { code: '23505' }
              );
            }
          }
          const updated: PersistedPricingVersionRow = {
            ...row,
            status: 'PUBLISHED',
            effectiveFrom,
            publishedByUserId,
            publishedAt: new Date(publishedAt.getTime()),
          };
          workingVersions.set(versionId, cloneVersion(updated));
          return cloneVersion(updated);
        },
        retireVersion: async ({ versionId, expectedRevision }) => {
          const row = workingVersions.get(versionId);
          if (!row || row.status !== 'PUBLISHED' || row.revision !== expectedRevision) {
            return null;
          }
          const updated: PersistedPricingVersionRow = {
            ...row,
            status: 'RETIRED',
          };
          workingVersions.set(versionId, cloneVersion(updated));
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
              if (this.failNextAuditInsert) {
                this.failNextAuditInsert = false;
                throw new Error('simulated audit_logs insert failure');
              }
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
      this.versions = workingVersions;
      this.challenges = workingChallenges;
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
      if (
        ch.expiresAt.getTime() <= cutoff.getTime() ||
        (ch.consumedAt && ch.consumedAt.getTime() <= cutoff.getTime()) ||
        (ch.invalidatedAt && ch.invalidatedAt.getTime() <= cutoff.getTime())
      ) {
        this.challenges.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }
}

const authUsers: Record<
  string,
  { active: boolean; user: AuthUser; organizationSlug: string; sessionId?: string }
> = {
  platformAdmin: {
    active: true,
    user: {
      id: 1,
      organizationId: 10,
      name: 'Platform Admin',
      email: 'admin@example.test',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organizationSlug: PLATFORM_ORG_SLUG,
    sessionId: '11111111-1111-4111-8111-111111111111',
  },
  platformAdminWrongSession: {
    active: true,
    user: {
      id: 1,
      organizationId: 10,
      name: 'Platform Admin',
      email: 'admin@example.test',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organizationSlug: PLATFORM_ORG_SLUG,
    sessionId: '99999999-9999-4999-8999-999999999999',
  },
  platformAdminNoSession: {
    active: true,
    user: {
      id: 1,
      organizationId: 10,
      name: 'Platform Admin',
      email: 'admin@example.test',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organizationSlug: PLATFORM_ORG_SLUG,
    sessionId: undefined,
  },
  platformAdminB: {
    active: true,
    user: {
      id: 5,
      organizationId: 10,
      name: 'Second Platform Admin',
      email: 'admin2@example.test',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organizationSlug: PLATFORM_ORG_SLUG,
    sessionId: '55555555-5555-4555-8555-555555555555',
  },
  inactiveAdmin: {
    active: false,
    user: {
      id: 2,
      organizationId: 10,
      name: 'Inactive Admin',
      email: 'inactive@example.test',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organizationSlug: PLATFORM_ORG_SLUG,
    sessionId: '22222222-2222-4222-8222-222222222222',
  },
  nonAdmin: {
    active: true,
    user: {
      id: 3,
      organizationId: 11,
      name: 'Tenant User',
      email: 'owner@example.test',
      phone: null,
      role: 'TENANT',
      assignedPropertyIds: [],
    },
    organizationSlug: 'customer-organization',
    sessionId: '33333333-3333-4333-8333-333333333333',
  },
  otherAdmin: {
    active: true,
    user: {
      id: 4,
      organizationId: 11,
      name: 'Other Admin',
      email: 'other-admin@example.test',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    },
    organizationSlug: 'customer-organization',
    sessionId: '44444444-4444-4444-8444-444444444444',
  },
};

const store = new InMemoryPlatformPricingStore();
let rateLimiter = createInMemoryRateLimiter();
let currentNow = new Date('2026-11-27T12:00:00.000Z');
let dispatchedEmails: StepUpEmailDispatchInput[] = [];
let customEmailSender: StepUpEmailSender | null = null;
let server: Server;
let baseUrl = '';

function seedVersion(overrides: Partial<PersistedPricingVersionRow> = {}): PersistedPricingVersionRow {
  const row: PersistedPricingVersionRow = {
    versionId: 'draft-v1',
    offer: 'STANDARD',
    effectiveFrom: '2026-12-15',
    firstPropertyMonthlyPaise: 9_900n,
    additionalPropertyMonthlyPaise: 5_000n,
    perBedMonthlyPaise: 300n,
    minimumMonthlyPaise: 14_900n,
    annualDiscountBasisPoints: 1_500,
    trialDurationDays: 30,
    priceLockMonths: null,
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
  store.versions.set(row.versionId, cloneVersion(row));
  return row;
}

async function requestJson(
  method: 'POST' | 'PATCH',
  path: string,
  body: unknown,
  options: { user?: string; requestId?: string } = {}
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.user) headers['x-test-user'] = options.user;
  if (options.requestId) headers['x-request-id'] = options.requestId;
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}

async function issueChallenge(
  versionId: string,
  body: { action: 'PUBLISH' | 'RETIRE'; revision: number; effectiveFrom: string },
  user = 'platformAdmin'
) {
  const res = await requestJson(
    'POST',
    `/api/platform/pricing-versions/${versionId}/publication-challenge`,
    body,
    { user, requestId: `req-ch-${versionId}` }
  );
  const payload = await res.json();
  const latestEmail = dispatchedEmails[dispatchedEmails.length - 1];
  return { res, payload, otp: latestEmail?.otp ?? '' };
}

before(async () => {
  const deps = {
    repository: store,
    rateLimiter: {
      checkRateLimit: (key: string, maxRequests: number, windowMs: number, now?: Date) =>
        rateLimiter.checkRateLimit(key, maxRequests, windowMs, now ?? currentNow),
    },
    sendStepUpEmail: async (input: StepUpEmailDispatchInput) => {
      if (customEmailSender) {
        return customEmailSender(input);
      }
      dispatchedEmails.push(input);
      return { delivered: true, channel: 'resend' };
    },
    now: () => currentNow,
    env: {
      NODE_ENV: 'test',
      PRICING_OTP_SECRET: 'test-http-pricing-otp-secret-32chars-minimum',
    } as NodeJS.ProcessEnv,
  };

  const testPlatformRouter = Router();
  testPlatformRouter.use(
    createRequireAuth(async (req) => {
      const userKey = req.headers['x-test-user'];
      const identity = authUsers[typeof userKey === 'string' ? userKey : ''];
      if (!identity || !identity.active) return null;
      return {
        user: identity.user,
        sessionId: identity.sessionId,
        authMethod: 'SESSION',
      };
    }),
    createRequirePlatformAdmin(async (organizationId) => {
      const identity = Object.values(authUsers).find(
        (candidate) => candidate.user.organizationId === organizationId
      );
      return identity?.organizationSlug ?? null;
    })
  );

  testPlatformRouter.patch(
    '/pricing-versions/:versionId',
    updatePricingVersionDraftHandler(store)
  );
  testPlatformRouter.post(
    '/pricing-versions/:versionId/publication-challenge',
    createPricingPublicationChallengeHandler(deps)
  );
  testPlatformRouter.post(
    '/pricing-versions/:versionId/publish',
    createPricingPublishHandler(deps)
  );
  testPlatformRouter.post(
    '/pricing-versions/:versionId/retire',
    createPricingRetireHandler(deps)
  );

  // Also mount a route using default unconfigured email sender to test fail-closed 503
  testPlatformRouter.post(
    '/pricing-versions/:versionId/publication-challenge-default-email',
    createPricingPublicationChallengeHandler({
      repository: store,
      rateLimiter: {
        checkRateLimit: (key: string, maxRequests: number, windowMs: number, now?: Date) =>
          rateLimiter.checkRateLimit(key, maxRequests, windowMs, now ?? currentNow),
      },
      sendStepUpEmail: createDefaultStepUpEmailSender({
        REQUIRE_EMAIL_VERIFICATION: 'false',
      }),
      now: () => currentNow,
      env: {
        NODE_ENV: 'test',
        PRICING_OTP_SECRET: 'test-http-pricing-otp-secret-32chars-minimum',
      } as NodeJS.ProcessEnv,
    })
  );

  const app = express();
  app.use(createRequestIdMiddleware());
  app.use(express.json());
  app.use('/api/platform', testPlatformRouter);
  app.use('/actual/api/platform', platformRouter);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Could not start HTTP test server.');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => {
  store.versions.clear();
  store.challenges.clear();
  store.auditLogs = [];
  store.organizationAssignments = [];
  store.failNextAuditInsert = false;
  rateLimiter = createInMemoryRateLimiter();
  currentNow = new Date('2026-11-27T12:00:00.000Z');
  dispatchedEmails = [];
  customEmailSender = null;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('production platformRouter enforces auth and mounts publication-challenge, publish, and retire endpoints', async () => {
  for (const suffix of ['publication-challenge', 'publish', 'retire']) {
    const res = await requestJson('POST', `/actual/api/platform/pricing-versions/draft-v1/${suffix}`, {});
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'Authentication required' });
  }

  const paths = platformRouter.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route!.path);
  assert.ok(paths.includes('/pricing-versions/:versionId/publication-challenge'));
  assert.ok(paths.includes('/pricing-versions/:versionId/publish'));
  assert.ok(paths.includes('/pricing-versions/:versionId/retire'));
});

test('enforces unauthenticated (401), inactive admin (401), missing session (401), and non-platform-admin (403) across all step-up endpoints', async () => {
  seedVersion({ versionId: 'draft-v1', status: 'DRAFT', revision: 1 });

  const checks: Array<[string | undefined, number]> = [
    [undefined, 401],
    ['inactiveAdmin', 401],
    ['platformAdminNoSession', 401],
    ['nonAdmin', 403],
    ['otherAdmin', 403],
  ];

  for (const [user, expectedStatus] of checks) {
    const chRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/publication-challenge',
      { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-15' },
      { user }
    );
    assert.equal(chRes.status, expectedStatus);

    const pubRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/publish',
      { challengeId: 'ch-1', otp: '123456', revision: 1, effectiveFrom: '2026-12-15' },
      { user }
    );
    assert.equal(pubRes.status, expectedStatus);

    const retRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/retire',
      { challengeId: 'ch-1', otp: '123456', revision: 1, effectiveFrom: '2026-12-15' },
      { user }
    );
    assert.equal(retRes.status, expectedStatus);
  }
});

test('validates missing/malformed OTP, publishes atomically with transactional audit, blocks replay, and leaks zero OTP/hash', async () => {
  seedVersion({ versionId: 'draft-v1', status: 'DRAFT', revision: 1 });

  const capturedLogs: string[] = [];
  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;
  console.info = (...args: unknown[]) => capturedLogs.push(JSON.stringify(args));
  console.warn = (...args: unknown[]) => capturedLogs.push(JSON.stringify(args));
  console.error = (...args: unknown[]) => capturedLogs.push(JSON.stringify(args));

  try {
    const { res: chRes, payload: chBody, otp } = await issueChallenge('draft-v1', {
      action: 'PUBLISH',
      revision: 1,
      effectiveFrom: '2026-12-15',
    });
    assert.equal(chRes.status, 201);
    assert.equal(chBody.deliveryChannel, 'EMAIL');
    assert.equal(chBody.maskedRecipient, 'ad***@example.test');
    assert.equal('otp' in chBody, false);
    assert.equal('otpHash' in chBody, false);
    assert.doesNotMatch(JSON.stringify(chBody), new RegExp(otp));

    const storedChallenge = store.challenges.get(chBody.challengeId)!;
    assert.ok(storedChallenge);
    assert.notEqual(storedChallenge.otpHash, otp);

    // Missing OTP & malformed OTP -> 400
    for (const badBody of [
      { challengeId: chBody.challengeId, revision: 1, effectiveFrom: '2026-12-15' },
      { challengeId: chBody.challengeId, otp: '', revision: 1, effectiveFrom: '2026-12-15' },
      { challengeId: chBody.challengeId, otp: '12345', revision: 1, effectiveFrom: '2026-12-15' },
      { challengeId: chBody.challengeId, otp: 'abcdef', revision: 1, effectiveFrom: '2026-12-15' },
      { challengeId: chBody.challengeId, otp, revision: 1, effectiveFrom: '2026-12-15', actorUserId: 99 },
    ]) {
      const badRes = await requestJson(
        'POST',
        '/api/platform/pricing-versions/draft-v1/publish',
        badBody,
        { user: 'platformAdmin' }
      );
      assert.equal(badRes.status, 400);
    }

    // Valid publish -> 200
    const pubRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/publish',
      {
        challengeId: chBody.challengeId,
        otp,
        revision: 1,
        effectiveFrom: '2026-12-15',
      },
      { user: 'platformAdmin', requestId: 'req-pub-001' }
    );
    assert.equal(pubRes.status, 200);
    const pubBody = await pubRes.json();
    assert.equal(pubBody.status, 'PUBLISHED');
    assert.deepEqual(pubBody.publishedBy, { id: 1, name: 'Platform Admin' });
    assert.ok(pubBody.publishedAt);
    assert.doesNotMatch(JSON.stringify(pubBody), new RegExp(`${otp}|${storedChallenge.otpHash}`));

    // Audit recorded in same tx with zero OTP/hash
    assert.equal(store.auditLogs.length, 1);
    const audit = store.auditLogs[0]!;
    assert.equal(audit.action, 'PRICING_VERSION_PUBLISHED');
    assert.equal(audit.metadata.previousStatus, 'DRAFT');
    assert.equal(audit.metadata.newStatus, 'PUBLISHED');
    assert.equal(audit.metadata.challengeId, chBody.challengeId);
    assert.equal(audit.metadata.requestId, 'req-pub-001');
    assert.doesNotMatch(JSON.stringify(audit), new RegExp(`${otp}|${storedChallenge.otpHash}`));

    // Zero automatic organization assignments
    assert.equal(store.organizationAssignments.length, 0);

    // Replayed OTP -> 409 (and duplicate publication -> 409)
    const replayRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/publish',
      {
        challengeId: chBody.challengeId,
        otp,
        revision: 1,
        effectiveFrom: '2026-12-15',
      },
      { user: 'platformAdmin' }
    );
    assert.equal(replayRes.status, 409);

    const dupChallengeRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/publication-challenge',
      { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-15' },
      { user: 'platformAdmin' }
    );
    assert.equal(dupChallengeRes.status, 409);
    assert.equal((await dupChallengeRes.json()).code, 'PRICING_VERSION_NOT_PUBLISHABLE');

    assert.doesNotMatch(capturedLogs.join('\n'), new RegExp(`${otp}|${storedChallenge.otpHash}`));
  } finally {
    console.info = origInfo;
    console.warn = origWarn;
    console.error = origError;
  }
});

test('persists failed OTP attempts across transactions, locks progressively, and permanently invalidates at 5 failures', async () => {
  seedVersion({ versionId: 'draft-v1', status: 'DRAFT', revision: 1 });
  const { payload: chBody, otp } = await issueChallenge('draft-v1', {
    action: 'PUBLISH',
    revision: 1,
    effectiveFrom: '2026-12-15',
  });
  const wrongOtp = otp === '000000' ? '999999' : '000000';

  // Attempt 1 & 2 -> 400, attemptCount persisted
  for (const expectedAttempt of [1, 2]) {
    const res = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-v1/publish',
      { challengeId: chBody.challengeId, otp: wrongOtp, revision: 1, effectiveFrom: '2026-12-15' },
      { user: 'platformAdmin' }
    );
    assert.equal(res.status, 400);
    assert.equal(store.challenges.get(chBody.challengeId)!.attemptCount, expectedAttempt);
  }

  // Attempt 3 -> 429 (30s cooldown), persisted
  const res3 = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    { challengeId: chBody.challengeId, otp: wrongOtp, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(res3.status, 429);
  assert.equal(res3.headers.get('retry-after'), '30');
  assert.equal(store.challenges.get(chBody.challengeId)!.attemptCount, 3);

  // Even correct OTP during 30s cooldown is blocked with 429
  const duringLock = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    { challengeId: chBody.challengeId, otp, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(duringLock.status, 429);

  // Advance 31s -> Attempt 4 -> 429 (120s cooldown)
  currentNow = new Date(currentNow.getTime() + 31_000);
  const res4 = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    { challengeId: chBody.challengeId, otp: wrongOtp, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(res4.status, 429);
  assert.equal(res4.headers.get('retry-after'), '120');
  assert.equal(store.challenges.get(chBody.challengeId)!.attemptCount, 4);

  // Advance 121s -> Attempt 5 -> 429 (900s lockout + permanent invalidation)
  currentNow = new Date(currentNow.getTime() + 121_000);
  const res5 = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    { challengeId: chBody.challengeId, otp: wrongOtp, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(res5.status, 429);
  assert.equal(res5.headers.get('retry-after'), '900');
  const finalChallenge = store.challenges.get(chBody.challengeId)!;
  assert.equal(finalChallenge.attemptCount, 5);
  assert.notEqual(finalChallenge.invalidatedAt, null);

  // Advance past 900s -> even valid OTP is permanently rejected because challenge is invalidated
  currentNow = new Date(currentNow.getTime() + 901_000);
  const afterMax = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    { challengeId: chBody.challengeId, otp, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(afterMax.status, 409);
  assert.equal(store.versions.get('draft-v1')!.status, 'DRAFT');
});

test('rejects expired OTP after 5 minutes and enforces resend cooldown, 15-min cap, and prior challenge invalidation', async () => {
  seedVersion({ versionId: 'draft-v1', status: 'DRAFT', revision: 1 });

  const { payload: ch1, otp: otp1 } = await issueChallenge('draft-v1', {
    action: 'PUBLISH',
    revision: 1,
    effectiveFrom: '2026-12-15',
  });

  // Immediate resend -> 429 cooldown with Retry-After
  const immediateResend = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publication-challenge',
    { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(immediateResend.status, 429);
  assert.equal(immediateResend.headers.get('retry-after'), '30');

  // Advance 31s -> resend succeeds and invalidates ch1
  currentNow = new Date(currentNow.getTime() + 31_000);
  const { res: res2, payload: ch2, otp: otp2 } = await issueChallenge('draft-v1', {
    action: 'PUBLISH',
    revision: 1,
    effectiveFrom: '2026-12-15',
  });
  assert.equal(res2.status, 201);
  assert.notEqual(store.challenges.get(ch1.challengeId)!.invalidatedAt, null);

  // Old OTP1 rejected
  const useOldOtp = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    { challengeId: ch1.challengeId, otp: otp1, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(useOldOtp.status, 409);

  // Issue 3 more challenges (total 5 in 15 min), then 6th hits 15-min window cap (429)
  for (let i = 0; i < 3; i += 1) {
    currentNow = new Date(currentNow.getTime() + 31_000);
    const { res } = await issueChallenge('draft-v1', {
      action: 'PUBLISH',
      revision: 1,
      effectiveFrom: '2026-12-15',
    });
    assert.equal(res.status, 201);
  }
  currentNow = new Date(currentNow.getTime() + 31_000);
  const sixthRes = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publication-challenge',
    { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(sixthRes.status, 429);
  assert.equal(sixthRes.headers.get('retry-after'), '900');

  // Advance past 5-minute expiry -> ch2 (and latest) expired
  currentNow = new Date(currentNow.getTime() + 5 * 60 * 1000 + 1_000);
  const latestCh = Array.from(store.challenges.values()).find((c) => c.invalidatedAt === null)!;
  const latestOtp = dispatchedEmails[dispatchedEmails.length - 1]!.otp;
  assert.notEqual(latestOtp, otp2);

  const expiredRes = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publish',
    {
      challengeId: latestCh.challengeId,
      otp: latestOtp,
      revision: 1,
      effectiveFrom: '2026-12-15',
    },
    { user: 'platformAdmin' }
  );
  assert.equal(expiredRes.status, 400);
  assert.equal((await expiredRes.json()).code, 'STEP_UP_CHALLENGE_EXPIRED');
  assert.equal(store.versions.get('draft-v1')!.status, 'DRAFT');
});

test('enforces strict challenge bindings: wrong actor, wrong session, wrong action, wrong versionId, wrong revision, changed draft, changed effectiveFrom', async () => {
  seedVersion({ versionId: 'draft-a', status: 'DRAFT', revision: 1, effectiveFrom: '2026-12-15' });
  seedVersion({ versionId: 'draft-b', status: 'DRAFT', revision: 1, effectiveFrom: '2026-12-20' });

  const { payload: chA, otp: otpA } = await issueChallenge('draft-a', {
    action: 'PUBLISH',
    revision: 1,
    effectiveFrom: '2026-12-15',
  });

  // Wrong actor (Admin B) -> generic 400
  const wrongActor = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdminB' }
  );
  assert.equal(wrongActor.status, 400);
  assert.equal((await wrongActor.json()).code, 'INVALID_STEP_UP_CHALLENGE');

  // Wrong session ID (same actor, different session) -> generic 400
  const wrongSession = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdminWrongSession' }
  );
  assert.equal(wrongSession.status, 400);
  assert.equal((await wrongSession.json()).code, 'INVALID_STEP_UP_CHALLENGE');

  // Wrong action (PUBLISH challenge submitted to /retire) -> generic 400
  const wrongAction = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/retire',
    { challengeId: chA.challengeId, otp: otpA, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(wrongAction.status, 400);
  assert.equal((await wrongAction.json()).code, 'INVALID_STEP_UP_CHALLENGE');

  // Wrong versionId -> generic 400
  const wrongVersion = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-b/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(wrongVersion.status, 400);
  assert.equal((await wrongVersion.json()).code, 'INVALID_STEP_UP_CHALLENGE');

  // Wrong revision -> 409
  const wrongRevision = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 2, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(wrongRevision.status, 409);

  // Changed effectiveFrom after challenge -> 409
  const changedDate = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 1, effectiveFrom: '2026-12-25' },
    { user: 'platformAdmin' }
  );
  assert.equal(changedDate.status, 409);
  assert.equal((await changedDate.json()).code, 'STEP_UP_BINDING_MISMATCH');

  // Changed draft after challenge (PATCH rev 1 -> rev 2) invalidates prior challenge
  const patchRes = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/draft-a',
    { revision: 1, perBedMonthlyPaise: 350 },
    { user: 'platformAdmin' }
  );
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).revision, 2);

  const staleAfterEditRev1 = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(staleAfterEditRev1.status, 409);
  assert.equal((await staleAfterEditRev1.json()).code, 'STALE_PRICING_VERSION');

  const staleAfterEditRev2 = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-a/publish',
    { challengeId: chA.challengeId, otp: otpA, revision: 2, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(staleAfterEditRev2.status, 409);
  assert.equal(store.versions.get('draft-a')!.status, 'DRAFT');
  assert.equal(store.challenges.get(chA.challengeId)!.consumedAt, null);
});

test('concurrent publication returns [200, 409] and audit failure rolls back both status and challenge consumption', async () => {
  seedVersion({ versionId: 'draft-conc', status: 'DRAFT', revision: 1 });
  const { payload: chConc, otp: otpConc } = await issueChallenge('draft-conc', {
    action: 'PUBLISH',
    revision: 1,
    effectiveFrom: '2026-12-15',
  });

  const [r1, r2] = await Promise.all([
    requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-conc/publish',
      { challengeId: chConc.challengeId, otp: otpConc, revision: 1, effectiveFrom: '2026-12-15' },
      { user: 'platformAdmin' }
    ),
    requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-conc/publish',
      { challengeId: chConc.challengeId, otp: otpConc, revision: 1, effectiveFrom: '2026-12-15' },
      { user: 'platformAdmin' }
    ),
  ]);
  assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 409]);
  assert.equal(store.auditLogs.length, 1);

  // Audit insertion failure rolls back publish AND retire
  const origConsoleError = console.error;
  console.error = () => {};
  try {
    seedVersion({ versionId: 'draft-rollback', status: 'DRAFT', revision: 1, effectiveFrom: '2026-12-20' });
    const { payload: chRb, otp: otpRb } = await issueChallenge('draft-rollback', {
      action: 'PUBLISH',
      revision: 1,
      effectiveFrom: '2026-12-20',
    });

    store.failNextAuditInsert = true;
    const failedPub = await requestJson(
      'POST',
      '/api/platform/pricing-versions/draft-rollback/publish',
      { challengeId: chRb.challengeId, otp: otpRb, revision: 1, effectiveFrom: '2026-12-20' },
      { user: 'platformAdmin' }
    );
    assert.equal(failedPub.status, 500);
    assert.deepEqual(await failedPub.json(), {
      error: 'Pricing version could not be published.',
      code: 'INTERNAL_SERVER_ERROR',
    });
    assert.equal(store.versions.get('draft-rollback')!.status, 'DRAFT');
    assert.equal(store.versions.get('draft-rollback')!.publishedByUserId, null);
    assert.equal(store.versions.get('draft-rollback')!.publishedAt, null);
    assert.equal(store.challenges.get(chRb.challengeId)!.consumedAt, null);

    // Also verify audit failure rollback on RETIRE
    seedVersion({
      versionId: 'future-pub-rollback',
      status: 'PUBLISHED',
      revision: 1,
      effectiveFrom: '2026-12-25',
      publishedByUserId: 1,
      publishedAt: new Date('2026-11-27T11:00:00.000Z'),
    });
    currentNow = new Date(currentNow.getTime() + 31_000);
    const { payload: chRetRb, otp: otpRetRb } = await issueChallenge('future-pub-rollback', {
      action: 'RETIRE',
      revision: 1,
      effectiveFrom: '2026-12-25',
    });
    store.failNextAuditInsert = true;
    const failedRet = await requestJson(
      'POST',
      '/api/platform/pricing-versions/future-pub-rollback/retire',
      { challengeId: chRetRb.challengeId, otp: otpRetRb, revision: 1, effectiveFrom: '2026-12-25' },
      { user: 'platformAdmin' }
    );
    assert.equal(failedRet.status, 500);
    assert.equal(store.versions.get('future-pub-rollback')!.status, 'PUBLISHED');
    assert.equal(store.challenges.get(chRetRb.challengeId)!.consumedAt, null);
  } finally {
    console.error = origConsoleError;
  }
});

test('safe retirement policy blocks sole and newest-effective PUBLISHED versions and allows future-scheduled and superseded historical versions', async () => {
  // Sole currently effective LAUNCH version -> blocked 409 UNSAFE_PRICING_RETIREMENT
  seedVersion({
    versionId: 'launch-sole-current',
    offer: 'LAUNCH',
    status: 'PUBLISHED',
    effectiveFrom: '2026-11-01',
    publishedByUserId: 1,
    publishedAt: new Date('2026-10-25T10:00:00.000Z'),
  });
  const soleChallenge = await requestJson(
    'POST',
    '/api/platform/pricing-versions/launch-sole-current/publication-challenge',
    { action: 'RETIRE', revision: 1, effectiveFrom: '2026-11-01' },
    { user: 'platformAdmin' }
  );
  assert.equal(soleChallenge.status, 409);
  assert.equal((await soleChallenge.json()).code, 'UNSAFE_PRICING_RETIREMENT');

  // Add newer currently effective LAUNCH version -> newest effective is still blocked, older becomes retireable!
  seedVersion({
    versionId: 'launch-newer-current',
    offer: 'LAUNCH',
    status: 'PUBLISHED',
    effectiveFrom: '2026-11-20',
    publishedByUserId: 1,
    publishedAt: new Date('2026-11-15T10:00:00.000Z'),
  });
  // Add future-scheduled LAUNCH version (effective tomorrow in IST) -> retireable today
  seedVersion({
    versionId: 'launch-future',
    offer: 'LAUNCH',
    status: 'PUBLISHED',
    effectiveFrom: '2026-11-28',
    publishedByUserId: 1,
    publishedAt: new Date('2026-11-20T10:00:00.000Z'),
  });

  const newestChallenge = await requestJson(
    'POST',
    '/api/platform/pricing-versions/launch-newer-current/publication-challenge',
    { action: 'RETIRE', revision: 1, effectiveFrom: '2026-11-20' },
    { user: 'platformAdmin' }
  );
  assert.equal(newestChallenge.status, 409);
  assert.equal((await newestChallenge.json()).code, 'UNSAFE_PRICING_RETIREMENT');

  // Retire superseded historical version -> 200
  const { res: histChRes, payload: histCh, otp: histOtp } = await issueChallenge('launch-sole-current', {
    action: 'RETIRE',
    revision: 1,
    effectiveFrom: '2026-11-01',
  });
  assert.equal(histChRes.status, 201);
  const histRetireRes = await requestJson(
    'POST',
    '/api/platform/pricing-versions/launch-sole-current/retire',
    { challengeId: histCh.challengeId, otp: histOtp, revision: 1, effectiveFrom: '2026-11-01' },
    { user: 'platformAdmin', requestId: 'req-retire-hist' }
  );
  assert.equal(histRetireRes.status, 200);
  assert.equal((await histRetireRes.json()).status, 'RETIRED');

  // Retire future-scheduled version just before IST midnight (2026-11-27 23:58 IST = 18:28Z)
  currentNow = new Date('2026-11-27T18:28:00.000Z');
  const { res: futChRes, payload: futCh, otp: futOtp } = await issueChallenge('launch-future', {
    action: 'RETIRE',
    revision: 1,
    effectiveFrom: '2026-11-28',
  });
  assert.equal(futChRes.status, 201);

  // TOCTOU IST midnight crossing: 3 minutes later (2026-11-28 00:01 IST = 18:31Z), OTP is still valid
  // (within 5m), but launch-future is now currently effective -> Step B MUST block 409 UNSAFE_PRICING_RETIREMENT!
  currentNow = new Date('2026-11-27T18:31:00.000Z');
  const unsafeAfterClockJump = await requestJson(
    'POST',
    '/api/platform/pricing-versions/launch-future/retire',
    { challengeId: futCh.challengeId, otp: futOtp, revision: 1, effectiveFrom: '2026-11-28' },
    { user: 'platformAdmin' }
  );
  assert.equal(unsafeAfterClockJump.status, 409);
  assert.equal((await unsafeAfterClockJump.json()).code, 'UNSAFE_PRICING_RETIREMENT');

  // When executed before IST midnight (2026-11-27 23:59 IST = 18:29Z) -> retire succeeds!
  currentNow = new Date('2026-11-27T18:29:00.000Z');
  const futRetireRes = await requestJson(
    'POST',
    '/api/platform/pricing-versions/launch-future/retire',
    { challengeId: futCh.challengeId, otp: futOtp, revision: 1, effectiveFrom: '2026-11-28' },
    { user: 'platformAdmin', requestId: 'req-retire-fut' }
  );
  assert.equal(futRetireRes.status, 200);
  assert.equal((await futRetireRes.json()).status, 'RETIRED');
  assert.equal(store.organizationAssignments.length, 0);
});

test('fails closed with 503 STEP_UP_EMAIL_UNAVAILABLE when email transport is unconfigured and invalidates challenge', async () => {
  seedVersion({ versionId: 'draft-v1', status: 'DRAFT', revision: 1 });

  const res = await requestJson(
    'POST',
    '/api/platform/pricing-versions/draft-v1/publication-challenge-default-email',
    { action: 'PUBLISH', revision: 1, effectiveFrom: '2026-12-15' },
    { user: 'platformAdmin' }
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'STEP_UP_EMAIL_UNAVAILABLE');
  assert.equal(store.challenges.size, 1);
  const ch = Array.from(store.challenges.values())[0]!;
  assert.notEqual(ch.invalidatedAt, null);
});
