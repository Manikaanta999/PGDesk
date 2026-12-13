import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { checkPlanBedLimit, checkPlanPropertyLimit } from '../lib/billing.ts';
import { isSubscriptionsEnabled, SUBSCRIPTIONS_ENABLED } from '../lib/entitlements.ts';
import type { SubscriptionSnapshot } from '../lib/subscriptionPolicy.ts';
import type { AuthRequest } from './auth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'subscription_test_unused';
process.env.SQL_USER = 'subscription_test_unused';
process.env.SQL_PASSWORD = 'subscription_test_unused';

const { createRequireActiveSubscription } = await import('./subscription.ts');

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid server address'));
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

test('SUBSCRIPTIONS_ENABLED remains false by default and runtime helper respects env flag', () => {
  assert.equal(SUBSCRIPTIONS_ENABLED, false);
  assert.equal(isSubscriptionsEnabled({} as NodeJS.ProcessEnv), false);
  assert.equal(isSubscriptionsEnabled({ SUBSCRIPTIONS_ENABLED: 'false' } as NodeJS.ProcessEnv), false);
  assert.equal(isSubscriptionsEnabled({ SUBSCRIPTIONS_ENABLED: 'true' } as NodeJS.ProcessEnv), true);
});

test('plan limit helpers enforce subscription status when enabled', () => {
  const suspended: SubscriptionSnapshot = {
    subscriptionStatus: 'SUSPENDED',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: false,
  };
  const expired: SubscriptionSnapshot = {
    subscriptionStatus: 'EXPIRED',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: false,
  };
  const active: SubscriptionSnapshot = {
    subscriptionStatus: 'ACTIVE',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: false,
  };

  assert.equal(
    checkPlanPropertyLimit({
      planTier: 'ENTERPRISE',
      currentProperties: 0,
      enforceSubscriptionLimits: false,
      subscription: suspended,
    }).allowed,
    true
  );

  const blockedProp = checkPlanPropertyLimit({
    planTier: 'ENTERPRISE',
    currentProperties: 0,
    enforceSubscriptionLimits: true,
    subscription: suspended,
  });
  assert.equal(blockedProp.allowed, false);
  assert.equal(blockedProp.subscriptionBlocked, true);
  assert.equal(blockedProp.subscriptionStatus, 'SUSPENDED');

  const blockedBed = checkPlanBedLimit({
    planTier: 'ENTERPRISE',
    currentBeds: 0,
    bedsToAdd: 2,
    enforceSubscriptionLimits: true,
    subscription: expired,
  });
  assert.equal(blockedBed.allowed, false);
  assert.equal(blockedBed.subscriptionBlocked, true);
  assert.equal(blockedBed.subscriptionStatus, 'EXPIRED');

  assert.equal(
    checkPlanBedLimit({
      planTier: 'ENTERPRISE',
      currentBeds: 10,
      bedsToAdd: 5,
      enforceSubscriptionLimits: true,
      subscription: active,
    }).allowed,
    true
  );
});

test('requireActiveSubscription allows all when disabled and enforces status when enabled', async () => {
  const now = new Date('2026-11-26T12:00:00.000Z');
  const orgs = new Map<number, SubscriptionSnapshot>([
    [1, { subscriptionStatus: 'ACTIVE', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: false }],
    [2, { subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: true }],
    [
      3,
      {
        subscriptionStatus: 'TRIALING',
        trialStartedAt: new Date('2026-11-01T00:00:00.000Z'),
        trialEndsAt: new Date('2026-12-01T00:00:00.000Z'),
        pilotEntitlement: false,
      },
    ],
    [
      4,
      {
        subscriptionStatus: 'PAST_DUE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
        graceEndsAt: new Date('2026-11-28T00:00:00.000Z'),
      },
    ],
    [
      5,
      {
        subscriptionStatus: 'PAST_DUE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
        graceEndsAt: new Date('2026-11-25T00:00:00.000Z'),
      },
    ],
    [6, { subscriptionStatus: 'SUSPENDED', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: false }],
    [7, { subscriptionStatus: 'EXPIRED', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: false }],
    [8, { subscriptionStatus: 'CANCELLED', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: false }],
  ]);

  let enabled = false;
  const app = express();
  app.use((req: AuthRequest, _res, next) => {
    const orgId = Number(req.headers['x-test-org'] || 1);
    const role = String(req.headers['x-test-role'] || 'OWNER') as 'OWNER' | 'MANAGER' | 'ADMIN';
    req.user = {
      id: 1,
      organizationId: orgId,
      name: 'Tester',
      email: 'tester@example.com',
      phone: null,
      role,
      assignedPropertyIds: [],
    };
    next();
  });

  const middleware = createRequireActiveSubscription({
    isEnabled: () => enabled,
    loadOrganization: async (orgId) => orgs.get(orgId) ?? null,
    now: () => now,
  });

  app.get('/api/protected', middleware, (_req, res) => res.json({ ok: true }));
  app.post('/api/protected', middleware, (_req, res) => res.json({ ok: true }));

  const { server, baseUrl } = await startServer(app);
  try {
    // Disabled -> suspended org mutation still succeeds
    const disabledPost = await fetch(`${baseUrl}/api/protected`, {
      method: 'POST',
      headers: { 'x-test-org': '6' },
    });
    assert.equal(disabledPost.status, 200);

    // Enable enforcement
    enabled = true;

    for (const allowedOrgId of ['1', '2', '3', '4']) {
      const res = await fetch(`${baseUrl}/api/protected`, {
        method: 'POST',
        headers: { 'x-test-org': allowedOrgId },
      });
      assert.equal(res.status, 200, `Expected org ${allowedOrgId} to be allowed`);
    }

    for (const [blockedOrgId, expectedStatus] of [
      ['5', 'PAST_DUE'],
      ['6', 'SUSPENDED'],
      ['7', 'EXPIRED'],
      ['8', 'CANCELLED'],
    ] as const) {
      const postRes = await fetch(`${baseUrl}/api/protected`, {
        method: 'POST',
        headers: { 'x-test-org': blockedOrgId },
      });
      assert.equal(postRes.status, 402);
      const body = (await postRes.json()) as { code: string; subscriptionStatus: string };
      assert.equal(body.code, 'SUBSCRIPTION_REQUIRED');
      assert.equal(body.subscriptionStatus, expectedStatus);

      // Safe GETs remain allowed
      const getRes = await fetch(`${baseUrl}/api/protected`, {
        method: 'GET',
        headers: { 'x-test-org': blockedOrgId },
      });
      assert.equal(getRes.status, 200);
    }

    // ADMIN exempt even when org is suspended
    const adminRes = await fetch(`${baseUrl}/api/protected`, {
      method: 'POST',
      headers: { 'x-test-org': '6', 'x-test-role': 'ADMIN' },
    });
    assert.equal(adminRes.status, 200);
  } finally {
    await closeServer(server);
  }
});
