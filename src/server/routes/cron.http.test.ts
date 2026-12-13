import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { afterEach } from 'node:test';
import express from 'express';
import type { CronRouterDeps } from './cron.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'cron_http_test_unused';
process.env.SQL_USER = 'cron_http_test_unused';
process.env.SQL_PASSWORD = 'cron_http_test_unused';

const { createCronRouter } = await import('./cron.ts');

let activeServer: Server | null = null;

afterEach(async () => {
  if (activeServer) {
    const server = activeServer;
    activeServer = null;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

async function startCronApp(deps: CronRouterDeps): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/api/cron', createCronRouter(deps));
  const server = app.listen(0, '127.0.0.1');
  activeServer = server;
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Unexpected test server address.');
  }
  return `http://127.0.0.1:${address.port}`;
}

test('cron endpoints reject unauthorized requests with 401 and execute /process-outbox and /reconcile-subscriptions when authorized', async () => {
  let outboxCalls = 0;
  let reconcileCalls = 0;

  const baseUrl = await startCronApp({
    verifySecret: (auth) => auth === 'Bearer test-cron-secret',
    processOutbox: async () => {
      outboxCalls += 1;
      return {
        processedCount: 2,
        sentCount: 2,
        retryScheduledCount: 0,
        failedCount: 0,
        skippedCount: 0,
        unknownCount: 0,
      };
    },
    expireTrials: async () => 1,
    reconcileGraceExpiry: async () => {
      reconcileCalls += 1;
      return 3;
    },
  });

  const unauthOutbox = await fetch(`${baseUrl}/api/cron/process-outbox`, { method: 'POST' });
  assert.equal(unauthOutbox.status, 401);
  assert.equal(outboxCalls, 0);

  const authOutbox = await fetch(`${baseUrl}/api/cron/process-outbox`, {
    method: 'POST',
    headers: { Authorization: 'Bearer test-cron-secret' },
  });
  assert.equal(authOutbox.status, 200);
  const outboxJson = await authOutbox.json();
  assert.equal(outboxJson.ok, true);
  assert.equal(outboxJson.notificationDelivery.sentCount, 2);
  assert.equal(outboxCalls, 1);

  const unauthReconcile = await fetch(`${baseUrl}/api/cron/reconcile-subscriptions`, {
    method: 'POST',
  });
  assert.equal(unauthReconcile.status, 401);
  assert.equal(reconcileCalls, 0);

  const authReconcile = await fetch(`${baseUrl}/api/cron/reconcile-subscriptions`, {
    method: 'POST',
    headers: { Authorization: 'Bearer test-cron-secret' },
  });
  assert.equal(authReconcile.status, 200);
  const reconcileJson = await authReconcile.json();
  assert.equal(reconcileJson.ok, true);
  assert.equal(reconcileJson.trialsExpired, 1);
  assert.equal(reconcileJson.gracePeriodsReconciled, 3);
  assert.equal(reconcileCalls, 1);
});
