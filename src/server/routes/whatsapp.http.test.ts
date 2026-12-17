import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { afterEach } from 'node:test';
import express, { type RequestHandler } from 'express';
import type { SendTemplateMessageParams } from '../whatsappCloudApi.ts';
import type { WhatsAppRouterDeps } from './whatsapp.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'whatsapp_http_test_unused';
process.env.SQL_USER = 'whatsapp_http_test_unused';
process.env.SQL_PASSWORD = 'whatsapp_http_test_unused';

const [{ createWhatsAppRouter }] = await Promise.all([import('./whatsapp.ts')]);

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

async function startWhatsAppApp(options: {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  sendTemplate?: WhatsAppRouterDeps['sendTemplate'];
  getQuotaSnapshot?: WhatsAppRouterDeps['getQuotaSnapshot'];
  consumeTestMessageQuota?: WhatsAppRouterDeps['consumeTestMessageQuota'];
  now?: WhatsAppRouterDeps['now'];
}) {
  if (activeServer) {
    const prev = activeServer;
    activeServer = null;
    await new Promise<void>((resolve, reject) => {
      prev.close((err) => (err ? reject(err) : resolve()));
    });
  }
  const app = express();
  app.use(express.json());
  const authenticate: RequestHandler = (req, res, next) => {
    const roleHeader = req.header('x-test-role');
    if (!roleHeader) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const orgId = Number(req.header('x-test-org') || 10);
    (req as unknown as { user: Record<string, unknown> }).user = {
      id: 7,
      organizationId: orgId,
      role: roleHeader,
      name: 'Hostel Owner',
      email: 'owner@example.com',
      isActive: true,
    };
    next();
  };

  app.use(
    '/api/whatsapp',
    createWhatsAppRouter({
      authenticate,
      fetchImplementation: options.fetchImpl,
      sendTemplate: options.sendTemplate,
      environment: options.env,
      now: options.now,
      getQuotaSnapshot: options.getQuotaSnapshot,
      consumeTestMessageQuota: options.consumeTestMessageQuota,
    })
  );

  const server = app.listen(0, '127.0.0.1');
  activeServer = server;
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

test('Central WhatsApp router retires Embedded Signup, reports 150 free allowance status, and enforces wallet recharge gate on exhaustion', async () => {
  const env: NodeJS.ProcessEnv = {
    META_GRAPH_API_VERSION: 'v22.0',
    WHATSAPP_PHONE_NUMBER_ID: '1234567890',
    WHATSAPP_ACCESS_TOKEN: 'central-platform-secret-token',
    WHATSAPP_DEFAULT_COUNTRY_CODE: '91',
  };

  let nowRef = new Date('2026-12-31T18:00:00.000Z'); // Dec 31 23:30 IST (month 2026-12)
  const monthlyUsageByPeriod: Record<string, number> = {
    '2026-12': 149,
  };
  const periodKeyFor = (d: Date) => {
    const ist = new Date(d.getTime() + (5 * 60 + 30) * 60 * 1000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  let walletPaise = 0n;
  let providerCalls = 0;

  const baseUrl = await startWhatsAppApp({
    env,
    now: () => nowRef,
    getQuotaSnapshot: async (_orgId, _env, at = nowRef) => {
      const used = monthlyUsageByPeriod[periodKeyFor(at)] ?? 0;
      return {
        freeMessagesTotal: 150,
        freeMessagesUsed: Math.min(150, used),
        freeMessagesRemaining: Math.max(0, 150 - used),
        walletAvailablePaise: walletPaise,
        perMessageCostPaise: 14n,
      };
    },
    consumeTestMessageQuota: async (_orgId, _env, at = nowRef) => {
      const key = periodKeyFor(at);
      const usedCount = monthlyUsageByPeriod[key] ?? 0;
      const rem = Math.max(0, 150 - usedCount);
      if (rem > 0) {
        monthlyUsageByPeriod[key] = usedCount + 1;
        return {
          allowed: true,
          billingMode: 'FREE_QUOTA',
          chargedPaise: 0n,
          snapshot: {
            freeMessagesTotal: 150,
            freeMessagesUsed: usedCount + 1,
            freeMessagesRemaining: 150 - (usedCount + 1),
            walletAvailablePaise: walletPaise,
            perMessageCostPaise: 14n,
          },
          rollbackOnFailure: async () => {
            monthlyUsageByPeriod[key] = usedCount;
          },
        };
      }
      if (walletPaise < 14n) {
        return {
          allowed: false,
          reason: 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED',
          snapshot: {
            freeMessagesTotal: 150,
            freeMessagesUsed: 150,
            freeMessagesRemaining: 0,
            walletAvailablePaise: walletPaise,
            perMessageCostPaise: 14n,
          },
        };
      }
      walletPaise -= 14n;
      return {
        allowed: true,
        billingMode: 'WALLET_DEBIT',
        chargedPaise: 14n,
        snapshot: {
          freeMessagesTotal: 150,
          freeMessagesUsed: 150,
          freeMessagesRemaining: 0,
          walletAvailablePaise: walletPaise,
          perMessageCostPaise: 14n,
        },
        rollbackOnFailure: async () => {
          walletPaise += 14n;
        },
      };
    },
    sendTemplate: async (params: SendTemplateMessageParams) => {
      providerCalls += 1;
      const { sendTemplateMessage } = await import('../whatsappCloudApi.ts');
      return sendTemplateMessage(params, {
        environment: env,
        fetchImplementation: async () =>
          new Response(JSON.stringify({ messages: [{ id: `wamid.central-${providerCalls}` }] }), {
            status: 200,
          }),
      });
    },
  });

  // 1. Auth & role checks
  const unauthCfg = await fetch(`${baseUrl}/api/whatsapp/config`);
  assert.equal(unauthCfg.status, 401);

  const mgrStatus = await fetch(`${baseUrl}/api/whatsapp/status`, {
    headers: { 'x-test-role': 'MANAGER' },
  });
  assert.equal(mgrStatus.status, 403);

  // 2. Public config endpoint never exposes tokens and marks Embedded Signup retired
  const cfgRes = await fetch(`${baseUrl}/api/whatsapp/config`, {
    headers: { 'x-test-role': 'OWNER' },
  });
  assert.equal(cfgRes.status, 200);
  const cfgText = await cfgRes.text();
  assert.equal(cfgText.includes('central-platform-secret-token'), false);
  const cfgJson = JSON.parse(cfgText);
  assert.equal(cfgJson.centralSenderActive, true);
  assert.equal(cfgJson.embeddedSignupDisabled, true);
  assert.equal(cfgJson.freeMessagesTotal, 150);
  assert.equal(cfgJson.freeQuotaCadence, 'MONTHLY');
  assert.equal(cfgJson.freeQuotaPeriod, '2026-12');
  assert.equal(cfgJson.freeQuotaTimezone, 'Asia/Kolkata');
  assert.equal(cfgJson.freeQuotaResetsAt, '2026-12-31T18:30:00.000Z');

  // 3. Retired Embedded Signup callback fails cleanly with 410 Gone
  const retiredRes = await fetch(`${baseUrl}/api/whatsapp/embedded-signup/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER' },
    body: JSON.stringify({ code: 'x', wabaId: '11111', phoneNumberId: '22222' }),
  });
  assert.equal(retiredRes.status, 410);

  // 4. Status shows 149 / 150 free used and 1 remaining
  const status1 = await (
    await fetch(`${baseUrl}/api/whatsapp/status`, {
      headers: { 'x-test-role': 'OWNER', 'x-test-org': '10' },
    })
  ).json();
  assert.equal(status1.connected, true);
  assert.equal(status1.centralSender, true);
  assert.equal(status1.freeQuotaCadence, 'MONTHLY');
  assert.equal(status1.free_quota_period, '2026-12');
  assert.equal(status1.free_quota_timezone, 'Asia/Kolkata');
  assert.equal(status1.free_quota_resets_at, '2026-12-31T18:30:00.000Z');
  assert.equal(status1.free_messages_used, 149);
  assert.equal(status1.free_messages_remaining, 1);
  assert.equal(status1.rechargeRequired, false);

  // 5. Message #150 uses final free quota and sends via central platform
  const send150 = await fetch(`${baseUrl}/api/whatsapp/test-message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({ to: '9848012345', templateName: 'hello_world' }),
  });
  assert.equal(send150.status, 200);
  const json150 = await send150.json();
  assert.equal(json150.source, 'PLATFORM');
  assert.equal(json150.billingMode, 'FREE_QUOTA');
  assert.equal(json150.free_messages_used, 150);
  assert.equal(json150.free_messages_remaining, 0);
  assert.equal(providerCalls, 1);

  // 6. Message #151 with 0 wallet balance is blocked with 402 without calling WhatsApp API
  const send151Blocked = await fetch(`${baseUrl}/api/whatsapp/test-message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({ to: '9848012345', templateName: 'hello_world' }),
  });
  assert.equal(send151Blocked.status, 402);
  const json151Blocked = await send151Blocked.json();
  assert.equal(json151Blocked.code, 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED');
  assert.equal(json151Blocked.rechargeRequired, true);
  assert.equal(providerCalls, 1, 'Meta API must not be called when quota & wallet are exhausted');

  // 7. After recharging wallet (₹1.00 = 100 paise), message #151 debits 14 paise and sends centrally
  walletPaise = 100n;
  const send151Paid = await fetch(`${baseUrl}/api/whatsapp/test-message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({ to: '9848012345', templateName: 'hello_world' }),
  });
  assert.equal(send151Paid.status, 200);
  const json151Paid = await send151Paid.json();
  assert.equal(json151Paid.billingMode, 'WALLET_DEBIT');
  assert.equal(json151Paid.chargedPaise, '14');
  assert.equal(walletPaise, 86n);
  assert.equal(providerCalls, 2);

  // 8. Clock crosses midnight IST into Jan 1 2027 (2026-12-31T18:30:01Z) -> monthly quota resets to 0 / 150
  nowRef = new Date('2026-12-31T18:30:01.000Z');
  walletPaise = 0n;
  const statusJan = await (
    await fetch(`${baseUrl}/api/whatsapp/status`, {
      headers: { 'x-test-role': 'OWNER', 'x-test-org': '10' },
    })
  ).json();
  assert.equal(statusJan.free_quota_period, '2027-01');
  assert.equal(statusJan.free_messages_used, 0);
  assert.equal(statusJan.free_messages_remaining, 150);
  assert.equal(statusJan.rechargeRequired, false);

  const sendJanFirst = await fetch(`${baseUrl}/api/whatsapp/test-message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({ to: '9848012345', templateName: 'hello_world' }),
  });
  assert.equal(sendJanFirst.status, 200);
  const jsonJanFirst = await sendJanFirst.json();
  assert.equal(jsonJanFirst.billingMode, 'FREE_QUOTA');
  assert.equal(jsonJanFirst.chargedPaise, '0');
  assert.equal(jsonJanFirst.free_quota_period, '2027-01');
  assert.equal(jsonJanFirst.free_messages_used, 1);
  assert.equal(jsonJanFirst.free_messages_remaining, 149);
  assert.equal(providerCalls, 3);
});
