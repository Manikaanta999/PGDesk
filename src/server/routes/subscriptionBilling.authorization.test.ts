import assert from 'node:assert/strict';
import test from 'node:test';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'subscription_billing_authz_test_unused';
process.env.SQL_USER = 'subscription_billing_authz_test_unused';
process.env.SQL_PASSWORD = 'subscription_billing_authz_test_unused';

const [{ subscriptionBillingRouter }, { requireAuth }] = await Promise.all([
  import('./subscriptionBilling.ts'),
  import('../../middleware/auth.ts'),
]);

test('subscription billing routes require authentication and OWNER role before handlers', () => {
  const middlewareLayers = subscriptionBillingRouter.stack.filter((layer: { route?: unknown }) => !layer.route);
  assert.equal(middlewareLayers[0]?.handle, requireAuth);
  assert.equal(typeof middlewareLayers[1]?.handle, 'function');

  const roleGuard = middlewareLayers[1]!.handle as (req: unknown, res: unknown, next: () => void) => unknown;
  let statusCode: number | null = null;
  let responseBody: unknown;
  let nextCalled = false;
  const response = {
    status(code: number) { statusCode = code; return this; },
    json(body: unknown) { responseBody = body; return this; },
  };
  const tenantRequest = {
    user: { id: 9, organizationId: 4, name: 'Tenant', role: 'TENANT' },
  };
  roleGuard(tenantRequest, response, () => { nextCalled = true; });
  assert.equal(statusCode, 403);
  assert.deepEqual(responseBody, { error: 'Insufficient permissions for this action' });
  assert.equal(nextCalled, false);

  statusCode = null;
  const ownerRequest = {
    user: { id: 7, organizationId: 4, name: 'Owner', role: 'OWNER' },
  };
  roleGuard(ownerRequest, response, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
