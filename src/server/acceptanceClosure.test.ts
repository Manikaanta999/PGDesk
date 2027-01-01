import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'acceptance_closure_test_unused';
process.env.SQL_USER = 'acceptance_closure_test_unused';
process.env.SQL_PASSWORD = 'acceptance_closure_test_unused';

const [
  { ACCOUNT_OTP_VERIFY_PURPOSE, hashAccountOtp },
  { createTenantSchema },
  { createMemoryOtpGuardStore },
  { createAuthRouter },
  { checkResendDomainHealth },
  { sendTemplateMessage },
  { createWhatsAppWebhookRouter },
  { normalizeWhatsAppPhoneCandidates },
  { createPlatformIntegrationsHandlers },
] = await Promise.all([
  import('../lib/security.ts'),
  import('../lib/validation.ts'),
  import('./otpGuard.ts'),
  import('./routes/auth.ts'),
  import('./mailer.ts'),
  import('./whatsappCloudApi.ts'),
  import('./routes/whatsappWebhook.ts'),
  import('./whatsappWebhookDatabaseRepository.ts'),
  import('./routes/platformIntegrations.ts'),
]);

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1');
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

test('verify-otp blocks deactivated users and forgot-password enforces 3-per-15m user limit', async () => {
  let currentNow = new Date('2026-12-13T10:00:00.000Z');
  const sentEmails: string[] = [];
  const env = {
    AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
    AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
    EMAIL_FROM: 'PGMantra <noreply@pgmantra.in>',
    RESEND_API_KEY: 're_test_dummy',
    SESSION_SECRET: crypto.randomBytes(32).toString('base64url'),
    PGDESK_RESET_OTP_HMAC_KEY: crypto.randomBytes(32).toString('base64url'),
  } as NodeJS.ProcessEnv;

  const store = createMemoryOtpGuardStore(
    [
      {
        id: 701,
        organizationId: 10,
        name: 'Disabled Owner',
        email: 'disabled.owner@example.com',
        role: 'OWNER',
        isActive: false,
        emailVerified: false,
        otpCodeHash: hashAccountOtp(
          { userId: 701, otp: '654321', purpose: ACCOUNT_OTP_VERIFY_PURPOSE },
          env
        ),
        otpExpiresAt: new Date('2026-12-13T10:15:00.000Z'),
      },
      {
        id: 702,
        organizationId: 10,
        name: 'Active Owner',
        email: 'active.owner@example.com',
        role: 'OWNER',
        isActive: true,
        emailVerified: true,
      },
    ],
    () => currentNow
  );

  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      otpGuard: store,
      now: () => currentNow,
      env,
      ensureReady: async () => {},
      isEmailConfigured: () => true,
      sendEmail: async (input) => {
        sentEmails.push(input.to);
        return { sent: true, channel: 'resend' as const };
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const verifyDisabled = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'disabled.owner@example.com', otp: '654321' }),
    });
    assert.equal(verifyDisabled.status, 403);
    const verifyBody = (await verifyDisabled.json()) as { code: string };
    assert.equal(verifyBody.code, 'ACCOUNT_DISABLED');

    for (let i = 0; i < 4; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'active.owner@example.com' }),
      });
      assert.equal(res.status, 200);
    }
    assert.equal(sentEmails.length, 3, 'forgot-password caps dispatches at 3 per 15 minutes');
  } finally {
    await closeServer(server);
  }
});

test('checkResendDomainHealth rejects null sender domains instead of matching domains[0]', async () => {
  const result = await checkResendDomainHealth(
    {
      NODE_ENV: 'production',
      RESEND_API_KEY: 're_test_key',
      RESEND_FROM_EMAIL: 'invalid-without-at-sign',
      RESEND_FROM_NAME: 'PGMantra',
    } as NodeJS.ProcessEnv,
    async () =>
      new Response(JSON.stringify({ data: [{ name: 'verified.example', status: 'verified' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  assert.equal(result.fromDomain, null);
  assert.equal(result.domainVerified, false);
  assert.equal(result.domainStatus, 'NOT_FOUND');
});

test('WhatsApp closure fixes: international STOP candidates, central sender fallback, and WHATSAPP_VERIFY_TOKEN', async () => {
  const intl = normalizeWhatsAppPhoneCandidates('+1 415 555 0199');
  assert.equal(intl.includes('14155550199'), true);
  assert.equal(intl.includes('+14155550199'), true);

  const unconfiguredCentralResult = await sendTemplateMessage(
    {
      organizationId: 1,
      to: '9876543210',
      templateName: 'pgmantra_rent_reminder',
      bodyParameters: ['Test Hostel'],
    },
    {
      environment: { NODE_ENV: 'production' } as NodeJS.ProcessEnv,
    }
  );
  assert.equal(unconfiguredCentralResult.ok, false);
  assert.equal(unconfiguredCentralResult.skipped, true);
  assert.equal(unconfiguredCentralResult.reason, 'WHATSAPP_UNAVAILABLE');

  const app = express();
  app.use(
    '/api/webhooks/whatsapp',
    createWhatsAppWebhookRouter(
      { applyStatusUpdate: async () => 'applied' },
      { WHATSAPP_VERIFY_TOKEN: 'legacy-verify-alias' } as NodeJS.ProcessEnv
    )
  );
  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(
      `${baseUrl}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=legacy-verify-alias&hub.challenge=chal_ok`
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'chal_ok');
  } finally {
    await closeServer(server);
  }
});

test('Integrations health reports retired embedded signup and central sender mode cleanly', async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as { user?: unknown }).user = {
      id: 1,
      organizationId: 1,
      name: 'Admin',
      email: 'admin@pgmantra.in',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    };
    next();
  });
  const handlers = createPlatformIntegrationsHandlers({
    env: {
      NODE_ENV: 'production',
      META_APP_ID: 'app_123',
      META_EMBEDDED_SIGNUP_CONFIG_ID: 'cfg_123',
      WHATSAPP_TOKEN_ENCRYPTION_KEY: 'too-short',
    } as NodeJS.ProcessEnv,
    loadMetrics: async () => ({
      email: { queuedOrPending: 0, sentOrDelivered: 0, failed: 0, skipped: 0, bounced: 0, complained: 0, suppressed: 0, lastSentAt: null, lastFailedAt: null, lastError: null },
      whatsapp: { connectedOrganizations: 0, queuedOrPending: 0, sentOrDelivered: 0, failed: 0, lastSentAt: null, lastError: null },
      razorpay: { webhookTotal: 0, webhookProcessed: 0, webhookFailed: 0, lastWebhookAt: null, paymentAttemptsTotal: 0, paymentSucceeded: 0, paymentFailed: 0, lastPaymentAt: null },
    }),
  });
  app.get('/health', handlers.health);
  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      whatsapp: {
        centralSenderMode: boolean;
        embeddedSignupDisabled: boolean;
        metaAppSecretConfigured: boolean;
        embeddedSignupConfigured: boolean;
        embeddedSignupPartial: boolean;
        tokenEncryptionConfigured: boolean;
      };
    };
    assert.equal(json.whatsapp.centralSenderMode, true);
    assert.equal(json.whatsapp.embeddedSignupDisabled, true);
    assert.equal(json.whatsapp.metaAppSecretConfigured, false);
    assert.equal(json.whatsapp.embeddedSignupConfigured, false);
    assert.equal(json.whatsapp.embeddedSignupPartial, false);
    assert.equal(json.whatsapp.tokenEncryptionConfigured, true);
  } finally {
    await closeServer(server);
  }
});

test('createTenantSchema supports unified month-wise onboarding with pastDues and currentMonthBilling', () => {
  const validMigration = createTenantSchema.safeParse({
    name: 'Kiran Reddy',
    phone: '9876543210',
    propertyId: 1,
    bedId: 10,
    joiningMonth: '2026-10',
    monthlyRent: 6000,
    securityDeposit: 0,
    currentMonthBilling: { status: 'UNPAID' },
    pastDues: [
      { periodMonth: '2026-11', dueAmount: 1000, originalRentAmount: 6000, note: 'Part unpaid' },
      { periodMonth: '2026-12', dueAmount: 2000, originalRentAmount: 6000 },
    ],
    idempotencyKey: 'test-onboard-valid-1',
  });
  assert.equal(validMigration.success, true);

  const invalidPartial = createTenantSchema.safeParse({
    name: 'Kiran Reddy',
    phone: '9876543210',
    propertyId: 1,
    bedId: 10,
    joiningMonth: '2026-10',
    monthlyRent: 6000,
    securityDeposit: 0,
    currentMonthBilling: { status: 'PARTIAL', dueAmount: 0 },
    idempotencyKey: 'test-onboard-invalid-1',
  });
  assert.equal(invalidPartial.success, false);
});

test('M1: demo lead conversion revokes undelivered invitation and returns 503 on email failure, and retry-invitation recovers cleanly', async () => {
  const { createPlatformDemoLeadsRouter } = await import('./routes/platformDemoLeads.ts');
  const leadState = {
    id: 41,
    hostelName: 'Sri Venkateswara PG',
    contactName: 'Ramesh',
    email: 'owner@example.com',
    phone: '9876543210',
    city: 'Guntur',
    estimatedBedCount: 60,
    contactPreference: 'EMAIL',
    status: 'NEW',
    followUpStatus: 'PENDING',
    followUpAt: null as Date | null,
    internalNotes: '',
    source: 'PUBLIC_DEMO_FORM',
    convertedOrganizationId: null as number | null,
    convertedByUserId: null as number | null,
    convertedAt: null as Date | null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const revokedIds: number[] = [];
  const leadEvents: Array<{ eventType: string; note?: string }> = [];
  let inviteSeq = 100;
  let deliverShouldFail = true;

  const mockDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [leadState],
        }),
      }),
    }),
    update: () => ({
      set: (patch: Partial<typeof leadState>) => ({
        where: async () => {
          Object.assign(leadState, patch);
          return [];
        },
      }),
    }),
    insert: () => ({
      values: async (val: { eventType: string; note?: string }) => {
        leadEvents.push(val);
        return [];
      },
    }),
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      const tx = {
        select: () => ({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => [leadState],
              }),
            }),
          }),
        }),
        update: () => ({
          set: (patch: Partial<typeof leadState>) => ({
            where: async () => {
              Object.assign(leadState, patch);
              return [];
            },
          }),
        }),
        insert: () => ({
          values: async (val: { eventType: string; note?: string }) => {
            leadEvents.push(val);
            return [];
          },
        }),
      };
      return fn(tx);
    },
  };

  const makeInvitationResult = (email: string) => {
    const id = ++inviteSeq;
    return {
      invitation: { id, name: leadState.contactName, email, role: 'OWNER', organizationId: 888 },
      organization: { id: 888, name: leadState.hostelName, slug: 'sri-venkateswara-pg-1234' },
      token: `tok_${id}`,
    };
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as { user?: unknown }).user = {
      id: 1,
      organizationId: 1,
      name: 'Platform Admin',
      email: 'admin@pgmantra.in',
      role: 'ADMIN',
      assignedPropertyIds: [],
    };
    next();
  });
  app.use(
    '/api/platform/demo-leads',
    createPlatformDemoLeadsRouter({
      database: mockDb as never,
      validateEmail: async (raw) => ({
        ok: true,
        normalizedEmail: raw.trim().toLowerCase(),
        domain: 'example.com',
        mxStatus: 'SKIPPED',
      }),
      createInvitationInTx: (async (_tx: unknown, input: { email: string }) =>
        makeInvitationResult(input.email)) as never,
      createInvitationFn: (async (input: { email: string }) =>
        makeInvitationResult(input.email)) as never,
      deliverInvitationFn: async () => {
        if (deliverShouldFail) {
          throw new Error('Invitation email delivery failed.');
        }
        return {};
      },
      revokeInvitationFn: async ({ invitationId }) => {
        revokedIds.push(invitationId);
        return true;
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const convertFailRes = await fetch(`${baseUrl}/api/platform/demo-leads/41/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' }),
    });
    assert.equal(convertFailRes.status, 503);
    const convertFailBody = (await convertFailRes.json()) as {
      code: string;
      leadConverted: boolean;
      retryAllowed: boolean;
      organization: { id: number };
    };
    assert.equal(convertFailBody.code, 'INVITATION_DELIVERY_FAILED');
    assert.equal(convertFailBody.leadConverted, true);
    assert.equal(convertFailBody.retryAllowed, true);
    assert.equal(convertFailBody.organization.id, 888);
    assert.deepEqual(revokedIds, [101]);
    assert.equal(leadEvents.some((e) => e.eventType === 'INVITATION_DELIVERY_FAILED'), true);

    deliverShouldFail = false;
    const retryRes = await fetch(`${baseUrl}/api/platform/demo-leads/41/retry-invitation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'corrected@example.com' }),
    });
    assert.equal(retryRes.status, 202);
    const retryBody = (await retryRes.json()) as {
      invitationDelivery: string;
      organization: { id: number };
    };
    assert.equal(retryBody.invitationDelivery, 'SENT');
    assert.equal(retryBody.organization.id, 888);
    assert.equal(leadState.email, 'corrected@example.com');
    assert.equal(leadEvents.some((e) => e.eventType === 'INVITATION_RETRIED'), true);
  } finally {
    await closeServer(server);
  }
});
