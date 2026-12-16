import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import express, { Router } from 'express';
import type { Server } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'platform_directory_http_test_unused';
process.env.SQL_USER = 'platform_directory_http_test_unused';
process.env.SQL_PASSWORD = 'platform_directory_http_test_unused';

const [{ createRequirePlatformAdmin }, { PLATFORM_ORG_SLUG }, { createOrganizationDirectoryHandler }, { createOrganizationDetailsHandler }] = await Promise.all([
  import('../../middleware/auth.ts'), import('../../lib/platformAuth.ts'), import('./platformOrganizationDirectory.ts'), import('./platformOrganizationDetails.ts'),
]);
type AuthRequest = import('../../middleware/auth.ts').AuthRequest;
type AuthUser = import('../../middleware/auth.ts').AuthUser;
type OrganizationDirectoryResult = import('./platformOrganizationDirectory.ts').OrganizationDirectoryResult;

const users: Record<string, AuthUser> = {
  platformAdmin: { id: 1, organizationId: 10, name: 'Platform admin', email: 'admin@example.test', phone: null, role: 'ADMIN', assignedPropertyIds: [] },
  owner: { id: 2, organizationId: 20, name: 'Owner', email: 'owner@example.test', phone: null, role: 'OWNER', assignedPropertyIds: [] },
  manager: { id: 3, organizationId: 20, name: 'Manager', email: 'manager@example.test', phone: null, role: 'MANAGER', assignedPropertyIds: [] },
  tenant: { id: 4, organizationId: 20, name: 'Tenant', email: 'tenant@example.test', phone: null, role: 'TENANT', assignedPropertyIds: [] },
};
const sample: OrganizationDirectoryResult = {
  organizations: [{ id: 31, name: 'Demo PG', slug: 'demo-pg', email: 'contact@example.test', phone: '0000000000',
    planTier: 'STARTER', subscriptionStatus: 'TRIALING', commercialClassification: 'CUSTOMER', pilotEntitlement: false,
    trialStartedAt: new Date('2026-12-01T00:00:00Z'),
    trialEndsAt: new Date('2026-12-15T00:00:00Z'), renewalAt: null, createdAt: new Date('2026-12-01T00:00:00Z'),
    ownerNames: ['Demo Owner'], ownerEmails: ['demo.owner@example.test'], propertyCount: 1, bedCount: 8,
    occupiedBedCount: 5, activeTenantCount: 5 }], page: 1, limit: 25, total: 1,
};
let current = sample;
let calls: Array<{ search: string; status?: string; plan?: string; page: number; limit: number }> = [];
let fail = false;
let server: Server;
let baseUrl = '';

const router = Router();
router.use((req: AuthRequest, res: Response, next: NextFunction) => {
  const key = req.header('x-test-user') ?? '';
  const user = users[key];
  if (!user) return res.status(401).json({ error: 'Authentication required' });
  req.user = user;
  next();
}, createRequirePlatformAdmin(async id => id === 10 ? PLATFORM_ORG_SLUG : 'customer-org'));
router.get('/organizations', createOrganizationDirectoryHandler(async query => {
  calls.push(query);
  if (fail) throw new Error('private SQL stack secret');
  return current;
}));
router.get('/organizations/:organizationId', createOrganizationDetailsHandler());

before(async () => {
  const app = express(); app.use('/api/platform', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
after(async () => { if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())); });

async function get(query = '', user?: string) {
  return fetch(`${baseUrl}/api/platform/organizations${query}`, { headers: user ? { 'x-test-user': user } : {} });
}

test('organization directory rejects unauthenticated and non-platform roles before loading', async () => {
  calls = [];
  assert.equal((await get()).status, 401);
  for (const user of ['owner', 'manager', 'tenant']) assert.equal((await get('', user)).status, 403);
  assert.equal(calls.length, 0);
});

test('platform admin receives organization fields and operational aggregates with pagination', async () => {
  current = sample; calls = [];
  const response = await get('?page=1&limit=25', 'platformAdmin');
  assert.equal(response.status, 200);
  const body = await response.json() as OrganizationDirectoryResult;
  assert.deepEqual(body, JSON.parse(JSON.stringify(sample)));
  assert.equal(body.organizations[0]?.ownerEmails[0], 'demo.owner@example.test');
  assert.equal(body.organizations[0]?.occupiedBedCount, 5);
  assert.equal(body.organizations[0]?.activeTenantCount, 5);
  assert.equal('tenantDocuments' in (body.organizations[0] ?? {}), false);
  assert.equal('paymentEvidence' in (body.organizations[0] ?? {}), false);
  assert.deepEqual(calls[0], { search: '', page: 1, limit: 25, status: undefined, plan: undefined });
});

test('directory validates pagination, filters, and search type before query', async () => {
  calls = [];
  for (const query of ['?page=0', '?limit=101', '?page=1.2', '?status=BOGUS', '?plan=UNKNOWN', '?search=a&search=b']) {
    assert.equal((await get(query, 'platformAdmin')).status, 400, query);
  }
  assert.equal(calls.length, 0);
});

test('combined filters and bounded search are forwarded to the directory loader', async () => {
  calls = [];
  const response = await get('?search=%25_%5C&status=trialing&plan=starter&page=2&limit=10', 'platformAdmin');
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], { search: '%_\\', status: 'TRIALING', plan: 'STARTER', page: 2, limit: 10 });
});

test('directory loader failures are sanitized', async () => {
  fail = true;
  try {
    const response = await get('', 'platformAdmin');
    assert.equal(response.status, 500);
    const body = await response.json() as Record<string, string>;
    assert.deepEqual(body, { error: 'Organization directory is unavailable.' });
    assert.doesNotMatch(JSON.stringify(body), /private SQL|stack secret/);
  } finally { fail = false; }
});

test('organization detail endpoint validates IDs and applies platform authorization', async () => {
  assert.equal((await get('/31', 'owner')).status, 403);
  assert.equal((await get('/31', 'manager')).status, 403);
  assert.equal((await get('/31', 'tenant')).status, 403);
  assert.equal((await get('/999x', 'platformAdmin')).status, 400);
});

test('organization directory SQL qualifies organizations.id inside every correlated subquery', async () => {
  const { buildOrganizationDirectoryQueries } = await import('./platformOrganizationDirectory.ts');
  const { countQuery, listQuery } = buildOrganizationDirectoryQueries({
    search: 'hostel',
    status: 'PILOT',
    plan: 'STARTER',
    page: 1,
    limit: 25,
  });
  const countSql = countQuery.toSQL().sql;
  const listSql = listQuery.toSQL().sql;
  assert.equal(countSql.includes('= "id"'), false, 'count SQL must not contain unqualified = "id"');
  assert.equal(listSql.includes('= "id"'), false, 'list SQL must not contain unqualified = "id"');
  assert.ok(countSql.includes('"organizations"."id"'));
  assert.equal((listSql.match(/"organizations"\."id"/g) ?? []).length >= 7, true);
});
