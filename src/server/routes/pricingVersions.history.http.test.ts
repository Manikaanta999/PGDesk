import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { after, before } from 'node:test';
import express, { Router } from 'express';
import type {
  PricingVersionDetailsRow,
  PricingVersionHistoryQuery,
  PricingVersionHistoryResult,
} from '../pricing/pricingVersionHistory.ts';
import type { AuthRequest, AuthUser } from '../../middleware/auth.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'pricing_history_http_test_unused';
process.env.SQL_USER = 'pricing_history_http_test_unused';
process.env.SQL_PASSWORD = 'pricing_history_http_test_unused';

const [
  { buildPricingVersionDetailsQuery, buildPricingVersionHistoryQueries },
  { db },
  { platformRouter },
  { createPricingVersionDetailsHandler, createPricingVersionHistoryHandler },
  { createRequireAuth, createRequirePlatformAdmin },
] = await Promise.all([
  import('../pricing/pricingVersionHistory.ts'),
  import('../../db/index.ts'),
  import('./platform.ts'),
  import('./platformPricingVersions.ts'),
  import('../../middleware/auth.ts'),
]);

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

const defaultCreator = { id: 7, name: 'Pricing Creator' };
const publishedBy = { id: 8, name: 'Pricing Publisher' };
const sampleVersion = {
  versionId: 'standard-2026-11',
  offer: 'STANDARD',
  effectiveFrom: '2026-11-27',
  status: 'PUBLISHED',
  createdBy: defaultCreator,
  createdAt: new Date('2026-11-20T10:00:00.000Z'),
  publishedBy,
  publishedAt: new Date('2026-11-22T10:00:00.000Z'),
};

function pricingVersionDetails(
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED',
  versionId: string
): PricingVersionDetailsRow {
  const isDraft = status === 'DRAFT';
  return {
    versionId,
    offer: 'STANDARD',
    effectiveFrom: '2026-11-27',
    firstPropertyMonthlyPaise: 123_456n,
    additionalPropertyMonthlyPaise: 45_678n,
    perBedMonthlyPaise: 333n,
    minimumMonthlyPaise: 99_999n,
    annualDiscountBasisPoints: 1_250,
    trialDurationDays: 14,
    priceLockMonths: null,
    whatsappUtilityPerMessagePaise: 29n,
    whatsappMarketingPerMessagePaise: 49n,
    emailFreePerBedPerMonth: 10,
    inAppPerMessagePaise: 0n,
    status,
    revision: 1,
    createdBy: defaultCreator,
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    publishedBy: isDraft ? null : publishedBy,
    publishedAt: isDraft ? null : new Date('2026-11-22T10:00:00.000Z'),
  };
}

let server: Server;
let baseUrl = '';
let historyCalls: PricingVersionHistoryQuery[] = [];
let historyResult: PricingVersionHistoryResult = { versions: [sampleVersion], total: 1 };
const detailCalls: string[] = [];
const detailRows = new Map<string, PricingVersionDetailsRow>([
  ['draft-v1', pricingVersionDetails('DRAFT', 'draft-v1')],
  ['published-v1', pricingVersionDetails('PUBLISHED', 'published-v1')],
  ['retired-v1', pricingVersionDetails('RETIRED', 'retired-v1')],
]);

const pricingHistoryHandler = createPricingVersionHistoryHandler(async (query) => {
  historyCalls.push(query);
  return historyResult;
});
const failedPricingHistoryHandler = createPricingVersionHistoryHandler(async () => {
  throw new Error('sensitive database error');
});
const pricingVersionDetailsHandler = createPricingVersionDetailsHandler(async (versionId) => {
  detailCalls.push(versionId);
  if (versionId === 'database-error') throw new Error('sensitive database error');
  return detailRows.get(versionId) ?? null;
});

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
testPlatformRouter.get('/pricing-versions', pricingHistoryHandler);
testPlatformRouter.get('/pricing-versions-error', failedPricingHistoryHandler);
testPlatformRouter.get('/pricing-versions/:versionId', pricingVersionDetailsHandler);

function get(path: string, user?: string) {
  return fetch(`${baseUrl}${path}`, {
    headers: user ? { 'x-test-user': user } : {},
  });
}

before(async () => {
  const app = express();
  app.use('/api/platform', testPlatformRouter);
  app.use('/actual/api/platform', platformRouter);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not start HTTP test server.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('the production platform router rejects an unauthenticated history request', async () => {
  const response = await get('/actual/api/platform/pricing-versions');
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Authentication required' });

  const detailsResponse = await get('/actual/api/platform/pricing-versions/draft-v1');
  assert.equal(detailsResponse.status, 401);
  assert.deepEqual(await detailsResponse.json(), { error: 'Authentication required' });
});

test('a valid platform administrator receives pricing version history', async () => {
  historyCalls = [];
  historyResult = { versions: [sampleVersion], total: 1 };

  const response = await get('/api/platform/pricing-versions', 'platformAdmin');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    versions: [
      {
        ...sampleVersion,
        createdAt: '2026-11-20T10:00:00.000Z',
        publishedAt: '2026-11-22T10:00:00.000Z',
        offer: 'STANDARD',
        status: 'PUBLISHED',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 25,
  });
  assert.equal(historyCalls.length, 1);
});

test('unauthenticated and inactive administrators are rejected before history lookup', async () => {
  historyCalls = [];

  const unauthenticated = await get('/api/platform/pricing-versions');
  const inactive = await get('/api/platform/pricing-versions', 'inactiveAdmin');
  assert.equal(unauthenticated.status, 401);
  assert.equal(inactive.status, 401);
  assert.equal(historyCalls.length, 0);
});

test('non-admin users and admins outside the reserved platform organization are rejected', async () => {
  historyCalls = [];

  const nonAdmin = await get('/api/platform/pricing-versions', 'nonAdmin');
  const otherAdmin = await get('/api/platform/pricing-versions', 'otherAdmin');
  assert.equal(nonAdmin.status, 403);
  assert.equal(otherAdmin.status, 403);
  assert.equal(historyCalls.length, 0);
});

test('details requests are denied by the production middleware chain before lookup', async () => {
  detailCalls.length = 0;

  const unauthenticated = await get('/api/platform/pricing-versions/draft-v1');
  const inactive = await get('/api/platform/pricing-versions/draft-v1', 'inactiveAdmin');
  const nonAdmin = await get('/api/platform/pricing-versions/draft-v1', 'nonAdmin');
  const otherAdmin = await get('/api/platform/pricing-versions/draft-v1', 'otherAdmin');

  assert.equal(unauthenticated.status, 401);
  assert.equal(inactive.status, 401);
  assert.equal(nonAdmin.status, 403);
  assert.equal(otherAdmin.status, 403);
  assert.equal(detailCalls.length, 0);
});

test('details API returns complete DRAFT, PUBLISHED, and RETIRED configurations', async () => {
  for (const [versionId, status] of [
    ['draft-v1', 'DRAFT'],
    ['published-v1', 'PUBLISHED'],
    ['retired-v1', 'RETIRED'],
  ] as const) {
    const response = await get(`/api/platform/pricing-versions/${versionId}`, 'platformAdmin');
    assert.equal(response.status, 200);

    const expectedPublisher = status === 'DRAFT' ? null : publishedBy;
    const expectedPublishedAt =
      status === 'DRAFT' ? null : '2026-11-22T10:00:00.000Z';
    const payload = await response.json();
    assert.deepEqual(payload, {
      versionId,
      offer: 'STANDARD',
      effectiveFrom: '2026-11-27',
      status,
      revision: 1,
      firstPropertyMonthlyPaise: 123_456,
      additionalPropertyMonthlyPaise: 45_678,
      perBedMonthlyPaise: 333,
      minimumMonthlyPaise: 99_999,
      annualDiscountBasisPoints: 1_250,
      trialDurationDays: 14,
      priceLockMonths: null,
      whatsappUtilityPerMessagePaise: 29,
      whatsappMarketingPerMessagePaise: 49,
      emailFreePerBedPerMonth: 10,
      inAppPerMessagePaise: 0,
      createdBy: defaultCreator,
      createdAt: '2026-11-20T10:00:00.000Z',
      publishedBy: expectedPublisher,
      publishedAt: expectedPublishedAt,
    });

    for (const { key, value } of [
      { key: 'firstPropertyMonthlyPaise', value: payload.firstPropertyMonthlyPaise },
      { key: 'additionalPropertyMonthlyPaise', value: payload.additionalPropertyMonthlyPaise },
      { key: 'perBedMonthlyPaise', value: payload.perBedMonthlyPaise },
      { key: 'minimumMonthlyPaise', value: payload.minimumMonthlyPaise },
      { key: 'annualDiscountBasisPoints', value: payload.annualDiscountBasisPoints },
      { key: 'whatsappUtilityPerMessagePaise', value: payload.whatsappUtilityPerMessagePaise },
      { key: 'whatsappMarketingPerMessagePaise', value: payload.whatsappMarketingPerMessagePaise },
      { key: 'inAppPerMessagePaise', value: payload.inAppPerMessagePaise },
      { key: 'revision', value: payload.revision },
    ]) {
      assert.equal(Number.isSafeInteger(value), true, `${key} must remain an integer`);
    }
  }
});

test('details returns 404 for missing versions and 400 for invalid IDs', async () => {
  detailCalls.length = 0;

  const missing = await get('/api/platform/pricing-versions/missing-v1', 'platformAdmin');
  const invalid = await get('/api/platform/pricing-versions/%20', 'platformAdmin');

  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Pricing version not found.' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'Invalid pricing version ID.' });
  assert.deepEqual(detailCalls, ['missing-v1']);
});

test('details failures return a generic response without exposing database errors', async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const response = await get('/api/platform/pricing-versions/database-error', 'platformAdmin');
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: 'Pricing version details could not be loaded.',
    });
  } finally {
    console.error = originalConsoleError;
  }
});

test('valid offer and status filters are passed to the history query', async () => {
  historyCalls = [];

  assert.equal(
    (await get('/api/platform/pricing-versions?offer=LAUNCH', 'platformAdmin')).status,
    200
  );
  assert.equal(
    (await get('/api/platform/pricing-versions?status=RETIRED', 'platformAdmin')).status,
    200
  );
  assert.deepEqual(historyCalls, [
    { offer: 'LAUNCH', page: 1, pageSize: 25 },
    { status: 'RETIRED', page: 1, pageSize: 25 },
  ]);
});

test('invalid filters and client-supplied identity query parameters are rejected', async () => {
  historyCalls = [];
  for (const query of [
    'offer=ENTERPRISE',
    'offer=LAUNCH&offer=STANDARD',
    'status=ARCHIVED',
    'status=DRAFT&status=PUBLISHED',
    'actorId=1',
    'organizationId=10',
  ]) {
    const response = await get(`/api/platform/pricing-versions?${query}`, 'platformAdmin');
    assert.equal(response.status, 400, query);
  }
  assert.equal(historyCalls.length, 0);
});

test('custom pagination is accepted and page size is capped at 100', async () => {
  historyCalls = [];

  assert.equal(
    (await get('/api/platform/pricing-versions?page=3&pageSize=8', 'platformAdmin')).status,
    200
  );
  assert.equal(
    (await get('/api/platform/pricing-versions?pageSize=500', 'platformAdmin')).status,
    200
  );
  assert.deepEqual(historyCalls, [
    { page: 3, pageSize: 8 },
    { page: 1, pageSize: 100 },
  ]);
});

test('invalid pagination values are rejected', async () => {
  historyCalls = [];
  for (const query of [
    'page=0',
    'page=-1',
    'page=1.5',
    'page=Infinity',
    'page=1&page=2',
    'page=9007199254740991&pageSize=100',
    'pageSize=0',
    'pageSize=-5',
    'pageSize=2.5',
    'pageSize=1&pageSize=2',
  ]) {
    const response = await get(`/api/platform/pricing-versions?${query}`, 'platformAdmin');
    assert.equal(response.status, 400, query);
  }
  assert.equal(historyCalls.length, 0);
});

test('database failures return a generic response without exposing error details', async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const response = await get('/api/platform/pricing-versions-error', 'platformAdmin');
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: 'Pricing version history could not be loaded.',
    });
  } finally {
    console.error = originalConsoleError;
  }
});

test('history returns the total count and correctly represents empty results', async () => {
  historyResult = { versions: [sampleVersion], total: 11 };
  const populatedResponse = await get('/api/platform/pricing-versions?page=2', 'platformAdmin');
  const populated = await populatedResponse.json();
  assert.equal(populated.total, 11);
  assert.equal(populated.page, 2);

  historyResult = { versions: [], total: 0 };
  const emptyResponse = await get('/api/platform/pricing-versions', 'platformAdmin');
  assert.deepEqual(await emptyResponse.json(), {
    versions: [],
    total: 0,
    page: 1,
    pageSize: 25,
  });
});

test('draft versions return null publication metadata', async () => {
  historyResult = {
    versions: [
      {
        ...sampleVersion,
        status: 'DRAFT',
        publishedBy: null,
        publishedAt: null,
      },
    ],
    total: 1,
  };

  const response = await get('/api/platform/pricing-versions', 'platformAdmin');
  const payload = await response.json();
  assert.equal(payload.versions[0].status, 'DRAFT');
  assert.equal(payload.versions[0].publishedBy, null);
  assert.equal(payload.versions[0].publishedAt, null);
});

test('history response exposes only administration fields and sanitized creator metadata', async () => {
  const rowWithSensitiveFields = Object.assign({}, sampleVersion, {
    email: 'private@example.test',
    phone: '+10000000000',
    passwordHash: 'secret-hash',
    authToken: 'secret-token',
  });
  historyResult = { versions: [rowWithSensitiveFields], total: 1 };

  const response = await get('/api/platform/pricing-versions', 'platformAdmin');
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload.versions[0]).sort(), [
    'createdAt',
    'createdBy',
    'effectiveFrom',
    'offer',
    'publishedAt',
    'publishedBy',
    'status',
    'versionId',
  ]);
  assert.deepEqual(payload.versions[0].createdBy, defaultCreator);
  assert.deepEqual(payload.versions[0].publishedBy, publishedBy);
  assert.doesNotMatch(JSON.stringify(payload), /private@example\.test|secret-hash|secret-token/);
});

test('database query orders history deterministically and applies filters, limit, and offset', () => {
  const queries = buildPricingVersionHistoryQueries(
    { offer: 'LAUNCH', status: 'PUBLISHED', page: 3, pageSize: 8 },
    db
  );
  const versionsQuery = queries.versions.toSQL();
  const sql = versionsQuery.sql.toLowerCase();
  const orderBy = sql.slice(sql.indexOf('order by'));

  assert.ok(orderBy.indexOf('"effective_from" desc') < orderBy.indexOf('"created_at" desc'));
  assert.ok(orderBy.indexOf('"created_at" desc') < orderBy.indexOf('"version_id" asc'));
  assert.match(sql, /limit \$\d+ offset \$\d+/);
  assert.ok(versionsQuery.params.includes('LAUNCH'));
  assert.ok(versionsQuery.params.includes('PUBLISHED'));
  assert.deepEqual(queries.total.toSQL().params, ['LAUNCH', 'PUBLISHED']);
  assert.match(queries.total.toSQL().sql.toLowerCase(), /count\(\*\)/);

  const unfiltered = buildPricingVersionHistoryQueries({ page: 1, pageSize: 25 }, db);
  assert.doesNotMatch(unfiltered.versions.toSQL().sql.toLowerCase(), /where/);
  assert.deepEqual(unfiltered.total.toSQL().params, []);
});

test('details query selects persisted configuration and admin metadata without writes', () => {
  const query = buildPricingVersionDetailsQuery('retired-v1', db).toSQL();
  const sql = query.sql.toLowerCase();

  assert.match(sql, /^\s*select\b/);
  assert.ok(query.params.includes('retired-v1'));
  for (const column of [
    'first_property_monthly_paise',
    'additional_property_monthly_paise',
    'per_bed_monthly_paise',
    'minimum_monthly_paise',
    'annual_discount_basis_points',
    'trial_duration_days',
    'price_lock_months',
    'whatsapp_utility_per_message_paise',
    'whatsapp_marketing_per_message_paise',
    'email_free_per_bed_per_month',
    'in_app_per_message_paise',
    'revision',
    'created_by_user_id',
    'published_by_user_id',
  ]) {
    assert.ok(sql.includes(column), `query must select ${column}`);
  }
  assert.doesNotMatch(sql, /\b(insert|update|delete|truncate)\b/);
});
