import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server } from 'node:http';
import { PgDialect } from 'drizzle-orm/pg-core';
import express from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  ALLOWED_EMAIL_NOTIFICATION_TYPES,
  isEmailChannelAllowedForCategory,
  isEmailNotificationCategoryAllowed,
} from './notificationPolicy.ts';
import {
  decideNotificationDispatch,
  estimateNotificationCampaign,
  type NotificationPricingCandidate,
} from './notificationCommercePolicy.ts';
import { calculateWhatsAppBillingBreakdown, RESEND_FREE_TIER_LIMITS, resolveWhatsAppBillingConfig, resolveWhatsAppSendingRoute } from './whatsappBillingConfig.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'm1_policy_test_unused';
process.env.SQL_USER = 'm1_policy_test_unused';
process.env.SQL_PASSWORD = 'm1_policy_test_unused';

const [
  { createNotificationCampaignRouter },
  { createAccountRouter },
  { createNotificationProviders },
  { enqueueOutboxNotificationTx },
  { captureReservation, countOrgWhatsAppMonthlyUsage, prepareNotificationDispatchTx },
  { sendWhatsAppCloudMessage, checkWhatsAppPlatformHealth },
  { enqueueSubscriptionWhatsAppAlertSafe },
  { mapNotificationOutcome },
  { createPlatformIntegrationsHandlers },
] = await Promise.all([
  import('./routes/notificationCampaigns.ts'),
  import('./routes/account.ts'),
  import('./notificationProviders.ts'),
  import('./transactionalOutbox.ts'),
  import('./notificationCommerce.ts'),
  import('./whatsappCloudApi.ts'),
  import('./subscriptionNotifications.ts'),
  import('./notificationOutboxWorker.ts'),
  import('./routes/platformIntegrations.ts'),
]);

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

function waRule(overrides: Partial<NotificationPricingCandidate> = {}): NotificationPricingCandidate {
  return {
    id: 101,
    organizationId: null,
    provider: 'META_WHATSAPP',
    channel: 'WHATSAPP',
    messageCategory: 'RENT_DUE_REMINDER',
    fundingSource: 'OWNER',
    unitCostPaise: 14n,
    customerChargePaise: 18n,
    includedAllowancePerMonth: 0,
    freeQuotaPerBedPerMonth: 0,
    overagePricingConfirmed: true,
    effectiveFrom: new Date('2026-11-01T00:00:00.000Z'),
    isActive: true,
    ...overrides,
  };
}

test('M1 Email Policy: allows essential auth/invitation emails and blocks operational, rent, and subscription emails', () => {
  for (const allowed of ALLOWED_EMAIL_NOTIFICATION_TYPES) {
    assert.equal(isEmailNotificationCategoryAllowed(allowed), true);
    assert.equal(isEmailChannelAllowedForCategory('EMAIL', allowed), true);
  }
  assert.equal(ALLOWED_EMAIL_NOTIFICATION_TYPES.has('SUBSCRIPTION_ALERT'), false);

  for (const prohibited of [
    'SUBSCRIPTION_ALERT',
    'RENT_REMINDER',
    'RENT_DUE_REMINDER',
    'RENT_OVERDUE_REMINDER',
    'PAYMENT_RECEIPT',
    'PAYMENT_CONFIRMATION',
    'PAYMENT_STATUS',
    'TENANT_ADMISSION',
    'COMPLAINT_UPDATE',
    'COMPLAINT_STATUS',
    'NOTICE_BROADCAST',
    'INVOICE_ISSUED',
    'INFORMATIONAL',
    'SEASONAL',
  ]) {
    assert.equal(isEmailNotificationCategoryAllowed(prohibited), false);
    assert.equal(isEmailChannelAllowedForCategory('EMAIL', prohibited), false);
    assert.equal(isEmailChannelAllowedForCategory('WHATSAPP', prohibited), true);

    const decision = decideNotificationDispatch({
      resolution: { kind: 'MISSING' },
      channel: 'EMAIL',
      messageCategory: prohibited,
      usedThisMonth: 0,
      bedCount: 50,
      availablePaise: 10_000n,
    });
    assert.deepEqual(decision, { allowed: false, reason: 'EMAIL_CATEGORY_NOT_ALLOWED' });

    const estimate = estimateNotificationCampaign({
      resolution: { kind: 'MISSING' },
      channel: 'EMAIL',
      messageCategory: prohibited,
      quantity: 5,
      usedThisMonth: 0,
      bedCount: 50,
      availablePaise: 10_000n,
    });
    assert.deepEqual(estimate, { kind: 'BLOCKED', reason: 'EMAIL_CATEGORY_NOT_ALLOWED' });
  }
});

test('M1 Resend Free Limits: documents accurate 3,000/month and 100/day UTC cap', () => {
  assert.equal(RESEND_FREE_TIER_LIMITS.monthlyCap, 3000);
  assert.equal(RESEND_FREE_TIER_LIMITS.dailyCapUtc, 100);
});

test('Central WhatsApp Sender: grants 150 free messages by default, routes centrally regardless of legacy org config, and bills wallet after 150 free messages', () => {
  const defaultCfg = resolveWhatsAppBillingConfig({});
  assert.equal(defaultCfg.verifiedFreeAllowancePerMonth, 150);
  assert.equal(defaultCfg.freeMessagesTotal, 150);
  assert.equal(defaultCfg.metaUtilityCostPaise, 14n);
  assert.equal(defaultCfg.platformServiceMarginPaise, 0n);

  const legacyOrgRoute = resolveWhatsAppSendingRoute({
    orgConfig: { status: 'CONNECTED', usePlatformFallback: false },
    platformFallbackAvailable: true,
  });
  assert.equal(legacyOrgRoute, 'PLATFORM_FALLBACK');

  const customCfg = resolveWhatsAppBillingConfig({
    WHATSAPP_META_UTILITY_COST_PAISE: '14',
    WHATSAPP_PLATFORM_MARGIN_PAISE: '6',
    WHATSAPP_FREE_ALLOWANCE: '150',
    WHATSAPP_PHONE_NUMBER_ID: '123456',
    WHATSAPP_ACCESS_TOKEN: 'token-abc',
  });
  assert.equal(customCfg.freeMessagesTotal, 150);
  assert.equal(customCfg.platformFallbackAvailable, true);

  const rule = waRule({
    unitCostPaise: 14n,
    customerChargePaise: 20n,
    includedAllowancePerMonth: 0,
    freeQuotaPerBedPerMonth: 0,
  });

  // Message 150 (index 149) is inside 150 free messages -> ₹0.00 charge even with 0 wallet
  const msg150 = decideNotificationDispatch({
    resolution: { kind: 'RULE', rule },
    channel: 'WHATSAPP',
    messageCategory: 'RENT_DUE_REMINDER',
    usedThisMonth: 149,
    bedCount: 40,
    availablePaise: 0n,
    whatsappRoute: legacyOrgRoute,
    envVerifiedAllowancePerMonth: customCfg.verifiedFreeAllowancePerMonth,
  });
  assert.deepEqual(msg150, {
    allowed: true,
    fundingSource: 'OWNER',
    pricingRuleId: 101,
    providerCostPaise: 14n,
    customerChargePaise: 0n,
    billingStatus: 'FREE_QUOTA',
  });

  // Message 151 (index 150) with insufficient wallet -> blocked cleanly
  const msg151Blocked = decideNotificationDispatch({
    resolution: { kind: 'RULE', rule },
    channel: 'WHATSAPP',
    messageCategory: 'RENT_OVERDUE_REMINDER',
    usedThisMonth: 150,
    bedCount: 40,
    availablePaise: 0n,
    whatsappRoute: legacyOrgRoute,
    envVerifiedAllowancePerMonth: customCfg.verifiedFreeAllowancePerMonth,
  });
  assert.deepEqual(msg151Blocked, {
    allowed: false,
    reason: 'INSUFFICIENT_BALANCE',
  });

  // Message 151 (index 150) with wallet funds -> Meta cost (14p) + margin (6p) = 20p
  const msg151Paid = decideNotificationDispatch({
    resolution: { kind: 'RULE', rule },
    channel: 'WHATSAPP',
    messageCategory: 'RENT_OVERDUE_REMINDER',
    usedThisMonth: 150,
    bedCount: 40,
    availablePaise: 20n,
    whatsappRoute: legacyOrgRoute,
    envVerifiedAllowancePerMonth: customCfg.verifiedFreeAllowancePerMonth,
  });
  assert.deepEqual(msg151Paid, {
    allowed: true,
    fundingSource: 'OWNER',
    pricingRuleId: 101,
    providerCostPaise: 14n,
    customerChargePaise: 20n,
    billingStatus: 'DEDUCTED',
  });

  const breakdown = calculateWhatsAppBillingBreakdown({
    route: legacyOrgRoute,
    chargeableCategory: true,
    quantity: 5,
    usedThisMonth: 148,
    bedCount: 40,
    resolution: { kind: 'RULE', rule },
    runtimeConfig: customCfg,
  });
  assert.equal(breakdown.freeAllowance, 150);
  assert.equal(breakdown.messagesUsed, 148);
  assert.equal(breakdown.remainingFreeMessages, 2);
  assert.equal(breakdown.paidMessages, 3);
  assert.equal(breakdown.metaCostPaise, '42'); // 3 * 14p
  assert.equal(breakdown.serviceMarginPaise, '18'); // 3 * 6p
  assert.equal(breakdown.totalWalletChargePaise, '60'); // 3 * 20p
});

test('Central WhatsApp unavailable blocks dispatch cleanly when platform credentials are missing', () => {
  const unavailable = resolveWhatsAppSendingRoute({
    orgConfig: { status: 'CONNECTED', usePlatformFallback: false },
    platformFallbackAvailable: false,
  });
  assert.equal(unavailable, 'UNAVAILABLE');

  const blocked = decideNotificationDispatch({
    resolution: { kind: 'RULE', rule: waRule() },
    channel: 'WHATSAPP',
    messageCategory: 'RENT_DUE_REMINDER',
    usedThisMonth: 0,
    bedCount: 10,
    availablePaise: 5000n,
    whatsappRoute: unavailable,
  });
  assert.deepEqual(blocked, { allowed: false, reason: 'WHATSAPP_NOT_CONNECTED' });
});

test('M1 HTTP APIs: rent campaign preview rejects EMAIL channel and notification estimate rejects prohibited email categories', async () => {
  const app = express();
  app.use(express.json());
  const attachOwner = (req: AuthRequest, _res: express.Response, next: express.NextFunction) => {
    req.user = {
      id: 1,
      organizationId: 10,
      role: 'OWNER',
      name: 'Owner',
      email: 'owner@example.com',
      phone: null,
      assignedPropertyIds: [],
    };
    next();
  };

  app.use('/api/notification-campaigns', createNotificationCampaignRouter({ authenticate: attachOwner }));
  app.use('/api/account', createAccountRouter({ authMiddleware: attachOwner }));

  const { server, baseUrl } = await startServer(app);
  try {
    const campaignRes = await fetch(`${baseUrl}/api/notification-campaigns/rent-reminders/preview`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'test-campaign-email-blocked-1234',
      },
      body: JSON.stringify({ channel: 'EMAIL' }),
    });
    assert.equal(campaignRes.status, 400);
    const campaignJson = (await campaignRes.json()) as { code?: string };
    assert.equal(campaignJson.code, 'EMAIL_CATEGORY_NOT_ALLOWED');

    for (const badCategory of ['SUBSCRIPTION_ALERT', 'RENT_DUE_REMINDER', 'RENT_OVERDUE_REMINDER', 'PAYMENT_CONFIRMATION', 'TENANT_ADMISSION', 'SEASONAL']) {
      const estRes = await fetch(`${baseUrl}/api/account/notification-commerce/estimate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'EMAIL', messageCategory: badCategory, quantity: 5 }),
      });
      assert.equal(estRes.status, 400);
      const estJson = (await estRes.json()) as { code?: string };
      assert.equal(estJson.code, 'EMAIL_CATEGORY_NOT_ALLOWED');
    }
  } finally {
    await closeServer(server);
  }
});

test('M1 Subscription Alerts: always route via PGMantra Platform WABA, never owner WABA or email, and enqueue to organization owner', async () => {
  const enqueued: Array<Record<string, unknown>> = [];
  const enqueuedId = await enqueueSubscriptionWhatsAppAlertSafe(
    {
      organizationId: 42,
      organizationName: 'Lakshmi Residency',
      eventKind: 'RENEWAL_REMINDER',
      idempotencyKey: 'sub-renewal:42:2026-12-20:wa',
      expiresAt: '2026-12-23',
      daysLeft: 3,
    },
    {
      resolveOwner: async () => ({ userId: 707, phone: '9876543210' }),
      enqueueOutbox: async (input) => {
        enqueued.push(input as unknown as Record<string, unknown>);
        return 888;
      },
    }
  );
  assert.equal(enqueuedId, 888);
  assert.equal(enqueued[0]?.channel, 'WHATSAPP');
  assert.equal(enqueued[0]?.notificationType, 'SUBSCRIPTION_ALERT');
  assert.equal(enqueued[0]?.tenantId, null);
  assert.equal(enqueued[0]?.userId, 707);

  // Even when an org has its own CONNECTED owner WABA, SUBSCRIPTION_ALERT MUST bypass resolveOrgConfig
  // and send strictly via PGMantra Platform WABA phoneNumberId + token.
  let ownerWabaLookupCalls = 0;
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedBody: Record<string, unknown> | null = null;
  const result = await sendWhatsAppCloudMessage(
    {
      type: 'SUBSCRIPTION_ALERT',
      organizationId: 42,
      recipient: '9876543210',
      propertyName: 'Lakshmi Residency',
      eventKind: 'PAYMENT_RECEIPT',
      summaryLine: 'Subscription payment received (₹150.00)',
      referenceValue: 'SUB-INV-42',
      actionDate: '2026-12-16',
    },
    {
      environment: {
        NODE_ENV: 'production',
        WHATSAPP_ACCESS_TOKEN: 'platform-token-secret',
        WHATSAPP_PHONE_NUMBER_ID: '999000111222',
        WHATSAPP_GRAPH_API_VERSION: 'v22.0',
        WHATSAPP_TEMPLATE_LANGUAGE_CODE: 'en',
        WHATSAPP_DEFAULT_COUNTRY_CODE: '91',
        WHATSAPP_TEMPLATE_SUBSCRIPTION_PAYMENT_CONFIRMATION: 'pgmantra_sub_payment_ok',
      },
      resolveOrgConfig: async () => {
        ownerWabaLookupCalls += 1;
        return {
          organizationId: 42,
          wabaId: 'owner-waba',
          phoneNumberId: '111111111111',
          displayPhoneNumber: '+91 90000 00001',
          verifiedName: 'Owner Hostel',
          encryptedAccessToken: 'owner-token-secret',
          isCoexistence: false,
          usePlatformFallback: false,
          status: 'CONNECTED',
          qualityRating: 'GREEN',
        };
      },
      fetchImplementation: async (url, init) => {
        capturedUrl = String(url);
        capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.platform-sub-1' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    }
  );
  assert.deepEqual(result, { kind: 'accepted', channel: 'whatsapp', messageId: 'wamid.platform-sub-1' });
  assert.equal(ownerWabaLookupCalls, 0);
  assert.ok(capturedUrl.includes('/999000111222/messages'));
  assert.equal(capturedAuth, 'Bearer platform-token-secret');
  assert.equal((capturedBody as Record<string, unknown> | null)?.type, 'template');
});

test('M1 Subscription Alerts: missing Meta template or platform credentials fail safely as FAILED without inventing templates, and never debit owner wallets', async () => {
  const missingTemplate = await sendWhatsAppCloudMessage(
    {
      type: 'SUBSCRIPTION_ALERT',
      organizationId: 42,
      recipient: '9876543210',
      propertyName: 'Lakshmi Residency',
      eventKind: 'PAYMENT_FAILURE',
      summaryLine: 'Payment failed',
      referenceValue: 'SUB-INV-42',
      actionDate: '2026-12-16',
    },
    {
      environment: {
        NODE_ENV: 'production',
        WHATSAPP_ACCESS_TOKEN: 'platform-token-secret',
        WHATSAPP_PHONE_NUMBER_ID: '999000111222',
        WHATSAPP_GRAPH_API_VERSION: 'v22.0',
        WHATSAPP_TEMPLATE_LANGUAGE_CODE: 'en',
        WHATSAPP_DEFAULT_COUNTRY_CODE: '91',
      },
    }
  );
  assert.equal(missingTemplate.kind, 'unavailable');
  if (missingTemplate.kind === 'unavailable') {
    assert.equal(missingTemplate.skipped, false);
    assert.match(missingTemplate.reason, /WHATSAPP_TEMPLATE_SUBSCRIPTION_PAYMENT_FAILURE/);
  }
  const outcome = mapNotificationOutcome(missingTemplate, 1, new Date('2026-12-16T00:00:00Z'));
  assert.equal(outcome.status, 'FAILED');
  assert.match(outcome.lastError ?? '', /WHATSAPP_TEMPLATE_SUBSCRIPTION_PAYMENT_FAILURE/);

  // Commerce gate: SUBSCRIPTION_ALERT must NEVER debit or touch owner_wallets even if org has CONNECTED WABA + usePlatformFallback=false
  const now = new Date('2026-12-16T00:00:00Z');
  const subItem = {
    id: 777,
    organizationId: 42,
    channel: 'WHATSAPP',
    idempotencyKey: 'sub-expired:42:2026-12-16:wa',
    notificationType: 'SUBSCRIPTION_ALERT',
    payload: null,
    attemptCount: 1,
    status: 'PROCESSING',
    updatedAt: now,
  };
  const txSub = {
    select() {
      return {
        from(table: unknown) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            where() { return chain; },
            for() { return chain; },
            limit: async () => {
              if (tableName === 'notification_outbox') return [subItem];
              if (tableName === 'notification_delivery_reservations') return [];
              if (tableName === 'organization_whatsapp_configs') {
                throw new Error('SUBSCRIPTION_ALERT must not inspect owner WABA config for billing route');
              }
              if (tableName === 'owner_wallets') {
                throw new Error('SUBSCRIPTION_ALERT must never touch owner_wallets');
              }
              return [];
            },
            then(resolve: (rows: unknown[]) => void) {
              resolve([]);
            },
          };
          return chain;
        },
      };
    },
    insert(table: unknown) {
      const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
      if (tableName === 'owner_wallets' || tableName === 'wallet_transactions') {
        throw new Error(`SUBSCRIPTION_ALERT must never write to ${tableName}`);
      }
      return {
        values() {
          return { onConflictDoNothing: async () => undefined };
        },
      };
    },
    update() {
      return {
        set() {
          return {
            where() {
              return { returning: async () => [{ id: subItem.id }] };
            },
          };
        },
      };
    },
  };
  const decision = await prepareNotificationDispatchTx(txSub as never, subItem, now);
  assert.deepEqual(decision, {
    allowed: true,
    fundingSource: 'PLATFORM',
    pricingRuleId: 0,
    providerCostPaise: 14n,
    customerChargePaise: 0n,
    billingStatus: 'PLATFORM_FUNDED',
  });
});

test('M1 Admin Integrations: verifies subscription template status via Graph API and provides retry endpoint for failed subscription alerts', async () => {
  const waHealth = await checkWhatsAppPlatformHealth(
    {
      NODE_ENV: 'production',
      WHATSAPP_ACCESS_TOKEN: 'platform-token-secret',
      WHATSAPP_PHONE_NUMBER_ID: '999000111222',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '555666777888',
      WHATSAPP_GRAPH_API_VERSION: 'v22.0',
      WHATSAPP_TEMPLATE_SUBSCRIPTION_PAYMENT_CONFIRMATION: 'pgmantra_sub_paid',
    },
    async (url) => {
      if (String(url).includes('/message_templates')) {
        return new Response(
          JSON.stringify({
            data: [
              { name: 'pgmantra_sub_paid', status: 'APPROVED', category: 'UTILITY', language: 'en' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ display_phone_number: '+91 90000 11111', verified_name: 'PGMantra', quality_rating: 'GREEN' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
  );
  assert.equal(waHealth.apiReachable, true);
  const paidSpec = (waHealth.subscriptionTemplates ?? []).find((t) => t.eventKind === 'PAYMENT_RECEIPT');
  assert.equal(paidSpec?.metaApprovalStatus, 'APPROVED');
  assert.equal(paidSpec?.metaCategory, 'UTILITY');
  assert.ok((waHealth.missingSubscriptionTemplateBlockers ?? []).some((b) => b.includes('PAYMENT_FAILURE')));

  let dispatchCalled = 0;
  let currentStatus: 'FAILED' | 'SENT' = 'FAILED';
  const handlers = createPlatformIntegrationsHandlers({
    retrySubscriptionAlert: async () => {
      if (currentStatus !== 'FAILED') {
        return { kind: 'NOT_RETRYABLE', status: currentStatus };
      }
      return { kind: 'RETRIED', status: 'PENDING' };
    },
    processOutbox: async () => {
      dispatchCalled += 1;
      return { processedCount: 1, sentCount: 1, retryScheduledCount: 0, failedCount: 0, skippedCount: 0, unknownCount: 0 };
    },
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 1,
      role: 'ADMIN',
      name: 'Platform Admin',
      email: 'admin@pgmantra.in',
      phone: null,
      assignedPropertyIds: [],
    };
    next();
  });
  app.post('/integrations/subscription-notifications/:outboxId/retry', handlers.retrySubscriptionNotification);
  const { server, baseUrl } = await startServer(app);
  try {
    const retryRes = await fetch(`${baseUrl}/integrations/subscription-notifications/44/retry`, { method: 'POST' });
    assert.equal(retryRes.status, 200);
    assert.equal(dispatchCalled, 1);

    currentStatus = 'SENT';
    const replayRes = await fetch(`${baseUrl}/integrations/subscription-notifications/44/retry`, { method: 'POST' });
    assert.equal(replayRes.status, 409);
  } finally {
    await closeServer(server);
  }
});

test('M1 Outbox & Providers: enqueueOutboxNotificationTx blocks prohibited EMAIL rows and providers allow all essential email categories', async () => {
  let insertCalls = 0;
  const fakeTx = {
    insert() {
      insertCalls += 1;
      return {
        values() {
          return {
            onConflictDoNothing() {
              return {
                returning: async () => [{ id: insertCalls }],
              };
            },
          };
        },
      };
    },
  };

  for (const prohibited of ['SUBSCRIPTION_ALERT', 'RENT_REMINDER', 'PAYMENT_RECEIPT', 'TENANT_ADMISSION', 'COMPLAINT_UPDATE', 'NOTICE_BROADCAST'] as const) {
    const res = await enqueueOutboxNotificationTx(fakeTx as never, {
      organizationId: 10,
      channel: 'EMAIL',
      notificationType: prohibited,
      idempotencyKey: `prohibited:${prohibited}`,
    });
    assert.equal(res, null);
  }
  assert.equal(insertCalls, 0);

  for (const allowed of ['AUTH_OTP', 'PASSWORD_RESET', 'OWNER_INVITATION', 'TENANT_INVITATION'] as const) {
    const res = await enqueueOutboxNotificationTx(fakeTx as never, {
      organizationId: 10,
      channel: 'EMAIL',
      notificationType: allowed,
      idempotencyKey: `allowed:${allowed}`,
    });
    assert.ok(typeof res === 'number' && res >= 1);
  }
  assert.equal(insertCalls, 4);

  const sentTypes: string[] = [];
  const providers = createNotificationProviders(async (input) => {
    sentTypes.push(input.subject);
    return { kind: 'accepted', channel: 'resend', messageId: `msg-${sentTypes.length}` };
  });

  for (const [idx, allowed] of (['AUTH_OTP', 'PASSWORD_RESET', 'OWNER_INVITATION', 'TENANT_INVITATION'] as const).entries()) {
    const out = await providers.email({
      outboxId: idx + 1,
      organizationId: 10,
      notificationType: allowed,
      idempotencyKey: `send-${allowed}`,
      recipient: 'user@example.com',
      propertyName: 'Sri Sai PG',
      invoiceNumber: '',
      amountDue: 0,
      dueDate: '',
      reminderKind: 'BEFORE_DUE',
      payloadJson: { subject: `Allowed ${allowed}`, text: `Body for ${allowed}` },
    });
    assert.equal(out.kind, 'accepted');
  }
  assert.equal(sentTypes.length, 4);

  const blockedSubEmail = await providers.email({
    outboxId: 99,
    organizationId: 10,
    notificationType: 'SUBSCRIPTION_ALERT',
    idempotencyKey: 'blocked-sub-email',
    recipient: 'owner@example.com',
    propertyName: 'Sri Sai PG',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: { subject: 'Subscription Renewal', text: 'Should be blocked' },
  });
  assert.equal(blockedSubEmail.kind, 'rejected');
  assert.equal(sentTypes.length, 4);
});

test('Central Commerce Idempotency & 150 Free Allowance Gate: pauses dispatch when 150 free messages are exhausted and wallet is empty', async () => {
  const prevPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const prevToken = process.env.WHATSAPP_ACCESS_TOKEN;
  process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';
  process.env.WHATSAPP_ACCESS_TOKEN = 'central-test-token';

  const now = new Date('2026-12-15T10:00:00.000Z');
  const outboxItem = {
    id: 501,
    organizationId: 22,
    channel: 'WHATSAPP',
    idempotencyKey: 'rent-reminder:901:before_due:whatsapp',
    notificationType: 'RENT_REMINDER',
    payload: { reminderKind: 'BEFORE_DUE' },
    attemptCount: 1,
    status: 'PROCESSING',
    updatedAt: now,
  };

  try {
    // Case A: 150 free messages used & wallet balance = 0 -> blocks cleanly without calling Meta
    const updatedOutboxErrors: string[] = [];
    const txExhausted = {
      select() {
        return {
          from(table: unknown) {
            const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
            const chain = {
              innerJoin() { return chain; },
              leftJoin() { return chain; },
              where() { return chain; },
              for() { return chain; },
              limit: async () => {
                if (tableName === 'notification_outbox') return [outboxItem];
                if (tableName === 'notification_delivery_reservations') return [];
                if (tableName === 'owner_wallets') {
                  return [{ id: 7, balancePaise: 0n, reservedBalancePaise: 0n, status: 'ACTIVE' }];
                }
                return [];
              },
              then(resolve: (rows: unknown[]) => void) {
                if (tableName === 'notification_usage_ledger') {
                  resolve([{ quantity: 150 }]);
                  return;
                }
                if (tableName === 'notification_delivery_reservations') {
                  resolve([{ quantity: 0 }]);
                  return;
                }
                resolve([]);
              },
            };
            return chain;
          },
        };
      },
      insert() {
        return { values: () => ({ onConflictDoNothing: async () => undefined }) };
      },
      update(table: unknown) {
        const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
        return {
          set(patch: Record<string, unknown>) {
            if (tableName === 'notification_outbox' && typeof patch.lastError === 'string') {
              updatedOutboxErrors.push(patch.lastError);
            }
            return {
              where() {
                return { returning: async () => [{ id: outboxItem.id }] };
              },
            };
          },
        };
      },
    };

    const blockedDecision = await prepareNotificationDispatchTx(txExhausted as never, outboxItem, now);
    assert.equal(blockedDecision, null);
    assert.ok(updatedOutboxErrors.some((msg) => msg.includes('150 monthly free WhatsApp messages limit is over')));

    // Case B: Retry on existing RESERVED hold returns prior decision without re-reserving wallet
    const existingReserved = {
      id: 88,
      organizationId: 22,
      outboxId: 501,
      walletId: 7,
      pricingRuleId: 101,
      fundingSource: 'OWNER',
      providerCostPaise: 14n,
      customerChargePaise: 18n,
      status: 'RESERVED',
    };
    const txRetry = {
      select() {
        return {
          from(table: unknown) {
            const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
            const chain = {
              where() { return chain; },
              for() { return chain; },
              limit: async () => {
                if (tableName === 'notification_outbox') return [outboxItem];
                if (tableName === 'notification_delivery_reservations') return [existingReserved];
                return [];
              },
            };
            return chain;
          },
        };
      },
      insert() {
        throw new Error('Retry with RESERVED hold must not insert duplicate wallet/reservation rows');
      },
      update() {
        return {
          set() {
            return {
              where() {
                return { returning: async () => [{ id: outboxItem.id }] };
              },
            };
          },
        };
      },
    };
    const retryDecision = await prepareNotificationDispatchTx(txRetry as never, outboxItem, now);
    assert.equal(retryDecision?.allowed, true);
    if (retryDecision?.allowed) {
      assert.equal(retryDecision.customerChargePaise, 18n);
    }

    // Case C: Duplicate DELIVERED callback after CAPTURED is an idempotent no-op
    const txCaptured = {
      select() {
        return {
          from() {
            const chain = {
              where() { return chain; },
              for() { return chain; },
              limit: async () => [{ ...existingReserved, status: 'CAPTURED' }],
            };
            return chain;
          },
        };
      },
      update() {
        throw new Error('Already CAPTURED reservation must not re-debit on replay');
      },
    };
    const capturedRes = await captureReservation(txCaptured as never, outboxItem, now);
    assert.equal(capturedRes?.status, 'CAPTURED');
  } finally {
    if (prevPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    else process.env.WHATSAPP_PHONE_NUMBER_ID = prevPhoneId;
    if (prevToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
    else process.env.WHATSAPP_ACCESS_TOKEN = prevToken;
  }
});

test('Central HTTP GET /api/account/notification-commerce reports 150 free messages used/remaining and rechargeRequired status', async () => {
  const prevPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const prevToken = process.env.WHATSAPP_ACCESS_TOKEN;
  process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';
  process.env.WHATSAPP_ACCESS_TOKEN = 'central-test-token';

  const fakeDb = {
    select() {
      return {
        from(table: unknown) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            innerJoin() { return chain; },
            leftJoin() { return chain; },
            where() { return chain; },
            orderBy() { return chain; },
            limit() { return chain; },
            then(resolve: (rows: unknown[]) => void) {
              if (tableName === 'notification_usage_ledger') {
                resolve([{ quantity: 150 }]);
                return;
              }
              if (tableName === 'owner_wallets') {
                resolve([
                  {
                    id: 1,
                    balancePaise: 0n,
                    reservedBalancePaise: 0n,
                    lowBalanceThresholdPaise: 10000n,
                    status: 'ACTIVE',
                    currency: 'INR',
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
    now: () => new Date('2026-12-17T10:00:00.000Z'),
    authMiddleware: (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 1,
        organizationId: 10,
        role: 'OWNER',
        name: 'Owner',
        email: 'owner@example.com',
        phone: null,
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
      free_messages_total: number;
      free_messages_used: number;
      free_messages_remaining: number;
      free_quota_period: string;
      free_quota_timezone: string;
      free_quota_resets_at: string;
      freeQuotaExhausted: boolean;
      rechargeRequired: boolean;
      whatsappBilling: {
        sendingRoute: string;
        metaBillingOwner: string;
        centralSender: boolean;
      };
      emailPolicy: { monthlyCap: number; dailyCapUtc: number };
    };
    assert.equal(body.whatsappBilling.sendingRoute, 'PLATFORM_FALLBACK');
    assert.equal(body.whatsappBilling.metaBillingOwner, 'PGMANTRA_PLATFORM');
    assert.equal(body.whatsappBilling.centralSender, true);
    assert.equal(body.free_messages_total, 150);
    assert.equal(body.free_messages_used, 150);
    assert.equal(body.free_messages_remaining, 0);
    assert.equal(body.free_quota_period, '2026-12');
    assert.equal(body.free_quota_timezone, 'Asia/Kolkata');
    assert.equal(body.free_quota_resets_at, '2026-12-31T18:30:00.000Z');
    assert.equal(body.freeQuotaExhausted, true);
    assert.equal(body.rechargeRequired, true);
    assert.equal(body.emailPolicy.monthlyCap, 3000);
    assert.equal(body.emailPolicy.dailyCapUtc, 100);
  } finally {
    await closeServer(server);
    if (prevPhoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    else process.env.WHATSAPP_PHONE_NUMBER_ID = prevPhoneId;
    if (prevToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
    else process.env.WHATSAPP_ACCESS_TOKEN = prevToken;
  }
});

test('countOrgWhatsAppMonthlyUsage scopes SQL queries to IST calendar month bounds and excludes SUBSCRIPTION_ALERT, AUTH_OTP, and WAIVED rows', async () => {
  const dialect = new PgDialect();
  const capturedQueries: Array<{ table: string; sqlText: string; params: unknown[] }> = [];
  const captureRunner = {
    select() {
      return {
        from(table: unknown) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            innerJoin() { return chain; },
            leftJoin() { return chain; },
            where(predicate: unknown) {
              const built = dialect.sqlToQuery(predicate as never);
              capturedQueries.push({ table: tableName, sqlText: built.sql, params: built.params });
              return chain;
            },
            then(resolve: (rows: unknown[]) => void) {
              resolve([{ quantity: 3 }]);
            },
          };
          return chain;
        },
      };
    },
  };

  const decUsed = await countOrgWhatsAppMonthlyUsage(
    captureRunner as never,
    42,
    new Date('2026-12-17T10:00:00.000Z')
  );
  assert.equal(decUsed, 6);

  const hasTimestampParam = (params: unknown[], iso: string) =>
    params.some((p) => (p instanceof Date ? p.toISOString() : String(p)) === iso);

  const ledgerQuery = capturedQueries.find((q) => q.table === 'notification_usage_ledger');
  assert.ok(ledgerQuery);
  assert.ok(ledgerQuery.sqlText.includes('SUBSCRIPTION_ALERT') || ledgerQuery.params.includes('SUBSCRIPTION_ALERT'));
  assert.ok(ledgerQuery.params.includes('AUTH_OTP'));
  assert.ok(ledgerQuery.sqlText.includes('"billing_status"') && ledgerQuery.sqlText.includes("'WAIVED'"));
  assert.ok(hasTimestampParam(ledgerQuery.params, '2026-11-30T18:30:00.000Z'));
  assert.ok(hasTimestampParam(ledgerQuery.params, '2026-12-31T18:30:00.000Z'));

  const reservationQuery = capturedQueries.find((q) => q.table === 'notification_delivery_reservations');
  assert.ok(reservationQuery);
  assert.ok(reservationQuery.params.includes('SUBSCRIPTION_ALERT'));
  assert.ok(reservationQuery.params.includes('AUTH_OTP'));
  assert.ok(hasTimestampParam(reservationQuery.params, '2026-11-30T18:30:00.000Z'));
  assert.ok(hasTimestampParam(reservationQuery.params, '2026-12-31T18:30:00.000Z'));

  capturedQueries.length = 0;
  await countOrgWhatsAppMonthlyUsage(
    captureRunner as never,
    42,
    new Date('2026-12-31T18:30:00.000Z') // Exact Jan 1 00:00:00 IST rollover
  );
  const janLedgerQuery = capturedQueries.find((q) => q.table === 'notification_usage_ledger');
  assert.ok(janLedgerQuery);
  assert.ok(hasTimestampParam(janLedgerQuery.params, '2026-12-31T18:30:00.000Z'));
  assert.ok(hasTimestampParam(janLedgerQuery.params, '2027-01-31T18:30:00.000Z'));
});
