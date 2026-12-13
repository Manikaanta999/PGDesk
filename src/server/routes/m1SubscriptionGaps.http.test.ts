import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { updateSettingsSchema } from '../../lib/validation.ts';
import type { AuthRequest } from '../../middleware/auth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'm1_gaps_http_test_unused';
process.env.SQL_USER = 'm1_gaps_http_test_unused';
process.env.SQL_PASSWORD = 'm1_gaps_http_test_unused';

const [
  { requireActiveSubscription },
  { createAdminAuthRouter, adminAuthRouter },
  { createPatchSettingsHandler, operationsRouter },
  { billingRouter },
  { propertiesRouter },
  { tenantsRouter },
  { invitationsRouter },
] = await Promise.all([
  import('../../middleware/subscription.ts'),
  import('./adminAuth.ts'),
  import('./operations.ts'),
  import('./billing.ts'),
  import('./properties.ts'),
  import('./tenants.ts'),
  import('./invitations.ts'),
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

const VALID_SETTINGS_PAYLOAD = {
  name: 'Sunrise Residency',
  brandColor: '#0F766E',
  upiId: 'sunrise@okaxis',
  upiPayeeName: 'Sunrise Residency',
  gstin: '',
  gstRatePct: 0,
  billingDayDefault: 1,
  dueDaysAfterInvoice: 5,
  lateFeePerDay: 100,
  graceDays: 3,
  noticePeriodDays: 30,
  phone: '9876543210',
  email: 'owner@sunrise.test',
  address: '12 MG Road, Hyderabad',
  bankDetails: '',
  paymentInstructions: '',
};

test('updateSettingsSchema omits planTier so owners cannot mutate subscription tier via schema parsing', () => {
  const parsed = updateSettingsSchema.parse({
    ...VALID_SETTINGS_PAYLOAD,
    planTier: 'ENTERPRISE',
  });
  assert.equal('planTier' in parsed, false);
});

test('settings and account recovery routes remain available when subscription access expires', () => {
  const settingsLayer = operationsRouter.stack.find(
    (layer: { route?: { path?: string; methods?: Record<string, boolean>; stack?: Array<{ handle: unknown }> } }) =>
      layer.route?.path === '/settings' && Boolean(layer.route?.methods?.patch)
  );
  assert.ok(settingsLayer, 'Expected PATCH /settings route on operationsRouter');
  assert.equal(settingsLayer.route!.stack!.some((s: { handle: unknown }) => s.handle === requireActiveSubscription), false);

  const resetLayer = adminAuthRouter.stack.find(
    (layer: { route?: { path?: string; methods?: Record<string, boolean>; stack?: Array<{ handle: unknown }> } }) =>
      layer.route?.path === '/users/:userId/reset-password' && Boolean(layer.route?.methods?.post)
  );
  assert.ok(resetLayer, 'Expected POST /users/:userId/reset-password route on adminAuthRouter');
  assert.equal(resetLayer.route!.stack!.some((s: { handle: unknown }) => s.handle === requireActiveSubscription), false);
});

test('core rent and organization write routes stay available while paid logbook remains gated', () => {
  const coreRouters = [billingRouter, propertiesRouter, tenantsRouter, invitationsRouter, operationsRouter];
  const routePaths = new Set([
    '/generate', '/payments', '/payments/:id/review', '/payments/:id/reverse',
    '/', '/:id', '/:id/floors', '/:id/rooms', '/:id/transfer', '/:id/move-out',
    '/tenants/:tenantId', '/:invitationId/revoke', '/expenses', '/expenses/:id/adjustments', '/settings',
  ]);
  for (const router of coreRouters) {
    for (const layer of router.stack as Array<{ route?: { path?: string; stack?: Array<{ handle: unknown }> } }>) {
      if (!layer.route || !routePaths.has(String(layer.route.path))) continue;
      assert.equal(
        layer.route.stack?.some((handler) => handler.handle === requireActiveSubscription),
        false,
        `Core route ${String(layer.route.path)} must not require a paid subscription`
      );
    }
  }
  const logbookRoute = propertiesRouter.stack.find(
    (layer: { route?: { path?: string; stack?: Array<{ handle: unknown }> } }) =>
      layer.route?.path === '/:id/logbook/activate'
  );
  assert.ok(logbookRoute);
  assert.equal(logbookRoute.route!.stack!.some((handler) => handler.handle === requireActiveSubscription), true);
});

test('PATCH /api/settings remains available to expired organizations and rejects planTier self-upgrade', async () => {
  const updatedCalls: Array<{ organizationId: number; values: Record<string, unknown> }> = [];
  const auditActions: string[] = [];

  const app = express();
  app.use(express.json());
  app.patch(
    '/api/settings',
    (req: AuthRequest, _res, next) => {
      const orgId = Number(req.headers['x-test-org'] || 1);
      req.user = {
        id: 10,
        organizationId: orgId,
        name: 'Owner',
        email: 'owner@sunrise.test',
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [],
      };
      next();
    },
    createPatchSettingsHandler({
      updateOrganization: async (organizationId, values) => {
        updatedCalls.push({ organizationId, values });
        return {
          id: organizationId,
          planTier: 'STARTER',
          ...values,
        } as never;
      },
      recordAudit: async ({ action }) => {
        auditActions.push(action);
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Expired/suspended organizations can still manage core organization records.
    const suspendedRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '2' },
      body: JSON.stringify(VALID_SETTINGS_PAYLOAD),
    });
    assert.equal(suspendedRes.status, 200);
    assert.equal(updatedCalls.length, 1);

    // 2. Active org attempting to self-upgrade planTier is rejected with 403
    const planTierRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '1' },
      body: JSON.stringify({ ...VALID_SETTINGS_PAYLOAD, planTier: 'ENTERPRISE' }),
    });
    assert.equal(planTierRes.status, 403);
    assert.equal(updatedCalls.length, 1);

    // 3. Active org saving valid settings without planTier succeeds without mutating planTier
    const okRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '1' },
      body: JSON.stringify(VALID_SETTINGS_PAYLOAD),
    });
    assert.equal(okRes.status, 200);
    assert.equal(updatedCalls.length, 2);
    assert.equal('planTier' in updatedCalls[1].values, false);
    assert.deepEqual(auditActions, ['ORG_SETTINGS_UPDATED', 'ORG_SETTINGS_UPDATED']);

    // Suspended organization can still save core settings.
    const disabledRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '2' },
      body: JSON.stringify(VALID_SETTINGS_PAYLOAD),
    });
    assert.equal(disabledRes.status, 200);
    assert.equal(updatedCalls.length, 3);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/admin/users/:userId/reset-password remains available after subscription expiry', async () => {
  const resetCalls: Array<{ userId: number; organizationId: number; tokenVersion: number }> = [];
  const auditActions: string[] = [];

  const app = express();
  app.use(express.json());
  app.use(
    '/api/admin',
    createAdminAuthRouter({
      authMiddleware: (req: AuthRequest, _res, next) => {
        const orgId = Number(req.headers['x-test-org'] || 1);
        req.user = {
          id: 1,
          organizationId: orgId,
          name: 'Owner',
          email: 'owner@test.local',
          phone: null,
          role: 'OWNER',
          assignedPropertyIds: [],
        };
        next();
      },
      rateLimitCheck: async () => true,
      findTargetUser: async (userId, organizationId) => ({
        id: userId,
        uid: null,
        organizationId,
        name: 'Manager User',
        email: 'manager@test.local',
        phone: null,
        role: 'MANAGER',
        isActive: true,
        passwordHash: 'existing',
        tokenVersion: 2,
        lastLoginAt: null,
      }),
      applyPasswordReset: async ({ userId, organizationId, tokenVersion }) => {
        resetCalls.push({ userId, organizationId, tokenVersion });
      },
      recordAudit: async ({ action }) => {
        auditActions.push(action);
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const expiredRes = await fetch(`${baseUrl}/api/admin/users/22/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '2' },
      body: JSON.stringify({ newPassword: 'TempPassword123' }),
    });
    assert.equal(expiredRes.status, 200);
    assert.deepEqual(resetCalls, [{ userId: 22, organizationId: 2, tokenVersion: 3 }]);

    const activeRes = await fetch(`${baseUrl}/api/admin/users/22/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '1' },
      body: JSON.stringify({ newPassword: 'TempPassword123' }),
    });
    assert.equal(activeRes.status, 200);
    assert.deepEqual(resetCalls, [{ userId: 22, organizationId: 2, tokenVersion: 3 }, { userId: 22, organizationId: 1, tokenVersion: 3 }]);
    assert.deepEqual(auditActions, ['ADMIN_PASSWORD_RESET', 'ADMIN_PASSWORD_RESET']);

    const disabledRes = await fetch(`${baseUrl}/api/admin/users/22/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-org': '2' },
      body: JSON.stringify({ newPassword: 'TempPassword123' }),
    });
    assert.equal(disabledRes.status, 200);
  } finally {
    await closeServer(server);
  }
});
