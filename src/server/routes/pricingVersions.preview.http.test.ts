import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import express, { Router } from 'express';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import type { AuthUser } from '../../middleware/auth.ts';
import type { PricingVersionConfigurationRow } from '../pricing/persistedConfiguration.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'pricing_preview_http_test_unused';
process.env.SQL_USER = 'pricing_preview_http_test_unused';
process.env.SQL_PASSWORD = 'pricing_preview_http_test_unused';

const [
  { db },
  { buildPricingVersionDetailsQuery },
  { createRequestIdMiddleware },
  { createRequireAuth, createRequirePlatformAdmin },
  { platformRouter },
  { createPricingPreviewHandler, createPricingVersionDetailsHandler },
] = await Promise.all([
  import('../../db/index.ts'),
  import('../pricing/pricingVersionHistory.ts'),
  import('../../middleware/requestId.ts'),
  import('../../middleware/auth.ts'),
  import('./platform.ts'),
  import('./platformPricingVersions.ts'),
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

const savedVersions = new Map<string, PricingVersionConfigurationRow>([
  [
    'launch-draft-v1',
    {
      versionId: 'launch-draft-v1',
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
    },
  ],
  [
    'standard-published-v1',
    {
      versionId: 'standard-published-v1',
      offer: 'STANDARD',
      effectiveFrom: '2026-12-01',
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
      status: 'PUBLISHED',
    },
  ],
  [
    'launch-retired-v1',
    {
      versionId: 'launch-retired-v1',
      offer: 'LAUNCH',
      effectiveFrom: '2026-11-01',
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
      status: 'RETIRED',
    },
  ],
]);

let loaderCalls: string[] = [];
let detailCalls: string[] = [];
let server: Server;
let baseUrl = '';

async function postJson(path: string, body: unknown, user?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (user) headers['x-test-user'] = user;
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function validDraftBody(overrides: Record<string, unknown> = {}) {
  return {
    draft: {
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
    },
    propertyCount: 3,
    billableBedCount: 200,
    billingInterval: 'ANNUAL',
    tax: {
      enabled: true,
      rateBasisPoints: 1_800,
      description: 'GST 18%',
    },
    whatsappUsage: {
      utilityDeliveredMessages: 10,
      marketingDeliveredMessages: 2,
    },
    ...overrides,
  };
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
  // Mirror production mount order: static /preview before /:versionId
  testPlatformRouter.post(
    '/pricing-versions/preview',
    createPricingPreviewHandler(async (versionId) => {
      loaderCalls.push(versionId);
      if (versionId === 'database-error') {
        throw new Error('sensitive database error');
      }
      return savedVersions.get(versionId) ?? null;
    })
  );
  testPlatformRouter.get(
    '/pricing-versions/:versionId',
    createPricingVersionDetailsHandler(async (versionId) => {
      detailCalls.push(versionId);
      return null;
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
  loaderCalls = [];
  detailCalls = [];
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('production platform router enforces auth before preview route and mounts /preview before /:versionId', async () => {
  const prodUnauth = await postJson(
    '/actual/api/platform/pricing-versions/preview',
    validDraftBody()
  );
  assert.equal(prodUnauth.status, 401);
  assert.deepEqual(await prodUnauth.json(), { error: 'Authentication required' });

  const layerPaths = platformRouter.stack
    .filter((layer) => layer.route)
    .map((layer) => ({
      path: layer.route!.path,
      methods: Object.keys((layer.route as unknown as { methods: Record<string, boolean> }).methods),
    }));
  const previewIndex = layerPaths.findIndex(
    (entry) => entry.path === '/pricing-versions/preview' && entry.methods.includes('post')
  );
  const paramIndex = layerPaths.findIndex((entry) => entry.path === '/pricing-versions/:versionId');
  assert.ok(previewIndex >= 0, 'POST /pricing-versions/preview must be mounted on platformRouter');
  assert.ok(paramIndex > previewIndex, '/pricing-versions/preview must precede /:versionId');
});

test('enforces authentication and platform-admin authorization before running preview', async () => {
  for (const [user, expectedStatus] of [
    [undefined, 401],
    ['inactiveAdmin', 401],
    ['nonAdmin', 403],
    ['otherAdmin', 403],
  ] as const) {
    const res = await postJson(
      '/api/platform/pricing-versions/preview',
      {
        versionId: 'launch-draft-v1',
        propertyCount: 1,
        billableBedCount: 12,
        billingInterval: 'MONTHLY',
        tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
      },
      user
    );
    assert.equal(res.status, expectedStatus);
  }
  assert.equal(loaderCalls.length, 0);
  assert.equal(detailCalls.length, 0);
});

test('previews saved DRAFT, PUBLISHED, and RETIRED versions and returns 404 when versionId is missing', async () => {
  for (const [versionId, beds, expectedTotalPaise] of [
    ['launch-draft-v1', 12, 9_900],
    ['standard-published-v1', 30, 18_900],
    ['launch-retired-v1', 100, 15_000],
  ] as const) {
    const res = await postJson(
      '/api/platform/pricing-versions/preview',
      {
        versionId,
        propertyCount: 1,
        billableBedCount: beds,
        billingInterval: 'MONTHLY',
        tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
      },
      'platformAdmin'
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.versionId, versionId);
    assert.equal(body.isEstimate, true);
    assert.equal(body.currency, 'INR');
    assert.equal(body.totalPayablePaise, expectedTotalPaise);
  }

  const missing = await postJson(
    '/api/platform/pricing-versions/preview',
    {
      versionId: 'does-not-exist',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
    },
    'platformAdmin'
  );
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'PRICING_VERSION_NOT_FOUND');
  assert.equal(detailCalls.length, 0);
});

test('previews inline unsaved draft with annual discount, WhatsApp separation, tax, and INR formatting', async () => {
  const res = await postJson(
    '/api/platform/pricing-versions/preview',
    validDraftBody(),
    'platformAdmin'
  );
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.versionId, 'preview-draft');
  assert.equal(body.isEstimate, true);
  assert.equal(body.currency, 'INR');
  assert.match(body.disclaimer, /does not publish/i);
  assert.equal(body.subscription.monthlySubtotalPaise, 35_000);
  assert.equal(body.subscription.annualSubtotalPaise, 420_000);
  assert.equal(body.subscription.annualDiscountPaise, 42_000);
  assert.equal(body.subscription.discountedAnnualSubscriptionPaise, 378_000);
  assert.equal(body.subscription.subscriptionAfterDiscountPaise, 378_000);
  assert.equal(body.usage.whatsappUsagePaise, 450);
  assert.equal(body.usage.whatsappAnnualDiscountApplied, false);
  assert.equal(body.usage.emailOverageRatePaise, null);
  assert.equal(body.usage.emailOverageChargeable, false);
  assert.equal(body.usage.inAppPerMessagePaise, 0);
  assert.equal(body.usage.inAppNotificationCostPaise, 0);
  assert.equal(body.tax.taxableAmountPaise, 378_450);
  // 378,450 * 1800 / 10000 = 68,121
  assert.equal(body.tax.taxPaise, 68_121);
  assert.equal(body.totalPayablePaise, 446_571);
  assert.equal(body.formatted.totalPayable, '₹4,465.71');
  assert.equal(loaderCalls.length, 0);
});

test('rejects invalid payloads, client-supplied totals, date mismatches, and overflow with 400 (never 500)', async () => {
  const badPayloads = [
    validDraftBody({ versionId: 'launch-draft-v1' }), // both draft & versionId
    {
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
    }, // neither
    validDraftBody({ propertyCount: 0 }),
    validDraftBody({ billableBedCount: -1 }),
    validDraftBody({ billingInterval: 'WEEKLY' }),
    validDraftBody({ tax: { enabled: true, rateBasisPoints: 10_001, description: 'GST' } }),
    validDraftBody({ totalPayablePaise: 9_900 }),
    validDraftBody({ subscriptionAfterDiscountPaise: 9_900 }),
    validDraftBody({ effectiveDate: '2026-11-01' }), // < draft.effectiveFrom
    validDraftBody({
      tax: {
        enabled: true,
        rateBasisPoints: 1_800,
        description: 'GST',
        effectiveFrom: '2026-12-15',
      },
    }), // > effectiveDate (2026-12-01)
    validDraftBody({
      draft: {
        offer: 'STANDARD',
        effectiveFrom: '2026-12-01',
        firstPropertyMonthlyPaise: 9_900,
        additionalPropertyMonthlyPaise: 5_000,
        perBedMonthlyPaise: Number.MAX_SAFE_INTEGER,
        minimumMonthlyPaise: 14_900,
        annualDiscountBasisPoints: 1_500,
        trialDurationDays: 30,
        priceLockMonths: null,
        whatsappUtilityPerMessagePaise: 18,
        whatsappMarketingPerMessagePaise: 135,
        emailFreePerBedPerMonth: 10,
      },
      propertyCount: 1,
      billableBedCount: 2,
      billingInterval: 'MONTHLY',
    }), // safe-integer overflow -> 400
  ];

  for (const payload of badPayloads) {
    const res = await postJson(
      '/api/platform/pricing-versions/preview',
      payload,
      'platformAdmin'
    );
    assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(payload)}`);
    const body = await res.json();
    assert.equal(typeof body.code, 'string');
    assert.notEqual(body.code, 'INTERNAL_SERVER_ERROR');
  }
});

test('sanitizes unexpected loader errors as 500 without leaking internals', async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const res = await postJson(
      '/api/platform/pricing-versions/preview',
      {
        versionId: 'database-error',
        propertyCount: 1,
        billableBedCount: 12,
        billingInterval: 'MONTHLY',
        tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
      },
      'platformAdmin'
    );
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), {
      error: 'Pricing preview could not be calculated.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  } finally {
    console.error = originalConsoleError;
  }
});

test('performs zero database writes when previewing inline drafts or loading saved versions', async () => {
  const originalTransaction = db.transaction;
  const originalInsert = db.insert;
  const originalUpdate = db.update;
  const originalDelete = db.delete;
  let writeAttempted = false;

  (db as unknown as Record<string, unknown>).transaction = () => {
    writeAttempted = true;
    throw new Error('Preview must not open a write transaction');
  };
  (db as unknown as Record<string, unknown>).insert = () => {
    writeAttempted = true;
    throw new Error('Preview must not insert');
  };
  (db as unknown as Record<string, unknown>).update = () => {
    writeAttempted = true;
    throw new Error('Preview must not update');
  };
  (db as unknown as Record<string, unknown>).delete = () => {
    writeAttempted = true;
    throw new Error('Preview must not delete');
  };

  try {
    const res = await postJson(
      '/api/platform/pricing-versions/preview',
      validDraftBody(),
      'platformAdmin'
    );
    assert.equal(res.status, 200);
    assert.equal(writeAttempted, false);

    const sql = buildPricingVersionDetailsQuery('launch-draft-v1', db).toSQL().sql.toLowerCase();
    assert.match(sql, /^\s*select\b/);
    assert.doesNotMatch(sql, /\b(insert|update|delete|truncate|for\s+update)\b/);
  } finally {
    (db as unknown as Record<string, unknown>).transaction = originalTransaction;
    (db as unknown as Record<string, unknown>).insert = originalInsert;
    (db as unknown as Record<string, unknown>).update = originalUpdate;
    (db as unknown as Record<string, unknown>).delete = originalDelete;
  }
});
