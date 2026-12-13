import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import express, { Router } from 'express';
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
process.env.SQL_DB_NAME = 'pricing_drafts_http_test_unused';
process.env.SQL_USER = 'pricing_drafts_http_test_unused';
process.env.SQL_PASSWORD = 'pricing_drafts_http_test_unused';

const [
  { schema },
  { createRequestIdMiddleware, resolveRequestId },
  { logAudit, recordAuditTx, sanitizeAuditMetadata },
  { createRequireAuth, createRequirePlatformAdmin },
  { platformRouter },
  { createPricingVersionDraftHandler, updatePricingVersionDraftHandler },
] = await Promise.all([
  import('../../db/index.ts'),
  import('../../middleware/requestId.ts'),
  import('../audit.ts'),
  import('../../middleware/auth.ts'),
  import('./platform.ts'),
  import('./platformPricingVersions.ts'),
]);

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

function cloneRow(row: PersistedPricingVersionRow): PersistedPricingVersionRow {
  return {
    ...row,
    createdAt: new Date(row.createdAt.getTime()),
    publishedAt: row.publishedAt ? new Date(row.publishedAt.getTime()) : null,
  };
}

function cloneAudit(log: StoredAuditLog): StoredAuditLog {
  return structuredClone(log);
}

class InMemoryPricingDraftRepository implements PricingDraftRepository {
  versions = new Map<string, PersistedPricingVersionRow>();
  auditLogs: StoredAuditLog[] = [];
  users = new Map<number, { id: number; name: string }>([
    [1, { id: 1, name: 'Platform Admin' }],
    [5, { id: 5, name: 'Second Platform Admin' }],
  ]);

  failNextAuditInsert = false;
  enableRowLocking = true;
  beforeConditionalUpdateHook: (() => Promise<void>) | null = null;
  private lockTail: Promise<void> = Promise.resolve();

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.enableRowLocking) {
      return fn();
    }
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

  async transaction<T>(fn: (tx: PricingDraftTx) => Promise<T>): Promise<T> {
    return this.withLock(async () => {
      const workingVersions = new Map<string, PersistedPricingVersionRow>(
        Array.from(this.versions.entries(), ([key, row]) => [key, cloneRow(row)])
      );
      const workingAuditLogs = this.auditLogs.map(cloneAudit);

      const tx: PricingDraftTx = {
        insertDraft: async (row: NewPricingDraftRow) => {
          if (workingVersions.has(row.versionId)) {
            throw Object.assign(new Error('duplicate key value violates unique constraint "pricing_versions_pkey"'), {
              code: '23505',
            });
          }
          for (const existing of workingVersions.values()) {
            if (existing.offer === row.offer && existing.effectiveFrom === row.effectiveFrom) {
              throw Object.assign(
                new Error('duplicate key value violates unique constraint "pricing_versions_offer_effective_unique_idx"'),
                { code: '23505' }
              );
            }
          }
          const created: PersistedPricingVersionRow = {
            ...row,
            createdAt: new Date('2026-11-27T12:00:00.000Z'),
            publishedByUserId: null,
            publishedAt: null,
          };
          workingVersions.set(created.versionId, cloneRow(created));
          return cloneRow(created);
        },
        lockByVersionId: async (versionId: string) => {
          const found = workingVersions.get(versionId);
          return found ? cloneRow(found) : null;
        },
        conditionalUpdateDraft: async ({ versionId, expectedRevision, nextRevision, patch }) => {
          if (this.beforeConditionalUpdateHook) {
            await this.beforeConditionalUpdateHook();
          }
          const targetMap = this.enableRowLocking ? workingVersions : this.versions;
          const current = targetMap.get(versionId);
          if (!current || current.status !== 'DRAFT' || current.revision !== expectedRevision) {
            return null;
          }
          for (const other of targetMap.values()) {
            if (
              other.versionId !== versionId &&
              other.offer === current.offer &&
              other.effectiveFrom === patch.effectiveFrom
            ) {
              throw Object.assign(
                new Error('duplicate key value violates unique constraint "pricing_versions_offer_effective_unique_idx"'),
                { code: '23505' }
              );
            }
          }
          const updated: PersistedPricingVersionRow = {
            ...current,
            effectiveFrom: patch.effectiveFrom,
            firstPropertyMonthlyPaise: patch.firstPropertyMonthlyPaise,
            additionalPropertyMonthlyPaise: patch.additionalPropertyMonthlyPaise,
            perBedMonthlyPaise: patch.perBedMonthlyPaise,
            minimumMonthlyPaise: patch.minimumMonthlyPaise,
            annualDiscountBasisPoints: patch.annualDiscountBasisPoints,
            trialDurationDays: patch.trialDurationDays,
            priceLockMonths: patch.priceLockMonths,
            whatsappUtilityPerMessagePaise: patch.whatsappUtilityPerMessagePaise,
            whatsappMarketingPerMessagePaise: patch.whatsappMarketingPerMessagePaise,
            emailFreePerBedPerMonth: patch.emailFreePerBedPerMonth,
            inAppPerMessagePaise: patch.inAppPerMessagePaise,
            revision: nextRevision,
          };
          workingVersions.set(versionId, cloneRow(updated));
          if (!this.enableRowLocking) {
            this.versions.set(versionId, cloneRow(updated));
          }
          return cloneRow(updated);
        },
        findUserSummary: async (userId: number) => {
          return this.users.get(userId) ?? null;
        },
        auditExecutor: {
          insert: (table) => ({
            values: async (values) => {
              assert.equal(table, schema.auditLogs);
              if (this.failNextAuditInsert) {
                this.failNextAuditInsert = false;
                throw new Error('simulated audit_logs constraint failure');
              }
              workingAuditLogs.push({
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
      }
      this.auditLogs = workingAuditLogs;
      return result;
    });
  }
}

const authUsers: Record<string, { active: boolean; user: AuthUser; organizationSlug: string }> = {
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
  },
};

const repository = new InMemoryPricingDraftRepository();

let server: Server;
let baseUrl = '';

function validCreatePayload(overrides: Record<string, unknown> = {}) {
  return {
    versionId: 'launch-2026-12',
    offer: 'LAUNCH',
    effectiveFrom: '2026-12-01',
    firstPropertyMonthlyPaise: 5_000,
    additionalPropertyMonthlyPaise: 5_000,
    perBedMonthlyPaise: 100,
    minimumMonthlyPaise: 9_900,
    annualDiscountBasisPoints: 1_000,
    trialDurationDays: 30,
    priceLockMonths: 12,
    whatsappUtilityPerMessagePaise: 18,
    whatsappMarketingPerMessagePaise: 135,
    emailFreePerBedPerMonth: 10,
    ...overrides,
  };
}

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
  repository.versions.set(row.versionId, cloneRow(row));
  return row;
}

async function requestJson(
  method: 'POST' | 'PATCH',
  path: string,
  body: unknown,
  options: { user?: string; requestId?: string } = {}
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (options.user) headers['x-test-user'] = options.user;
  if (options.requestId) headers['x-request-id'] = options.requestId;

  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}

before(async () => {
  const testPlatformRouter = Router();
  testPlatformRouter.use(
    createRequireAuth(async (req) => {
      const userKey = req.headers['x-test-user'];
      const identity = authUsers[typeof userKey === 'string' ? userKey : ''];
      if (!identity || !identity.active) return null;
      return { user: identity.user, authMethod: 'SESSION' };
    }),
    createRequirePlatformAdmin(async (organizationId) => {
      const identity = Object.values(authUsers).find(
        (candidate) => candidate.user.organizationId === organizationId
      );
      return identity?.organizationSlug ?? null;
    })
  );
  testPlatformRouter.post('/pricing-versions', createPricingVersionDraftHandler(repository));
  testPlatformRouter.patch('/pricing-versions/:versionId', updatePricingVersionDraftHandler(repository));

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
  repository.versions.clear();
  repository.auditLogs = [];
  repository.failNextAuditInsert = false;
  repository.enableRowLocking = true;
  repository.beforeConditionalUpdateHook = null;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('production platform router rejects unauthenticated draft create and update requests', async () => {
  const createRes = await requestJson('POST', '/actual/api/platform/pricing-versions', validCreatePayload());
  assert.equal(createRes.status, 401);
  assert.deepEqual(await createRes.json(), { error: 'Authentication required' });

  const patchRes = await requestJson('PATCH', '/actual/api/platform/pricing-versions/draft-v1', {
    revision: 1,
    perBedMonthlyPaise: 200,
  });
  assert.equal(patchRes.status, 401);
  assert.deepEqual(await patchRes.json(), { error: 'Authentication required' });
});

test('requestId middleware preserves valid X-Request-Id and generates UUID for missing or unsafe headers', () => {
  assert.equal(resolveRequestId('req_corr-1234.abcd'), 'req_corr-1234.abcd');
  assert.match(
    resolveRequestId(undefined),
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  );
  assert.match(
    resolveRequestId('bad header\r\nvalue'),
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  );
  assert.match(
    resolveRequestId('short'),
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  );
});

test('creates a draft pricing version with strict projection, correlation ID, and transactional audit', async () => {
  const correlationId = 'req-create-draft-001';
  const response = await requestJson(
    'POST',
    '/api/platform/pricing-versions',
    validCreatePayload(),
    { user: 'platformAdmin', requestId: correlationId }
  );

  assert.equal(response.status, 201);
  assert.equal(response.headers.get('x-request-id'), correlationId);
  const payload = await response.json();

  assert.deepEqual(Object.keys(payload).sort(), [
    'additionalPropertyMonthlyPaise',
    'annualDiscountBasisPoints',
    'createdAt',
    'createdBy',
    'effectiveFrom',
    'emailFreePerBedPerMonth',
    'firstPropertyMonthlyPaise',
    'inAppPerMessagePaise',
    'minimumMonthlyPaise',
    'offer',
    'perBedMonthlyPaise',
    'priceLockMonths',
    'publishedAt',
    'publishedBy',
    'revision',
    'status',
    'trialDurationDays',
    'versionId',
    'whatsappMarketingPerMessagePaise',
    'whatsappUtilityPerMessagePaise',
  ]);
  assert.equal(payload.versionId, 'launch-2026-12');
  assert.equal(payload.offer, 'LAUNCH');
  assert.equal(payload.status, 'DRAFT');
  assert.equal(payload.revision, 1);
  assert.equal(payload.inAppPerMessagePaise, 0);
  assert.deepEqual(payload.createdBy, { id: 1, name: 'Platform Admin' });
  assert.equal(payload.publishedBy, null);
  assert.equal(payload.publishedAt, null);

  assert.equal(repository.auditLogs.length, 1);
  const audit = repository.auditLogs[0]!;
  assert.equal(audit.organizationId, 10);
  assert.equal(audit.actorUserId, 1);
  assert.equal(audit.actorName, 'Platform Admin');
  assert.equal(audit.actorRole, 'ADMIN');
  assert.equal(audit.action, 'PRICING_VERSION_DRAFT_CREATED');
  assert.equal(audit.entityType, 'PRICING_VERSION');
  assert.equal(audit.entityId, 'launch-2026-12');
  assert.equal(audit.metadata.revision, 1);
  assert.equal(audit.metadata.requestId, correlationId);
  assert.equal((audit.metadata.after as { versionId: string }).versionId, 'launch-2026-12');
});

test('rejects duplicate versionId or duplicate (offer, effectiveFrom) with 409 Conflict', async () => {
  seedVersion({ versionId: 'launch-existing', offer: 'LAUNCH', effectiveFrom: '2026-12-01' });

  const sameId = await requestJson(
    'POST',
    '/api/platform/pricing-versions',
    validCreatePayload({ versionId: 'launch-existing', effectiveFrom: '2026-12-10' }),
    { user: 'platformAdmin' }
  );
  assert.equal(sameId.status, 409);
  assert.equal((await sameId.json()).code, 'PRICING_VERSION_CONFLICT');

  const sameOfferDate = await requestJson(
    'POST',
    '/api/platform/pricing-versions',
    validCreatePayload({ versionId: 'launch-new-id', effectiveFrom: '2026-12-01' }),
    { user: 'platformAdmin' }
  );
  assert.equal(sameOfferDate.status, 409);
  assert.equal((await sameOfferDate.json()).code, 'PRICING_VERSION_CONFLICT');
});

test('edits an existing draft, increments revision, and records before/after transactional audit', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });
  const correlationId = 'req-patch-draft-002';

  const response = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/draft-v1',
    {
      revision: 1,
      perBedMonthlyPaise: 350,
      priceLockMonths: 6,
      annualDiscountBasisPoints: 1_200,
    },
    { user: 'platformAdminB', requestId: correlationId }
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-request-id'), correlationId);
  const payload = await response.json();
  assert.equal(payload.revision, 2);
  assert.equal(payload.perBedMonthlyPaise, 350);
  assert.equal(payload.priceLockMonths, 6);
  assert.equal(payload.annualDiscountBasisPoints, 1_200);
  assert.deepEqual(payload.createdBy, { id: 1, name: 'Platform Admin' });

  assert.equal(repository.auditLogs.length, 1);
  const audit = repository.auditLogs[0]!;
  assert.equal(audit.actorUserId, 5);
  assert.equal(audit.action, 'PRICING_VERSION_DRAFT_UPDATED');
  assert.equal(audit.metadata.previousRevision, 1);
  assert.equal(audit.metadata.revision, 2);
  assert.equal(audit.metadata.requestId, correlationId);
  assert.equal((audit.metadata.before as { perBedMonthlyPaise: number }).perBedMonthlyPaise, 300);
  assert.equal((audit.metadata.after as { perBedMonthlyPaise: number }).perBedMonthlyPaise, 350);
});

test('rejects invalid create and patch payloads with 400 and performs zero mutations', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });

  const invalidCreatePayloads = [
    validCreatePayload({ versionId: '   ' }),
    validCreatePayload({ versionId: 'bad/id' }),
    validCreatePayload({ offer: 'ENTERPRISE' }),
    validCreatePayload({ effectiveFrom: '2026-02-30' }),
    validCreatePayload({ firstPropertyMonthlyPaise: -1 }),
    validCreatePayload({ perBedMonthlyPaise: 12.5 }),
    validCreatePayload({ annualDiscountBasisPoints: 10_001 }),
    validCreatePayload({ trialDurationDays: 0 }),
    validCreatePayload({ inAppPerMessagePaise: 1 }),
  ];

  for (const body of invalidCreatePayloads) {
    const res = await requestJson('POST', '/api/platform/pricing-versions', body, {
      user: 'platformAdmin',
    });
    assert.equal(res.status, 400);
  }

  const invalidPatchPayloads = [
    {},
    { perBedMonthlyPaise: 400 },
    { revision: 1 },
    { revision: 0, perBedMonthlyPaise: 400 },
    { revision: -1, perBedMonthlyPaise: 400 },
    { revision: 1, inAppPerMessagePaise: 5 },
    { revision: 1, effectiveFrom: '2026-02-30' },
    { revision: 1, trialDurationDays: 0 },
    { revision: 1, annualDiscountBasisPoints: 10_001 },
  ];

  for (const body of invalidPatchPayloads) {
    const res = await requestJson('PATCH', '/api/platform/pricing-versions/draft-v1', body, {
      user: 'platformAdmin',
    });
    assert.equal(res.status, 400);
  }

  const invalidParam = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/%20',
    { revision: 1, perBedMonthlyPaise: 400 },
    { user: 'platformAdmin' }
  );
  assert.equal(invalidParam.status, 400);
  assert.equal(repository.versions.get('draft-v1')!.revision, 1);
  assert.equal(repository.auditLogs.length, 0);
});

test('returns 404 when editing a missing version and 409 when editing PUBLISHED or RETIRED versions', async () => {
  seedVersion({
    versionId: 'published-v1',
    status: 'PUBLISHED',
    publishedByUserId: 1,
    publishedAt: new Date('2026-11-27T11:00:00.000Z'),
  });
  seedVersion({
    versionId: 'retired-v1',
    status: 'RETIRED',
    effectiveFrom: '2026-12-20',
    publishedByUserId: 1,
    publishedAt: new Date('2026-11-27T11:00:00.000Z'),
  });

  const missing = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/does-not-exist',
    { revision: 1, perBedMonthlyPaise: 400 },
    { user: 'platformAdmin' }
  );
  assert.equal(missing.status, 404);

  const published = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/published-v1',
    { revision: 1, perBedMonthlyPaise: 400 },
    { user: 'platformAdmin' }
  );
  assert.equal(published.status, 409);
  assert.equal((await published.json()).code, 'PRICING_VERSION_NOT_EDITABLE');

  const retired = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/retired-v1',
    { revision: 1, perBedMonthlyPaise: 400 },
    { user: 'platformAdmin' }
  );
  assert.equal(retired.status, 409);
  assert.equal((await retired.json()).code, 'PRICING_VERSION_NOT_EDITABLE');
  assert.equal(repository.auditLogs.length, 0);
});

test('rejects stale revision with 409 STALE_PRICING_VERSION and currentRevision', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 2 });

  const stale = await requestJson(
    'PATCH',
    '/api/platform/pricing-versions/draft-v1',
    { revision: 1, perBedMonthlyPaise: 500 },
    { user: 'platformAdmin' }
  );
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(body.code, 'STALE_PRICING_VERSION');
  assert.equal(body.currentRevision, 2);
  assert.match(body.error, /reload/i);
  assert.equal(repository.versions.get('draft-v1')!.perBedMonthlyPaise, 300n);
  assert.equal(repository.auditLogs.length, 0);
});

test('concurrent updates on the same revision allow only one winner and return 409 for the loser', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });

  const [resA, resB] = await Promise.all([
    requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      { revision: 1, perBedMonthlyPaise: 310 },
      { user: 'platformAdmin' }
    ),
    requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      { revision: 1, perBedMonthlyPaise: 320 },
      { user: 'platformAdminB' }
    ),
  ]);

  const statuses = [resA.status, resB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);

  const loserBody = resA.status === 409 ? await resA.json() : await resB.json();
  assert.equal(loserBody.code, 'STALE_PRICING_VERSION');
  assert.equal(loserBody.currentRevision, 2);
  assert.equal(repository.versions.get('draft-v1')!.revision, 2);
  assert.equal(repository.auditLogs.length, 1);
});

test('conditional update catches races even when two transactions read revision 1 before updating', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });
  repository.enableRowLocking = false;

  let arrived = 0;
  let releaseBarrier!: () => void;
  const barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });
  repository.beforeConditionalUpdateHook = async () => {
    arrived += 1;
    if (arrived === 2) {
      releaseBarrier();
    } else {
      await barrier;
    }
  };

  const [resA, resB] = await Promise.all([
    requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      { revision: 1, perBedMonthlyPaise: 410 },
      { user: 'platformAdmin' }
    ),
    requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      { revision: 1, perBedMonthlyPaise: 420 },
      { user: 'platformAdminB' }
    ),
  ]);

  const statuses = [resA.status, resB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const loserBody = resA.status === 409 ? await resA.json() : await resB.json();
  assert.equal(loserBody.code, 'STALE_PRICING_VERSION');
  assert.equal(repository.versions.get('draft-v1')!.revision, 2);
  assert.equal(repository.auditLogs.length, 1);
});

test('audit insertion failure rolls back both draft creation and draft updates without leaking internals', async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    repository.failNextAuditInsert = true;
    const failedCreate = await requestJson(
      'POST',
      '/api/platform/pricing-versions',
      validCreatePayload({ versionId: 'rollback-create-v1' }),
      { user: 'platformAdmin' }
    );
    assert.equal(failedCreate.status, 500);
    const failedCreateBody = await failedCreate.json();
    assert.deepEqual(failedCreateBody, {
      error: 'Pricing draft could not be created.',
      code: 'INTERNAL_SERVER_ERROR',
    });
    assert.equal(repository.versions.has('rollback-create-v1'), false);
    assert.equal(repository.auditLogs.length, 0);

    seedVersion({ versionId: 'draft-v1', revision: 1, perBedMonthlyPaise: 300n });
    repository.failNextAuditInsert = true;
    const failedPatch = await requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      { revision: 1, perBedMonthlyPaise: 999 },
      { user: 'platformAdmin' }
    );
    assert.equal(failedPatch.status, 500);
    assert.deepEqual(await failedPatch.json(), {
      error: 'Pricing draft could not be updated.',
      code: 'INTERNAL_SERVER_ERROR',
    });
    assert.equal(repository.versions.get('draft-v1')!.revision, 1);
    assert.equal(repository.versions.get('draft-v1')!.perBedMonthlyPaise, 300n);
    assert.equal(repository.auditLogs.length, 0);
  } finally {
    console.error = originalConsoleError;
  }
});

test('enforces authentication and platform-admin authorization before accessing draft mutations', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });

  for (const [user, expectedStatus] of [
    [undefined, 401],
    ['inactiveAdmin', 401],
    ['nonAdmin', 403],
    ['otherAdmin', 403],
  ] as const) {
    const createRes = await requestJson(
      'POST',
      '/api/platform/pricing-versions',
      validCreatePayload({ versionId: 'unauth-v1' }),
      { user }
    );
    assert.equal(createRes.status, expectedStatus);

    const patchRes = await requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      { revision: 1, perBedMonthlyPaise: 999 },
      { user }
    );
    assert.equal(patchRes.status, expectedStatus);
  }

  assert.equal(repository.versions.has('unauth-v1'), false);
  assert.equal(repository.versions.get('draft-v1')!.revision, 1);
  assert.equal(repository.auditLogs.length, 0);
});

test('rejects client-supplied actor, status, revision, and immutable identity spoofing with 400', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });

  for (const spoofedCreate of [
    validCreatePayload({ createdByUserId: 999 }),
    validCreatePayload({ publishedByUserId: 999 }),
    validCreatePayload({ status: 'PUBLISHED' }),
    validCreatePayload({ revision: 5 }),
    validCreatePayload({ actorId: 999 }),
    validCreatePayload({ organizationId: 999 }),
  ]) {
    const res = await requestJson('POST', '/api/platform/pricing-versions', spoofedCreate, {
      user: 'platformAdmin',
    });
    assert.equal(res.status, 400);
  }

  for (const spoofedPatch of [
    { revision: 1, offer: 'LAUNCH' },
    { revision: 1, versionId: 'other-id' },
    { revision: 1, status: 'PUBLISHED' },
    { revision: 1, createdByUserId: 999 },
    { revision: 1, publishedByUserId: 999 },
    { revision: 1, actorId: 999 },
  ]) {
    const res = await requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      spoofedPatch,
      { user: 'platformAdmin' }
    );
    assert.equal(res.status, 400);
  }

  assert.equal(repository.versions.size, 1);
  assert.equal(repository.auditLogs.length, 0);
});

test('recordAuditTx sanitizes sensitive keys recursively, supports bigint, and propagates errors while logAudit preserves legacy behavior', async () => {
  const sanitized = sanitizeAuditMetadata({
    requestId: 'req-12345678',
    revision: 2,
    challengeId: 'challenge-uuid',
    tokenVersion: 1,
    otp: '987654',
    otpHash: 'hash-value',
    nested: {
      secret: 'top-secret',
      password: 'pw',
      authorization: 'Bearer xyz',
      cookie: 'pgdesk_session=abc',
      authToken: 'tok',
      after: {
        perBedMonthlyPaise: 300n,
      },
    },
    items: [{ token: 'leak', safe: 'ok' }],
  });

  assert.deepEqual(sanitized, {
    requestId: 'req-12345678',
    revision: 2,
    challengeId: 'challenge-uuid',
    tokenVersion: 1,
    nested: {
      after: {
        perBedMonthlyPaise: '300',
      },
    },
    items: [{ safe: 'ok' }],
  });
  assert.doesNotMatch(JSON.stringify(sanitized), /987654|hash-value|top-secret|Bearer|pgdesk_session|leak/);

  await assert.rejects(
    () =>
      recordAuditTx(
        {
          insert: () => ({
            values: async () => {
              throw new Error('audit insert failed');
            },
          }),
        },
        {
          organizationId: 10,
          actorUserId: 1,
          actorName: 'Platform Admin',
          actorRole: 'ADMIN',
          action: 'PRICING_VERSION_DRAFT_CREATED',
          entityType: 'PRICING_VERSION',
          entityId: 'v1',
        }
      ),
    /audit insert failed/
  );

  assert.equal(typeof logAudit, 'function');
});

test('sanitizeAuditMetadata preserves shared non-circular references, neutralizes prototype keys, and redacts suffixed secret keys', () => {
  const shared = { amountPaise: 100n, nested: { label: 'shared' } };
  const circularObj: Record<string, unknown> = { ok: true };
  circularObj.self = circularObj;
  const circularArr: unknown[] = ['head'];
  circularArr.push(circularArr);

  const sharedResult = sanitizeAuditMetadata({
    first: shared,
    second: shared,
    items: [shared, shared],
    circularObj,
    circularArr,
    clientApiKey: 'secret-api-key',
    awsAccessKey: 'AKIAEXAMPLE',
    nested: {
      accessKey: 'nested-access-key',
      dbCredential: 'db-cred',
      credentials: { user: 'u', pass: 'p' },
      tokenVersion: 3,
      safeField: 'kept',
    },
  });

  assert.deepEqual(sharedResult.first, { amountPaise: '100', nested: { label: 'shared' } });
  assert.deepEqual(sharedResult.second, { amountPaise: '100', nested: { label: 'shared' } });
  assert.deepEqual(sharedResult.items, [
    { amountPaise: '100', nested: { label: 'shared' } },
    { amountPaise: '100', nested: { label: 'shared' } },
  ]);
  assert.deepEqual(sharedResult.circularObj, { ok: true, self: '[Circular]' });
  assert.deepEqual(sharedResult.circularArr, ['head', '[Circular]']);
  assert.deepEqual(sharedResult.nested, { tokenVersion: 3, safeField: 'kept' });
  assert.equal(Object.prototype.hasOwnProperty.call(sharedResult, 'clientApiKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sharedResult, 'awsAccessKey'), false);
  assert.doesNotMatch(
    JSON.stringify(sharedResult),
    /secret-api-key|AKIAEXAMPLE|nested-access-key|db-cred/
  );

  const protoPayload = JSON.parse(
    '{"safe":"ok","__proto__":{"polluted":true,"hasOwnProperty":"evil","toString":"evil","toJSON":"evil"},"constructor":{"x":1},"prototype":{"y":2},"nested":{"__proto__":{"nestedPolluted":true},"ok":1}}'
  ) as Record<string, unknown>;
  const sanitizedProto = sanitizeAuditMetadata(protoPayload);

  assert.equal(Object.getPrototypeOf(sanitizedProto), Object.prototype);
  assert.equal(Object.getPrototypeOf(sanitizedProto.nested), Object.prototype);
  assert.deepEqual(Object.keys(sanitizedProto), ['safe', 'nested']);
  assert.deepEqual(sanitizedProto.nested, { ok: 1 });
  assert.equal((sanitizedProto as { polluted?: unknown }).polluted, undefined);
  assert.equal((sanitizedProto.nested as { nestedPolluted?: unknown }).nestedPolluted, undefined);
  assert.equal(typeof sanitizedProto.hasOwnProperty, 'function');
  assert.equal(typeof sanitizedProto.toString, 'function');
  assert.equal((sanitizedProto as { toJSON?: unknown }).toJSON, undefined);
  assert.equal(sanitizedProto.hasOwnProperty('safe'), true);

  const nullProtoPayload = JSON.parse('{"a":1,"__proto__":null}') as Record<string, unknown>;
  const sanitizedNullProto = sanitizeAuditMetadata(nullProtoPayload);
  assert.equal(Object.getPrototypeOf(sanitizedNullProto), Object.prototype);
  assert.equal(typeof sanitizedNullProto.hasOwnProperty, 'function');
  assert.equal(sanitizedNullProto.a, 1);
});

test('enforces PostgreSQL int4 bounds on integer columns while keeping bigint paise fields up to MAX_SAFE_INTEGER', async () => {
  seedVersion({ versionId: 'draft-v1', revision: 1 });

  const int4OverflowCreateFields = [
    { trialDurationDays: 2_147_483_648 },
    { priceLockMonths: 2_147_483_648 },
    { emailFreePerBedPerMonth: 2_147_483_648 },
  ];

  for (const override of int4OverflowCreateFields) {
    const res = await requestJson(
      'POST',
      '/api/platform/pricing-versions',
      validCreatePayload(override),
      { user: 'platformAdmin' }
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'INVALID_PRICING_DRAFT');
  }

  const int4OverflowPatchFields = [
    { revision: 2_147_483_648, perBedMonthlyPaise: 400 },
    { revision: 1, trialDurationDays: 2_147_483_648 },
    { revision: 1, priceLockMonths: 2_147_483_648 },
    { revision: 1, emailFreePerBedPerMonth: 2_147_483_648 },
  ];

  for (const body of int4OverflowPatchFields) {
    const res = await requestJson(
      'PATCH',
      '/api/platform/pricing-versions/draft-v1',
      body,
      { user: 'platformAdmin' }
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'INVALID_PRICING_DRAFT');
  }

  assert.equal(repository.versions.size, 1);
  assert.equal(repository.auditLogs.length, 0);

  const maxBoundsCreateRes = await requestJson(
    'POST',
    '/api/platform/pricing-versions',
    validCreatePayload({
      versionId: 'max-bounds-v1',
      firstPropertyMonthlyPaise: Number.MAX_SAFE_INTEGER,
      additionalPropertyMonthlyPaise: Number.MAX_SAFE_INTEGER,
      perBedMonthlyPaise: Number.MAX_SAFE_INTEGER,
      minimumMonthlyPaise: Number.MAX_SAFE_INTEGER,
      whatsappUtilityPerMessagePaise: Number.MAX_SAFE_INTEGER,
      whatsappMarketingPerMessagePaise: Number.MAX_SAFE_INTEGER,
      trialDurationDays: 2_147_483_647,
      priceLockMonths: 2_147_483_647,
      emailFreePerBedPerMonth: 2_147_483_647,
    }),
    { user: 'platformAdmin' }
  );
  assert.equal(maxBoundsCreateRes.status, 201);
  const maxPayload = await maxBoundsCreateRes.json();
  assert.equal(maxPayload.firstPropertyMonthlyPaise, Number.MAX_SAFE_INTEGER);
  assert.equal(maxPayload.trialDurationDays, 2_147_483_647);
  assert.equal(maxPayload.priceLockMonths, 2_147_483_647);
  assert.equal(maxPayload.emailFreePerBedPerMonth, 2_147_483_647);
});
