import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import express from 'express';
import type { AuthRequest } from '../../middleware/auth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'campaign_recipients_test_unused';
process.env.SQL_USER = 'campaign_recipients_test_unused';
process.env.SQL_PASSWORD = 'campaign_recipients_test_unused';

const [{ createNotificationCampaignRouter }, { createAccountRouter }] = await Promise.all([
  import('./notificationCampaigns.ts'),
  import('./account.ts'),
]);

const pgDialect = new PgDialect();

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

test('GET /api/notification-campaigns/:id/recipients enforces OWNER role, org isolation, and returns delivery/skip/error without PII', async () => {
  let activeRole: 'OWNER' | 'MANAGER' | 'TENANT' = 'OWNER';
  let activeOrgId = 10;

  const campaigns = [
    {
      id: 50,
      organizationId: 10,
      channel: 'WHATSAPP',
      status: 'PARTIAL',
      recipientCount: 2,
      includedCount: 0,
      customerChargePaise: 36n,
      providerCostPaise: 24n,
      capturedChargePaise: 18n,
      releasedChargePaise: 18n,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-01T10:05:00Z'),
    },
    {
      id: 99,
      organizationId: 20, // different org
      channel: 'EMAIL',
      status: 'COMPLETED',
      recipientCount: 1,
      includedCount: 1,
      customerChargePaise: 0n,
      providerCostPaise: 0n,
      capturedChargePaise: 0n,
      releasedChargePaise: 0n,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-01T10:05:00Z'),
    },
  ];

  const joinedRecipients = [
    {
      id: 1,
      campaignId: 50,
      tenantId: 101,
      tenantName: 'Arjun Nair',
      invoiceId: 201,
      invoiceNumber: 'PGD/2026-27/0101',
      channel: 'WHATSAPP',
      fundingSource: 'OWNER',
      customerChargePaise: 18n,
      providerCostPaise: 12n,
      outboxId: 701,
      status: 'SENT',
      updatedAt: new Date('2026-12-01T10:02:00Z'),
      outboxStatus: 'DELIVERED',
      attemptCount: 1,
      deliveredAt: new Date('2026-12-01T10:03:00Z'),
      readAt: null,
      lastError: null,
      outboxUpdatedAt: new Date('2026-12-01T10:03:00Z'),
    },
    {
      id: 2,
      campaignId: 50,
      tenantId: 102,
      tenantName: 'Meera Iyer',
      invoiceId: 202,
      invoiceNumber: 'PGD/2026-27/0102',
      channel: 'WHATSAPP',
      fundingSource: 'OWNER',
      customerChargePaise: 18n,
      providerCostPaise: 12n,
      outboxId: 702,
      status: 'SKIPPED',
      updatedAt: new Date('2026-12-01T10:02:00Z'),
      outboxStatus: 'SKIPPED',
      attemptCount: 1,
      deliveredAt: null,
      readAt: null,
      lastError: 'WhatsApp consent opted out before dispatch.',
      outboxUpdatedAt: new Date('2026-12-01T10:02:30Z'),
    },
  ];

  const fakeDb = {
    select() {
      return {
        from(table: unknown) {
          let compiledWhere: { sql: string; params: unknown[] } | null = null;
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            innerJoin() {
              return chain;
            },
            leftJoin() {
              return chain;
            },
            where(cond?: unknown) {
              if (cond) {
                compiledWhere = pgDialect.sqlToQuery(cond as never);
              }
              return chain;
            },
            orderBy() {
              return chain;
            },
            limit() {
              return chain;
            },
            then(resolve: (rows: unknown[]) => void) {
              if (tableName === 'notification_campaigns') {
                const targetId = Number(compiledWhere?.params[0] ?? 0);
                const targetOrg = Number(compiledWhere?.params[1] ?? 0);
                resolve(campaigns.filter((c) => c.id === targetId && c.organizationId === targetOrg));
                return;
              }
              if (tableName === 'notification_campaign_recipients') {
                const targetCampaignId = Number(compiledWhere?.params[0] ?? 0);
                resolve(joinedRecipients.filter((r) => r.campaignId === targetCampaignId));
                return;
              }
              resolve([]);
            },
          };
          return chain;
        },
      };
    },
  };

  const router = createNotificationCampaignRouter({
    database: fakeDb as never,
    authenticate: (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 1,
        organizationId: activeOrgId,
        name: 'User',
        email: 'user@example.com',
        phone: '9876543210',
        role: activeRole,
        assignedPropertyIds: [1],
      };
      next();
    },
  });

  const app = express();
  app.use('/api/notification-campaigns', router);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. OWNER in org 10 reads campaign 50 recipients cleanly
    const okRes = await fetch(`${baseUrl}/api/notification-campaigns/50/recipients`);
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      campaign: { id: number; status: string };
      recipients: Array<Record<string, unknown>>;
    };
    assert.equal(okBody.campaign.id, 50);
    assert.equal(okBody.recipients.length, 2);
    assert.equal(okBody.recipients[0]?.deliveryStatus, 'DELIVERED');
    assert.equal(okBody.recipients[0]?.skipReason, null);
    assert.equal(okBody.recipients[1]?.deliveryStatus, 'SKIPPED');
    assert.equal(okBody.recipients[1]?.skipReason, 'WhatsApp consent opted out before dispatch.');
    assert.equal(okBody.recipients[1]?.lastError, 'WhatsApp consent opted out before dispatch.');
    assert.equal('email' in okBody.recipients[0]!, false);
    assert.equal('phone' in okBody.recipients[0]!, false);

    // 2. Cross-org isolation -> 404
    const otherOrgRes = await fetch(`${baseUrl}/api/notification-campaigns/99/recipients`);
    assert.equal(otherOrgRes.status, 404);

    // 3. Invalid ID -> 400
    const badIdRes = await fetch(`${baseUrl}/api/notification-campaigns/abc/recipients`);
    assert.equal(badIdRes.status, 400);

    // 4. MANAGER & TENANT rejected -> 403
    activeRole = 'MANAGER';
    const mgrRes = await fetch(`${baseUrl}/api/notification-campaigns/50/recipients`);
    assert.equal(mgrRes.status, 403);

    activeRole = 'TENANT';
    const tenantRes = await fetch(`${baseUrl}/api/notification-campaigns/50/recipients`);
    assert.equal(tenantRes.status, 403);
  } finally {
    await closeServer(server);
  }
});

test('GET /api/account/notification-commerce enriches usage with outboxStatus/lastError and returns recentDeliveries', async () => {
  let activeRole: 'OWNER' | 'MANAGER' = 'OWNER';

  const fakeDb = {
    select() {
      return {
        from(table: unknown) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            innerJoin() {
              return chain;
            },
            leftJoin() {
              return chain;
            },
            where() {
              return chain;
            },
            orderBy() {
              return chain;
            },
            limit() {
              return chain;
            },
            then(resolve: (rows: unknown[]) => void) {
              if (tableName === 'owner_wallets') {
                resolve([
                  {
                    id: 1,
                    balancePaise: 50000n,
                    reservedBalancePaise: 18n,
                    lowBalanceThresholdPaise: 10000n,
                    status: 'ACTIVE',
                    currency: 'INR',
                  },
                ]);
                return;
              }
              if (tableName === 'notification_usage_ledger') {
                resolve([
                  {
                    id: 10,
                    outboxId: 703,
                    channel: 'WHATSAPP',
                    provider: 'META_WHATSAPP',
                    messageCategory: 'RENT_REMINDER',
                    fundingSource: 'OWNER',
                    providerCostPaise: 12n,
                    customerChargePaise: 18n,
                    deliveryState: 'FAILED',
                    billingStatus: 'RELEASED',
                    retryCount: 2,
                    pricingRuleId: 5,
                    recordedAt: new Date('2026-12-01T11:00:00Z'),
                    outboxStatus: 'FAILED',
                    lastError: 'Meta reported delivery failure.',
                  },
                ]);
                return;
              }
              if (tableName === 'wallet_transactions') {
                resolve([]);
                return;
              }
              if (tableName === 'notification_outbox') {
                resolve([
                  {
                    id: 704,
                    channel: 'EMAIL',
                    notificationType: 'RENT_REMINDER',
                    status: 'SKIPPED',
                    attemptCount: 1,
                    tenantId: 105,
                    tenantName: 'Karthik Rao',
                    invoiceId: 205,
                    invoiceNumber: 'PGD/2026-27/0105',
                    deliveredAt: null,
                    readAt: null,
                    lastError: 'Recipient email consent disabled.',
                    createdAt: new Date('2026-12-01T11:10:00Z'),
                    updatedAt: new Date('2026-12-01T11:10:05Z'),
                  },
                ]);
                return;
              }
              resolve([]);
            },
          };
          return chain;
        },
      };
    },
  };

  const router = createAccountRouter({
    database: fakeDb as never,
    authMiddleware: (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 1,
        organizationId: 10,
        name: 'Owner',
        email: 'owner@example.com',
        phone: '9876543210',
        role: activeRole,
        assignedPropertyIds: [],
      };
      next();
    },
  });

  const app = express();
  app.use('/api/account', router);

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/account/notification-commerce`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      wallet: { availableBalancePaise: string };
      usage: Array<{ outboxStatus: string | null; lastError: string | null }>;
      recentDeliveries: Array<{ id: number; status: string; skipReason: string | null; lastError: string | null; tenantName: string | null }>;
    };
    assert.equal(body.wallet.availableBalancePaise, '49982');
    assert.equal(body.usage[0]?.outboxStatus, 'FAILED');
    assert.equal(body.usage[0]?.lastError, 'Meta reported delivery failure.');
    assert.equal(body.recentDeliveries.length, 1);
    assert.equal(body.recentDeliveries[0]?.status, 'SKIPPED');
    assert.equal(body.recentDeliveries[0]?.skipReason, 'Recipient email consent disabled.');
    assert.equal(body.recentDeliveries[0]?.tenantName, 'Karthik Rao');

    activeRole = 'MANAGER';
    const mgrRes = await fetch(`${baseUrl}/api/account/notification-commerce`);
    assert.equal(mgrRes.status, 403);
  } finally {
    await closeServer(server);
  }
});
