import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server } from 'node:http';
import express from 'express';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'email_templates_test_unused';
process.env.SQL_USER = 'email_templates_test_unused';
process.env.SQL_PASSWORD = 'email_templates_test_unused';

const [
  { emailTemplates },
  { validateEmailForAccountFlow },
  { checkResendDomainHealth },
  { checkWhatsAppPlatformHealth },
  { checkRazorpayApiHealth },
  { createPlatformIntegrationsHandlers },
] = await Promise.all([
  import('./emailTemplates.ts'),
  import('./emailValidation.ts'),
  import('./mailer.ts'),
  import('./whatsappCloudApi.ts'),
  import('./paymentAdapter.ts'),
  import('./routes/platformIntegrations.ts'),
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

test('emailTemplates renders all 22 branded HTML and plain-text templates safely', () => {
  const renderedList = [
    emailTemplates.accountVerificationOtp({ code: '123456', recipientName: 'Ramesh' }),
    emailTemplates.passwordResetOtp({ code: '654321', recipientName: 'Ramesh' }),
    emailTemplates.loginSecurityNotification({ recipientName: 'Ramesh', method: 'GOOGLE', occurredAt: '09/12/2026, 9:30 PM', ipAddress: '127.0.0.1' }),
    emailTemplates.emailChangeVerification({ code: '111222', newEmail: 'new@example.com' }),
    emailTemplates.ownerInvitation({ name: 'Ramesh', organizationName: 'Sri Sai PG', url: 'https://pgmantra.in/accept-invitation#token=abc' }),
    emailTemplates.managerInvitation({ name: 'Suresh', organizationName: 'Sri Sai PG', url: 'https://pgmantra.in/accept-invitation#token=def' }),
    emailTemplates.studentInvitation({ name: 'Anitha', organizationName: 'Sri Sai PG', propertyName: 'Block A', roomLabel: 'Room 101', url: 'https://pgmantra.in/accept-invitation#token=ghi' }),
    emailTemplates.tenantAdmissionConfirmation({ tenantName: 'Anitha', propertyName: 'Block A', roomLabel: '101 / B1', joinDate: '10/12/2026', monthlyRent: '₹6,500' }),
    emailTemplates.tenantWelcomeEmail({ tenantName: 'Anitha', propertyName: 'Block A', portalUrl: 'https://pgmantra.in/login' }),
    emailTemplates.rentPaymentReceipt({ tenantName: 'Anitha', propertyName: 'Block A', invoiceNumber: 'INV-101', receiptNumber: 'RCPT-101', amountPaid: '₹6,500', paidDate: '10/12/2026', paymentMethod: 'UPI' }),
    emailTemplates.rentReminder({ propertyName: 'Block A', invoiceNumber: 'INV-102', amountDue: '₹6,500', dueDate: '05/01/2027', reminderKind: 'BEFORE_DUE', portalUrl: 'https://pgmantra.in/login' }),
    emailTemplates.complaintAcknowledgement({ tenantName: 'Anitha', propertyName: 'Block A', complaintTitle: 'Water heater issue', ticketId: 42 }),
    emailTemplates.complaintStatusUpdate({ tenantName: 'Anitha', propertyName: 'Block A', complaintTitle: 'Water heater issue', status: 'RESOLVED', note: 'Replaced coil.' }),
    emailTemplates.subscriptionPaymentReceipt({ organizationName: 'Sri Sai PG', invoiceNumber: 'SUB-01', amountRupees: '₹250.00', paidDate: '10/12/2026', billingPeriod: '2026-12', billingUrl: 'https://pgmantra.in/dashboard/subscription' }),
    emailTemplates.subscriptionPaymentFailure({ organizationName: 'Sri Sai PG', invoiceNumber: 'SUB-02', amountRupees: '₹250.00', reason: 'Bank declined', billingUrl: 'https://pgmantra.in/dashboard/subscription' }),
    emailTemplates.subscriptionRenewalReminder({ organizationName: 'Sri Sai PG', expiresAt: '31/12/2026', daysLeft: 5, billingUrl: 'https://pgmantra.in/dashboard/subscription' }),
    emailTemplates.subscriptionExpiry({ organizationName: 'Sri Sai PG', expiredAt: '01/01/2027', billingUrl: 'https://pgmantra.in/dashboard/subscription' }),
    emailTemplates.passwordChangeSecurityAlert({ recipientName: 'Ramesh', changedAt: '09/12/2026, 9:45 PM' }),
    emailTemplates.payoutSettingsSecurityAlert({ organizationName: 'Sri Sai PG', changedFields: ['upiId', 'bankAccountNumber'], changedAt: '09/12/2026, 9:50 PM', actorName: 'Ramesh' }),
    emailTemplates.demoRequestConfirmation({ contactName: 'Ramesh', hostelName: 'Sri Sai PG', city: 'Guntur', bedCount: 80 }),
    emailTemplates.adminNewLeadNotification({ hostelName: 'Sri Sai PG', contactName: 'Ramesh', email: 'ramesh@example.com', phone: '9876543210', city: 'Guntur', bedCount: 80, contactPreference: 'WHATSAPP', managementMethod: 'Registers', message: 'Call after 5 PM', adminUrl: 'https://pgmantra.in/platform-admin/leads' }),
    emailTemplates.supportNotification({ subject: 'Support Update', heading: 'Ticket updated', intro: 'Diagnostic test', details: [{ label: 'Status', value: 'OK' }], actionLabel: 'Open', actionUrl: 'https://pgmantra.in/' }),
  ];

  assert.equal(renderedList.length, 22);
  for (const tpl of renderedList) {
    assert.ok(tpl.subject.trim().length > 0);
    assert.ok(tpl.text.trim().length > 0);
    assert.ok(tpl.html.includes('PGMantra'));
    assert.ok(/<!doctype html>/i.test(tpl.html));
    assert.ok(tpl.html.includes('</html>'));
  }

  // Escapes HTML injection and strips unsafe javascript: CTA URLs
  const malicious = emailTemplates.ownerInvitation({
    name: '<script>alert(1)</script>',
    organizationName: '<b>Hostel</b>',
    url: 'javascript:alert(1)',
  });
  assert.equal(malicious.html.includes('<script>'), false);
  assert.equal(malicious.html.includes('&lt;script&gt;'), true);
  assert.equal(malicious.html.includes('javascript:alert(1)'), false);
});

test('validateEmailForAccountFlow enforces syntax, normalization, disposable rejection, MX checks, and timeout fallback', async () => {
  const badSyntax = await validateEmailForAccountFlow('not-an-email');
  assert.equal(badSyntax.ok, false);
  if (!badSyntax.ok) assert.equal(badSyntax.code, 'INVALID_SYNTAX');

  const disposable = await validateEmailForAccountFlow('  TempUser@YOPMAIL.com ');
  assert.equal(disposable.ok, false);
  if (!disposable.ok) assert.equal(disposable.code, 'DISPOSABLE_EMAIL');

  const disposableSubdomain = await validateEmailForAccountFlow('user@mail.mailinator.com');
  assert.equal(disposableSubdomain.ok, false);
  if (!disposableSubdomain.ok) assert.equal(disposableSubdomain.code, 'DISPOSABLE_EMAIL');

  const notFound = await validateEmailForAccountFlow('Owner@MissingDomain.in', {
    resolveMx: async () => {
      const err = new Error('ENOTFOUND') as Error & { code: string };
      err.code = 'ENOTFOUND';
      throw err;
    },
  });
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.equal(notFound.code, 'INVALID_DOMAIN');

  const noData = await validateEmailForAccountFlow('Owner@EmptyMx.in', {
    resolveMx: async () => [],
  });
  assert.equal(noData.ok, false);
  if (!noData.ok) assert.equal(noData.code, 'INVALID_DOMAIN');

  const timedOut = await validateEmailForAccountFlow('Owner@SlowDns.in', {
    timeoutMs: 15,
    resolveMx: () => new Promise(() => {}),
  });
  assert.equal(timedOut.ok, true);
  if (timedOut.ok) {
    assert.equal(timedOut.normalizedEmail, 'owner@slowdns.in');
    assert.equal(timedOut.mxStatus, 'TIMEOUT_SOFT_PASS');
  }

  const valid = await validateEmailForAccountFlow('  Owner@PGMantraHostel.in ', {
    resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.normalizedEmail, 'owner@pgmantrahostel.in');
    assert.equal(valid.mxStatus, 'VERIFIED');
  }

  const skipped = await validateEmailForAccountFlow('owner@example.com', {
    env: { NODE_ENV: 'production', SKIP_EMAIL_MX_CHECK: 'true' } as NodeJS.ProcessEnv,
  });
  assert.equal(skipped.ok, true);
  if (skipped.ok) assert.equal(skipped.mxStatus, 'SKIPPED');
});

test('provider health checkers validate configuration and API reachability without leaking secrets', async () => {
  const resendSecret = 're_live_super_secret_key_value';
  const resendHealth = await checkResendDomainHealth(
    {
      NODE_ENV: 'production',
      RESEND_API_KEY: resendSecret,
      RESEND_FROM_EMAIL: 'noreply@pgmantra.in',
      RESEND_FROM_NAME: 'PGMantra',
    } as NodeJS.ProcessEnv,
    async () =>
      new Response(JSON.stringify({ data: [{ name: 'pgmantra.in', status: 'verified' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  assert.equal(resendHealth.configured, true);
  assert.equal(resendHealth.apiReachable, true);
  assert.equal(resendHealth.domainVerified, true);
  assert.equal(JSON.stringify(resendHealth).includes(resendSecret), false);

  const waToken = 'EAAG_SECRET_TOKEN_VALUE';
  const waHealth = await checkWhatsAppPlatformHealth(
    {
      NODE_ENV: 'production',
      META_APP_ID: '14821182',
      META_APP_SECRET: 'meta_secret_xyz',
      WHATSAPP_PHONE_NUMBER_ID: '1234567890',
      WHATSAPP_ACCESS_TOKEN: waToken,
      WHATSAPP_TEMPLATE_RENT_REMINDER: 'pgmantra_rent_reminder',
    } as NodeJS.ProcessEnv,
    async () =>
      new Response(
        JSON.stringify({
          display_phone_number: '+91 98765 43210',
          verified_name: 'PGMantra',
          quality_rating: 'GREEN',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
  );
  assert.equal(waHealth.configured, true);
  assert.equal(waHealth.apiReachable, true);
  assert.equal(waHealth.verifiedName, 'PGMantra');
  assert.deepEqual(waHealth.configuredTemplates, ['RENT_REMINDER']);
  assert.equal(JSON.stringify(waHealth).includes(waToken), false);

  const rzpSecret = 'rzp_secret_value_123';
  const rzpHealth = await checkRazorpayApiHealth(
    {
      NODE_ENV: 'production',
      RAZORPAY_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_test_12345',
      RAZORPAY_KEY_SECRET: rzpSecret,
      RAZORPAY_WEBHOOK_SECRET: 'wh_rzp_secret',
    } as NodeJS.ProcessEnv,
    async () =>
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  assert.equal(rzpHealth.configured, true);
  assert.equal(rzpHealth.mode, 'TEST');
  assert.equal(rzpHealth.webhookConfigured, true);
  assert.equal(rzpHealth.apiReachable, true);
  assert.equal(JSON.stringify(rzpHealth).includes(rzpSecret), false);
});

test('platform integration health and test dispatch endpoints return honest status and never leak secrets', async () => {
  let probeCalls = 0;
  let emailedTo: string | null = null;
  let waPhone: string | null = null;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as { user?: unknown }).user = {
      id: 1,
      organizationId: 1,
      name: 'Super Admin',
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
      RESEND_API_KEY: 're_test_secret',
      RESEND_FROM_EMAIL: 'noreply@pgmantra.in',
      RESEND_WEBHOOK_SECRET: 'whsec_test',
      RAZORPAY_MODE: 'test',
      RAZORPAY_KEY_ID: 'rzp_test_abc',
      RAZORPAY_KEY_SECRET: 'rzp_sec_abc',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_wh_abc',
      WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION: 'pgmantra_payment_receipt',
    } as NodeJS.ProcessEnv,
    loadMetrics: async () => ({
      email: {
        queuedOrPending: 1,
        sentOrDelivered: 12,
        failed: 2,
        skipped: 1,
        bounced: 1,
        complained: 0,
        suppressed: 1,
        lastSentAt: '2026-12-10T10:00:00.000Z',
        lastFailedAt: '2026-12-10T09:00:00.000Z',
        lastError: 'Mailbox full',
      },
      whatsapp: {
        connectedOrganizations: 3,
        queuedOrPending: 0,
        sentOrDelivered: 8,
        failed: 0,
        lastSentAt: '2026-12-10T10:05:00.000Z',
        lastError: null,
      },
      razorpay: {
        webhookTotal: 5,
        webhookProcessed: 5,
        webhookFailed: 0,
        lastWebhookAt: '2026-12-10T10:10:00.000Z',
        paymentAttemptsTotal: 5,
        paymentSucceeded: 4,
        paymentFailed: 1,
        lastPaymentAt: '2026-12-10T10:11:00.000Z',
      },
    }),
    probeResend: async () => {
      probeCalls += 1;
      return {
        configured: true,
        fromAddress: 'PGMantra <noreply@pgmantra.in>',
        fromDomain: 'pgmantra.in',
        apiReachable: true,
        domainVerified: true,
        domainStatus: 'VERIFIED',
        message: 'Verified',
      };
    },
    probeWhatsApp: async () => {
      probeCalls += 1;
      return {
        configured: true,
        apiReachable: true,
        displayPhoneNumber: '+91 98765 43210',
        verifiedName: 'PGMantra',
        qualityRating: 'GREEN',
        configuredTemplates: ['PAYMENT_CONFIRMATION'],
        message: 'Connected',
      };
    },
    probeRazorpay: async () => {
      probeCalls += 1;
      return {
        configured: true,
        mode: 'TEST',
        webhookConfigured: true,
        apiReachable: true,
        message: 'Reachable',
      };
    },
    rateLimitCheck: async () => true,
    validateEmail: async (email) => ({
      ok: true,
      normalizedEmail: email.trim().toLowerCase(),
      domain: 'gmail.com',
      mxStatus: 'VERIFIED',
    }),
    sendTestEmail: async (input) => {
      emailedTo = input.to;
      return { kind: 'accepted', channel: 'resend', messageId: 're_msg_test_1' };
    },
    sendTestWhatsApp: async (input) => {
      waPhone = input.recipient;
      return { kind: 'accepted', channel: 'whatsapp', messageId: 'wamid.test.1' };
    },
  });

  app.get('/health', handlers.health);
  app.post('/test-email', handlers.testEmail);
  app.post('/test-whatsapp', handlers.testWhatsApp);

  const { server, baseUrl } = await startServer(app);
  try {
    const passiveRes = await fetch(`${baseUrl}/health`);
    assert.equal(passiveRes.status, 200);
    const passiveJson = (await passiveRes.json()) as { liveProbeExecuted: boolean; email: { metrics: { bounced: number } } };
    assert.equal(passiveJson.liveProbeExecuted, false);
    assert.equal(passiveJson.email.metrics.bounced, 1);
    assert.equal(probeCalls, 0);

    const liveRes = await fetch(`${baseUrl}/health?checkProviders=1`);
    assert.equal(liveRes.status, 200);
    const liveBody = await liveRes.text();
    assert.equal(probeCalls, 3);
    assert.equal(liveBody.includes('re_test_secret'), false);
    assert.equal(liveBody.includes('rzp_sec_abc'), false);

    const emailRes = await fetch(`${baseUrl}/test-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toEmail: 'Verify@Gmail.com', note: 'DNS check' }),
    });
    assert.equal(emailRes.status, 200);
    const emailJson = (await emailRes.json()) as { status: string; providerMessageId: string; disclaimer: string };
    assert.equal(emailedTo, 'verify@gmail.com');
    assert.equal(emailJson.status, 'ACCEPTED_BY_PROVIDER');
    assert.equal(emailJson.providerMessageId, 're_msg_test_1');
    assert.match(emailJson.disclaimer, /queueing only/i);

    const waRes = await fetch(`${baseUrl}/test-whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+91 98765 43210' }),
    });
    assert.equal(waRes.status, 200);
    const waJson = (await waRes.json()) as { status: string; providerMessageId: string };
    assert.equal(waPhone, '+91 98765 43210');
    assert.equal(waJson.status, 'ACCEPTED_BY_PROVIDER');
    assert.equal(waJson.providerMessageId, 'wamid.test.1');
  } finally {
    await closeServer(server);
  }
});
