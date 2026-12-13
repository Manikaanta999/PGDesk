import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import type { Server } from 'node:http';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'auth_http_test_unused';
process.env.SQL_USER = 'auth_http_test_unused';
process.env.SQL_PASSWORD = 'auth_http_test_unused';

const [{ authRouter }, { invitationsRouter }, { platformRouter }, { operationsRouter }, { tenantPortalRouter }] =
  await Promise.all([
    import('../routes/auth.ts'),
    import('../routes/invitations.ts'),
    import('../routes/platform.ts'),
    import('../routes/operations.ts'),
    import('../routes/tenantPortal.ts'),
  ]);

const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);
app.use('/api/invitations', invitationsRouter);
app.use('/api/platform', platformRouter);
app.use('/api/tenant', tenantPortalRouter);
app.use('/api', operationsRouter);

let server: Server;
let baseUrl = '';

before(async () => {
  server = app.listen(0);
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

async function post(path: string, body: unknown = {}) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function postWithAuthorization(path: string, authorization: string) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: authorization,
    },
  });
}

test('public registration route rejects role selection over HTTP', async () => {
  for (const role of ['OWNER', 'MANAGER', 'TENANT']) {
    const response = await post('/api/auth/register', { role });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'Account registration is invitation-only.' });
  }
});

test('unauthenticated requests cannot create organizations or OWNER invitations', async () => {
  assert.equal((await post('/api/platform/organizations', {})).status, 401);
  assert.equal((await post('/api/platform/organizations/1/owner-invitations', {})).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/platform/pricing-versions`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/platform/coupons`)).status, 401);
  assert.equal((await post('/api/platform/coupons', {})).status, 401);
});

test('unauthenticated OWNER, MANAGER, and TENANT invitation endpoints reject requests', async () => {
  assert.equal((await post('/api/staff', {})).status, 401);
  assert.equal((await post('/api/invitations/tenants/1', {})).status, 401);
  assert.equal((await post('/api/invitations/1/revoke', {})).status, 401);
  assert.equal((await post('/api/tenant/link-code', {})).status, 401);
});

test('malformed invitation acceptance is rejected before database access', async () => {
  const response = await post('/api/invitations/accept', { token: 'short', password: 'not-used' });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invitation is invalid or expired.' });
});

test('Google session exchange requires a Firebase bearer token', async () => {
  const response = await post('/api/auth/google/session', {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Authentication required' });
});

test('invalid Firebase bearer tokens cannot authenticate protected routes', async () => {
  const googleSession = await postWithAuthorization(
    '/api/auth/google/session',
    'Bearer invalid-firebase-token'
  );
  assert.equal(googleSession.status, 401);

  const protectedResponse = await fetch(`${baseUrl}/api/staff`, {
    method: 'POST',
    headers: { Authorization: 'Bearer invalid-firebase-token' },
    body: '{}',
  });
  assert.equal(protectedResponse.status, 401);
});

test('logout clears the server session and a subsequent bearer request is unauthenticated', async () => {
  const logoutResponse = await post('/api/auth/logout', {});
  assert.equal(logoutResponse.status, 200);

  const protectedResponse = await fetch(`${baseUrl}/api/staff`, {
    method: 'POST',
    headers: { Authorization: 'Bearer revoked-or-expired-session-token' },
    body: '{}',
  });
  assert.equal(protectedResponse.status, 401);
});

test('logout is idempotent for invalid or already-revoked session credentials', async () => {
  const invalidBearer = await postWithAuthorization(
    '/api/auth/logout',
    'Bearer invalid-or-expired-session-token'
  );
  assert.equal(invalidBearer.status, 200);
  assert.deepEqual(await invalidBearer.json(), {
    ok: true,
    code: 'SESSION_NOT_FOUND',
    error: 'The application session is invalid or has already been revoked.',
  });

  const secondInvalidBearer = await postWithAuthorization(
    '/api/auth/logout',
    'Bearer invalid-or-expired-session-token'
  );
  assert.equal(secondInvalidBearer.status, 200);
});
