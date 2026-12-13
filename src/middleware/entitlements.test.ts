import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import {
  checkPlanBedLimit,
  checkPlanFeatureAccess,
  checkPlanManagerLimit,
  checkPlanPropertyLimit,
  checkPlanRoomLimit,
  checkPlanStorageLimit,
  checkPlanTenantLimit,
} from '../lib/billing.ts';
import {
  FUTURE_PLAN_ENTITLEMENTS,
  getActiveEntitlement,
  isFeatureAvailable,
  SUBSCRIPTIONS_ENABLED,
} from '../lib/entitlements.ts';
import type { AuthRequest } from './auth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'm2_entitlements_test_unused';
process.env.SQL_USER = 'm2_entitlements_test_unused';
process.env.SQL_PASSWORD = 'm2_entitlements_test_unused';

import type { OrganizationSubscriptionSnapshot } from './subscription.ts';

const [
  { createRequirePlanFeature },
  { createFilesRouter },
  { storageService },
] = await Promise.all([
  import('./subscription.ts'),
  import('../server/routes/files.ts'),
  import('../lib/storage.ts'),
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

test('extended PlanEntitlement covers properties, rooms, beds, managers, tenants, storage, email allowance, and feature flags', () => {
  assert.equal(SUBSCRIPTIONS_ENABLED, false);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.maxProperties, null);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.maxRooms, null);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.maxManagers, null);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.maxTenants, null);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.maxStorageBytes, null);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.monthlyFreeEmailsPerBed, 10);
  assert.equal(FUTURE_PLAN_ENTITLEMENTS.FREE.features.notifications_whatsapp, true);

  const starter = getActiveEntitlement('STARTER', true);
  assert.equal(starter.maxProperties, 1);
  assert.equal(starter.maxRooms, 15);
  assert.equal(starter.maxBeds, 35);
  assert.equal(starter.maxManagers, 1);
  assert.equal(starter.maxTenants, 35);
  assert.equal(starter.maxStorageBytes, 50 * 1024 * 1024);
  assert.equal(starter.features.logbook, true);
  assert.equal(starter.features.reports, true);
  assert.equal(starter.features.file_uploads, true);
  assert.equal(starter.features.notifications_whatsapp, false);

  assert.equal(isFeatureAvailable('notifications_whatsapp', 'STARTER', true), false);
  assert.equal(isFeatureAvailable('notifications_whatsapp', 'GROWTH', true), true);
  assert.equal(isFeatureAvailable('notifications_whatsapp', 'STARTER', false), true);

  // Admin-configured entitlement override support
  const overridden = getActiveEntitlement('STARTER', true, {
    STARTER: { maxRooms: 25, features: { notifications_whatsapp: true } },
  });
  assert.equal(overridden.maxRooms, 25);
  assert.equal(overridden.features.notifications_whatsapp, true);
});

test('room, manager, tenant, storage, and feature helpers enforce limits when enabled and allow all when disabled', () => {
  const activeSub = {
    subscriptionStatus: 'ACTIVE',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: false,
  };
  const expiredSub = {
    subscriptionStatus: 'EXPIRED',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: false,
  };

  // Disabled -> allows everything regardless of counts or expired subscription
  assert.equal(
    checkPlanRoomLimit({
      planTier: 'STARTER',
      currentRooms: 999,
      enforceSubscriptionLimits: false,
      subscription: expiredSub,
    }).allowed,
    true
  );
  assert.equal(
    checkPlanManagerLimit({
      planTier: 'STARTER',
      currentManagers: 99,
      enforceSubscriptionLimits: false,
      subscription: expiredSub,
    }).allowed,
    true
  );
  assert.equal(
    checkPlanTenantLimit({
      planTier: 'STARTER',
      currentTenants: 999,
      enforceSubscriptionLimits: false,
      subscription: expiredSub,
    }).allowed,
    true
  );
  assert.equal(
    checkPlanStorageLimit({
      planTier: 'STARTER',
      currentStorageBytes: 999_999_999,
      bytesToAdd: 1024,
      enforceSubscriptionLimits: false,
      subscription: expiredSub,
    }).allowed,
    true
  );

  // Enabled -> enforces STARTER limits
  assert.equal(
    checkPlanRoomLimit({
      planTier: 'STARTER',
      currentRooms: 14,
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    true
  );
  assert.equal(
    checkPlanRoomLimit({
      planTier: 'STARTER',
      currentRooms: 15,
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    false
  );

  assert.equal(
    checkPlanManagerLimit({
      planTier: 'STARTER',
      currentManagers: 1,
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    false
  );
  assert.equal(
    checkPlanManagerLimit({
      planTier: 'GROWTH',
      currentManagers: 4,
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    true
  );

  assert.equal(
    checkPlanTenantLimit({
      planTier: 'STARTER',
      currentTenants: 35,
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    false
  );

  assert.equal(
    checkPlanStorageLimit({
      planTier: 'STARTER',
      currentStorageBytes: 50 * 1024 * 1024 - 100,
      bytesToAdd: 101,
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    false
  );

  assert.equal(
    checkPlanFeatureAccess({
      feature: 'notifications_whatsapp',
      planTier: 'STARTER',
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    false
  );
  assert.equal(
    checkPlanFeatureAccess({
      feature: 'notifications_whatsapp',
      planTier: 'GROWTH',
      enforceSubscriptionLimits: true,
      subscription: activeSub,
    }).allowed,
    true
  );

  // Expired subscription blocks even ENTERPRISE
  const blockedProp = checkPlanPropertyLimit({
    planTier: 'ENTERPRISE',
    currentProperties: 0,
    enforceSubscriptionLimits: true,
    subscription: expiredSub,
  });
  assert.equal(blockedProp.allowed, false);
  assert.equal(blockedProp.subscriptionBlocked, true);

  const blockedBed = checkPlanBedLimit({
    planTier: 'ENTERPRISE',
    currentBeds: 0,
    bedsToAdd: 1,
    enforceSubscriptionLimits: true,
    subscription: expiredSub,
  });
  assert.equal(blockedBed.allowed, false);
  assert.equal(blockedBed.subscriptionBlocked, true);
});

test('createRequirePlanFeature enforces subscription access (402) and feature entitlement (403) while exempting ADMIN', async () => {
  let enabled = true;
  const orgs = new Map<number, OrganizationSubscriptionSnapshot>([
    [
      1,
      {
        planTier: 'STARTER',
        subscriptionStatus: 'ACTIVE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
      },
    ],
    [
      2,
      {
        planTier: 'GROWTH',
        subscriptionStatus: 'ACTIVE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
      },
    ],
    [
      3,
      {
        planTier: 'GROWTH',
        subscriptionStatus: 'EXPIRED',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
      },
    ],
  ]);

  const app = express();
  app.use((req: AuthRequest, _res, next) => {
    const orgId = Number(req.headers['x-test-org'] || 1);
    const role = String(req.headers['x-test-role'] || 'OWNER') as 'OWNER' | 'ADMIN';
    req.user = {
      id: 1,
      organizationId: orgId,
      name: 'User',
      email: 'user@example.test',
      phone: null,
      role,
      assignedPropertyIds: [],
    };
    next();
  });
  app.post(
    '/api/whatsapp/broadcast',
    createRequirePlanFeature('notifications_whatsapp', {
      isEnabled: () => enabled,
      loadOrganization: async (id) => orgs.get(id) ?? null,
    }),
    (_req, res) => res.json({ ok: true })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // STARTER lacks notifications_whatsapp -> 403 FEATURE_NOT_ENTITLED
    const starterRes = await fetch(`${baseUrl}/api/whatsapp/broadcast`, {
      method: 'POST',
      headers: { 'x-test-org': '1' },
    });
    assert.equal(starterRes.status, 403);
    assert.equal((await starterRes.json()).code, 'FEATURE_NOT_ENTITLED');

    // GROWTH active -> 200
    const growthRes = await fetch(`${baseUrl}/api/whatsapp/broadcast`, {
      method: 'POST',
      headers: { 'x-test-org': '2' },
    });
    assert.equal(growthRes.status, 200);

    // EXPIRED org -> 402 SUBSCRIPTION_REQUIRED
    const expiredRes = await fetch(`${baseUrl}/api/whatsapp/broadcast`, {
      method: 'POST',
      headers: { 'x-test-org': '3' },
    });
    assert.equal(expiredRes.status, 402);
    assert.equal((await expiredRes.json()).code, 'SUBSCRIPTION_REQUIRED');

    // ADMIN -> 200 even on expired org
    const adminRes = await fetch(`${baseUrl}/api/whatsapp/broadcast`, {
      method: 'POST',
      headers: { 'x-test-org': '3', 'x-test-role': 'ADMIN' },
    });
    assert.equal(adminRes.status, 200);

    // Disabled -> 200
    enabled = false;
    const disabledRes = await fetch(`${baseUrl}/api/whatsapp/broadcast`, {
      method: 'POST',
      headers: { 'x-test-org': '1' },
    });
    assert.equal(disabledRes.status, 200);
  } finally {
    await closeServer(server);
  }
});

test('filesRouter enforces storage quota and subscription status when checkStorageQuota denies', async () => {
  const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
  const app = express();
  app.use(express.json());
  app.use(
    '/api/files',
    createFilesRouter({
      authMiddleware: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 5,
          organizationId: 1,
          name: 'Owner',
          email: 'owner@example.test',
          phone: null,
          role: 'OWNER',
          assignedPropertyIds: [],
        };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
      storage: () => storageService,
      checkUploadRateLimit: () => true,
      checkStorageQuota: async ({ bytesToAdd }) =>
        bytesToAdd > 5
          ? {
              allowed: false,
              status: 403,
              code: 'PLAN_LIMIT_EXCEEDED',
              message: 'Starter PG plan storage quota exceeded.',
            }
          : { allowed: true },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'photo.png',
        mimeType: 'image/png',
        category: 'PROPERTY_IMAGE',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string; error: string };
    assert.equal(body.code, 'PLAN_LIMIT_EXCEEDED');
  } finally {
    await closeServer(server);
  }
});
