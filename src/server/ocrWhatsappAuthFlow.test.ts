import assert from 'node:assert/strict';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import { MemoryRouter } from 'react-router-dom';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'ocr_whatsapp_auth_test_unused';
process.env.SQL_USER = 'ocr_whatsapp_auth_test_unused';
process.env.SQL_PASSWORD = 'ocr_whatsapp_auth_test_unused';
process.env.SESSION_SECRET = 'ocr-whatsapp-auth-test-secret-0123456789';

const [
  schema,
  { extractAmountFromOcrText, extractUtrFromOcrText },
  { canLinkTenantAccount },
  { classifyGoogleSessionExchangeError, normalizeLoginIdentifier, normalizePhone10 },
  { tenantUpiSubmissionSchema, updateSettingsSchema },
  { buildWhatsAppTemplateRequest },
  { createNotificationProviders },
  { createTenantPortalRouter },
  { createAuthRouter },
  { createAccountRouter },
  { createMemoryOtpGuardStore },
  { hashPassword },
  { AcceptInvitationPage },
  { PublicReceiptConfirmPage },
  { TenantPaymentsTab },
  { AuthContext },
] = await Promise.all([
  import('../db/schema.ts'),
  import('../lib/upiOcr.ts'),
  import('../lib/invitationPolicy.ts'),
  import('../lib/authRoles.ts'),
  import('../lib/validation.ts'),
  import('./whatsappCloudApi.ts'),
  import('./notificationProviders.ts'),
  import('./routes/tenantPortal.ts'),
  import('./routes/auth.ts'),
  import('./routes/account.ts'),
  import('./otpGuard.ts'),
  import('../lib/security.ts'),
  import('../pages/AcceptInvitationPage.tsx'),
  import('../pages/PublicReceiptConfirmPage.tsx'),
  import('../pages/tenant/TenantPaymentsTab.tsx'),
  import('../context/AuthContext.tsx'),
]);

function makeQueryChain(rows: any[]) {
  const chain: any = {
    from: () => chain,
    where: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    orderBy: () => chain,
    for: () => chain,
    limit: () => Promise.resolve(rows),
    then: (resolve: (v: any) => void, reject?: (e: any) => void) => Promise.resolve(rows).then(resolve, reject),
  };
  return chain;
}

async function withServer(app: express.Express, run: (baseUrl: string) => Promise<void>) {
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bad address');
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

test('Scenario 1a: OCR parses ₹80 and UTR cleanly and POST /api/tenant/payments hard-blocks HIGH confidence mismatch', async () => {
  const sampleOcr = 'Paid to Sri Sai Boys Hostel\n₹80.00\nCompleted\nUPI Ref No: 402918273645\n+91 9876543210';
  const utrRes = extractUtrFromOcrText(sampleOcr);
  const amtRes = extractAmountFromOcrText(sampleOcr);
  assert.equal(utrRes.utr, '402918273645');
  assert.equal(amtRes.amount, 80);
  assert.equal(amtRes.confidence, 'HIGH');

  assert.equal(
    tenantUpiSubmissionSchema.safeParse({
      invoiceId: 10,
      amount: 3000,
      reference: '402918273645',
      ocrExtractedAmount: 80,
      ocrConfidence: 'HIGH',
      idempotencyKey: 'key-12345678',
    }).success,
    true
  );

  let insertedValues: any = null;
  const mockDb: any = {
    select: () =>
      makeQueryChain([
        {
          id: 50,
          organizationId: 1,
          propertyId: 7,
          userId: 9,
          status: 'ACTIVE',
          name: 'Rahul',
        },
      ]),
    transaction: async (cb: any) => {
      const queue = [
        [], // dupByKey
        [{ id: 101, organizationId: 1, propertyId: 7, tenantId: 50, amount: 6000 }], // invoice
        [], // invPayments
        [], // findOrgPaymentConflict reference
        [], // findOrgPaymentConflict screenshot
      ];
      return cb({
        execute: async () => {},
        select: () => makeQueryChain(queue.shift() ?? []),
        insert: () => ({
          values: (vals: any) => {
            insertedValues = vals;
            return { returning: async () => [{ id: 888, ...vals }] };
          },
        }),
      });
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/tenant',
    createTenantPortalRouter({
      db: mockDb,
      authenticate: (req: any, _res, next) => {
        req.user = {
          id: 9,
          organizationId: 1,
          name: 'Rahul',
          email: null,
          phone: '9876543210',
          role: 'TENANT',
          assignedPropertyIds: [7],
        };
        next();
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    // HIGH confidence ₹80 vs ₹3,000 -> 400 AMOUNT_MISMATCH
    const blocked = await fetch(`${baseUrl}/api/tenant/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 101,
        amount: 3000,
        reference: '402918273645',
        ocrExtractedAmount: 80,
        ocrConfidence: 'HIGH',
        idempotencyKey: 'key-mismatch-high-1',
      }),
    });
    assert.equal(blocked.status, 400);
    const blockedJson = (await blocked.json()) as any;
    assert.equal(blockedJson.code, 'AMOUNT_MISMATCH');
    assert.match(blockedJson.error, /₹80.*₹3000/);

    // MEDIUM and LOW confidence mismatches are also hard-blocked (cannot pay ₹3000 with a ₹80 screenshot)
    for (const conf of ['MEDIUM', 'LOW'] as const) {
      const blockedMismatch = await fetch(`${baseUrl}/api/tenant/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceId: 101,
          amount: 3000,
          reference: '402918273645',
          ocrExtractedAmount: 80,
          ocrConfidence: conf,
          idempotencyKey: `key-mismatch-${conf.toLowerCase()}-1`,
        }),
      });
      assert.equal(blockedMismatch.status, 400);
      const mismatchJson = (await blockedMismatch.json()) as any;
      assert.equal(mismatchJson.code, 'AMOUNT_MISMATCH');
    }

    // Unreadable screenshot (ocrConfidence: NONE) is allowed for manual owner review with amountMismatchFlag = true
    const manualReview = await fetch(`${baseUrl}/api/tenant/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 101,
        amount: 3000,
        reference: '402918273645',
        screenshotUrl: 'https://cdn.example.com/receipt.jpg',
        ocrExtractedAmount: null,
        ocrConfidence: 'NONE',
        idempotencyKey: 'key-unreadable-shot-1',
      }),
    });
    assert.equal(manualReview.status, 201);
    assert.equal(insertedValues.amountMismatchFlag, true);
    assert.equal(insertedValues.ocrExtractedAmount, null);
    assert.equal(insertedValues.ocrConfidence, 'NONE');
  });
});

test('Scenario 2: Settings invite channel, WhatsApp TENANT_INVITATION template, and policy support WhatsApp-only invites', async () => {
  assert.equal(
    updateSettingsSchema.safeParse({
      name: 'Sri Sai Hostel',
      brandColor: '#0F766E',
      upiId: 'srisai@okaxis',
      upiPayeeName: 'Sri Sai Hostel',
      billingDayDefault: 1,
      dueDaysAfterInvoice: 5,
      lateFeePerDay: 0,
      graceDays: 3,
      noticePeriodDays: 30,
      phone: '9876543210',
      email: 'owner@srisai.in',
      defaultTenantInviteChannel: 'WHATSAPP',
    }).success,
    true
  );

  // Token-based WhatsApp linking works without email when phone matches; raw PHONE_MATCH stays rejected
  assert.equal(
    canLinkTenantAccount({
      invitationRole: 'TENANT',
      invitationOrganizationId: 1,
      invitationTenantId: 50,
      tenantOrganizationId: 1,
      tenantId: 50,
      tenantEmail: null,
      invitationEmail: null,
      tenantPhone: '+91 98765 43210',
      invitationPhone: '9876543210',
      emailOwnershipVerified: true,
      proofMethod: 'INVITATION_WHATSAPP',
    }),
    true
  );
  assert.equal(
    canLinkTenantAccount({
      invitationRole: 'TENANT',
      invitationOrganizationId: 1,
      invitationTenantId: 50,
      tenantOrganizationId: 1,
      tenantId: 50,
      tenantEmail: null,
      invitationEmail: null,
      tenantPhone: '9876543210',
      invitationPhone: '9876543210',
      emailOwnershipVerified: true,
      proofMethod: 'PHONE_MATCH',
    }),
    false
  );

  const reqPayload = buildWhatsAppTemplateRequest(
    {
      type: 'TENANT_INVITATION',
      recipient: '9876543210',
      propertyName: 'Sri Sai Hostel',
      tenantName: 'Rahul',
      roomLabel: 'Room 101 · Bed 1',
      invitationUrl: 'https://pgmantra.in/accept-invitation#token=abc',
      token: 'abc',
    },
    'tenant_portal_invite',
    'en',
    '91'
  );
  assert.ok(reqPayload);
  assert.equal(reqPayload.to, '919876543210');
  assert.equal(reqPayload.template.name, 'tenant_portal_invite');
  assert.deepEqual(
    reqPayload.template.components?.[0]?.parameters.map((p) => p.text),
    ['Rahul', 'Sri Sai Hostel', 'Room 101 · Bed 1']
  );
  assert.deepEqual(reqPayload.template.components?.[1], {
    type: 'button',
    sub_type: 'url',
    index: '0',
    parameters: [{ type: 'text', text: 'abc' }],
  });

  const payVerifyPayload = buildWhatsAppTemplateRequest(
    {
      type: 'PAYMENT_CONFIRMATION',
      recipient: '9876543210',
      propertyName: 'Sri Sai Hostel',
      tenantName: 'Rahul',
      amountPaid: 6000,
      paymentMethod: 'CASH',
      periodLabel: 'Jan 2027',
      remainingBalance: 0,
      paidDate: '2027-01-02',
      receiptNumber: 'RCPT-10',
      confirmationToken: 'pay-tok-999',
    },
    'payment_confirmation_verify',
    'en',
    '91'
  );
  assert.ok(payVerifyPayload);
  assert.equal(payVerifyPayload.template.name, 'payment_confirmation_verify');
  assert.deepEqual(
    payVerifyPayload.template.components?.[0]?.parameters.map((p) => p.text),
    ['Rahul', 'Sri Sai Hostel', '6000', 'CASH', 'Jan 2027', '0']
  );
  assert.deepEqual(payVerifyPayload.template.components?.[1], {
    type: 'button',
    sub_type: 'url',
    index: '0',
    parameters: [{ type: 'text', text: 'pay-tok-999' }],
  });

  const calls: any[] = [];
  const providers = createNotificationProviders(undefined, async (input) => {
    calls.push(input);
    return { kind: 'accepted', channel: 'whatsapp', messageId: 'wamid-invite-1' };
  });
  const waRes = await providers.whatsapp({
    outboxId: 1,
    organizationId: 1,
    notificationType: 'TENANT_INVITATION',
    idempotencyKey: 'invite-1',
    recipient: '9876543210',
    propertyName: 'Sri Sai Hostel',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: {
      propertyName: 'Sri Sai Hostel',
      tenantName: 'Rahul',
      roomLabel: 'Room 101 · Bed 1',
      invitationUrl: 'https://pgmantra.in/accept-invitation#token=abc',
      invitationToken: 'abc',
    },
  });
  assert.equal(waRes.kind, 'accepted');
  assert.equal(calls[0]?.type, 'TENANT_INVITATION');
  assert.equal(calls[0]?.token, 'abc');

  await providers.whatsapp({
    outboxId: 2,
    organizationId: 1,
    notificationType: 'PAYMENT_RECEIPT',
    idempotencyKey: 'pay-1',
    recipient: '9876543210',
    propertyName: 'Sri Sai Hostel',
    invoiceNumber: 'PGD/2026-27/001',
    amountDue: 6000,
    dueDate: '2027-01-05',
    reminderKind: 'BEFORE_DUE',
    payloadJson: {
      tenantName: 'Rahul',
      propertyName: 'Sri Sai Hostel',
      amountPaid: 6000,
      paymentMethod: 'CASH',
      periodLabel: 'Jan 2027',
      remainingBalance: 0,
      paidDate: '2027-01-02',
      receiptNumber: 'RCPT-10',
      confirmationToken: 'pay-tok-999',
    },
  });
  assert.equal(calls[1]?.type, 'PAYMENT_CONFIRMATION');
  assert.equal(calls[1]?.confirmationToken, 'pay-tok-999');
  assert.equal(calls[1]?.periodLabel, 'Jan 2027');
});

test('Scenario 3: Phone normalization & phone-only tenant login work cleanly even with email verification enabled', async () => {
  assert.equal(normalizePhone10('+91 98765 43210'), '9876543210');
  assert.equal(normalizePhone10('09876543210'), '9876543210');
  assert.deepEqual(normalizeLoginIdentifier('+91 98765-43210'), {
    identifier: '+91 98765-43210',
    normalizedPhone: '9876543210',
  });

  const passwordHash = hashPassword('SecureHostelPass123!');
  const phoneOnlyTenant = {
    id: 77,
    uid: null,
    organizationId: 1,
    name: 'Phone Only Tenant',
    email: null as any,
    phone: '9876543210',
    photoUrl: null,
    passwordHash,
    role: 'TENANT' as const,
    assignedPropertyIds: [7],
    isActive: true,
    emailVerified: false,
    phoneVerified: true,
    tokenVersion: 1,
    lastLoginAt: null,
    notificationPrefs: {
      hostelNotices: true,
      rentReminders: true,
      complaintUpdates: true,
      securityAlerts: true,
    },
    pendingEmail: null,
    pendingEmailCodeHash: null,
    pendingEmailExpiresAt: null,
    pendingEmailFailedAttempts: 0,
    pendingEmailLockedUntil: null,
    pendingPhone: null,
    pendingPhoneCodeHash: null,
    pendingPhoneExpiresAt: null,
    pendingPhoneFailedAttempts: 0,
    pendingPhoneLockedUntil: null,
    otpCodeHash: null,
    otpExpiresAt: null,
    otpFailedAttempts: 0,
    otpLockedUntil: null,
    resetTokenHash: null,
    resetTokenExpiresAt: null,
    resetFailedAttempts: 0,
    resetLockedUntil: null,
    deleteAccountCodeHash: null,
    deleteAccountExpiresAt: null,
    deleteAccountFailedAttempts: 0,
    deleteAccountLockedUntil: null,
    emailVerificationTokenHash: null,
    emailVerificationExpiresAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const guardStore = createMemoryOtpGuardStore([phoneOnlyTenant as any]);
  const authRouter = createAuthRouter({
    otpGuard: guardStore,
    env: {
      NODE_ENV: 'test',
      AUTH_EMAIL_VERIFICATION_ENABLED: 'true',
      AUTH_EMAIL_PASSWORD_RESET_ENABLED: 'true',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      PGDESK_RESET_OTP_HMAC_KEY: 'test-otp-hmac-secret-0123456789abcdef',
    },
    ensureReady: async () => {},
    isEmailConfigured: () => true,
    findLoginCandidates: async (_identifier, normalizedPhone) =>
      normalizedPhone === '9876543210' ? [phoneOnlyTenant] : [],
    loadOrganization: async (orgId) =>
      ({
        id: orgId,
        name: 'Sri Sai Boys Hostel',
        slug: 'sri-sai-hostel',
      }) as any,
    markUserLogin: async () => {},
    issueSession: async () => ({ token: 'tok-phone-only', cookieOnly: false, sessionId: 'sid-1' }),
  });

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);

  await withServer(app, async (baseUrl) => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '+91 98765 43210', password: 'SecureHostelPass123!' }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as any;
    assert.equal(loginJson.user.role, 'TENANT');
    assert.equal(loginJson.user.phone, '9876543210');

    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '+91 98765 43210' }),
    });
    assert.equal(forgotRes.status, 400);
    const forgotJson = (await forgotRes.json()) as any;
    assert.equal(forgotJson.code, 'PHONE_ONLY_RESET_HELP');
  });
});

test('Scenario 4: POST /api/account/link-google, smarter Google error mapping, and AcceptInvitation Continue with Google UI', async () => {
  const errPending = classifyGoogleSessionExchangeError({
    status: 403,
    data: { code: 'INVITATION_PENDING' },
  });
  assert.equal(errPending.code, 'INVITATION_PENDING');
  assert.match(errPending.message, /pending invite/i);

  const errMissing = classifyGoogleSessionExchangeError({
    status: 403,
    data: { code: 'ACCOUNT_NOT_FOUND' },
  });
  assert.equal(errMissing.code, 'ACCOUNT_NOT_FOUND');
  assert.match(errMissing.message, /Account Settings/i);

  let updatedUserValues: any = null;
  let updatedTenantValues: any = null;
  const mockDb: any = {
    transaction: async (cb: any) => {
      const queue = [
        [{ id: 77, organizationId: 1, uid: null, email: null, emailVerified: false, role: 'TENANT', isActive: true }],
        [], // uidConflict
        [], // emailConflict
      ];
      return cb({
        select: () => makeQueryChain(queue.shift() ?? []),
        update: (table: any) => ({
          set: (vals: any) => {
            if (table === schema.users) updatedUserValues = vals;
            if (table === schema.tenants) updatedTenantValues = vals;
            return {
              where: () => ({
                returning: async () => [{ id: 77, email: vals.email, ...vals }],
              }),
            };
          },
        }),
      });
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/account',
    createAccountRouter({
      database: mockDb,
      otpGuard: createMemoryOtpGuardStore([{ id: 77, email: 'placeholder@local', phone: '9876543210' }]),
      authMiddleware: (req: any, _res, next) => {
        req.user = {
          id: 77,
          organizationId: 1,
          name: 'Phone Only Tenant',
          email: null,
          phone: '9876543210',
          role: 'TENANT',
          assignedPropertyIds: [7],
        };
        next();
      },
      verifyFirebaseToken: async () => ({
        uid: 'google-uid-77',
        email: 'rahul.gmail@gmail.com',
        email_verified: true,
      }),
      recordAudit: async () => {},
    })
  );

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/account/link-google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firebaseIdToken: 'firebase-id-token-sample-1234567890' }),
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as any;
    assert.equal(json.hasGoogleAuth, true);
    assert.equal(json.email, 'rahul.gmail@gmail.com');
    assert.equal(updatedUserValues.uid, 'google-uid-77');
    assert.equal(updatedUserValues.email, 'rahul.gmail@gmail.com');
    assert.equal(updatedTenantValues.email, 'rahul.gmail@gmail.com');
  });

  const acceptHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/accept-invitation#token=' + 'a'.repeat(43)] },
      React.createElement(
        AuthContext.Provider,
        {
          value: {
            user: null,
            organization: null,
            demoModeEnabled: false,
            googleAuthEnabled: true,
            authPolicy: {
              emailVerificationEnabled: false,
              smsOtpEnabled: false,
              passwordResetEmailEnabled: false,
              forgotPasswordMessage: '',
            },
            loading: false,
            darkMode: false,
            toggleDarkMode: () => {},
            refreshSession: async () => null,
            applySessionToken: () => {},
            loginWithCredentials: async () => {
              throw new Error('unused');
            },
            acceptInvitation: async () => {
              throw new Error('unused');
            },
            acceptInvitationWithGoogle: async () => {
              throw new Error('unused');
            },
            verifyTenantOtp: async () => {
              throw new Error('unused');
            },
            forgotPassword: async () => ({ ok: true, message: '' }),
            resetPassword: async () => ({ ok: true, message: '' }),
            loginDemo: async () => {
              throw new Error('unused');
            },
            loginWithGoogle: async () => null,
            logout: async () => {},
            logoutAll: async () => {},
          },
        },
        React.createElement(AcceptInvitationPage, {
          initialPreview: {
            valid: true,
            status: 'PENDING',
            role: 'TENANT',
            name: 'Rahul Sharma',
            email: null,
            phone: '9876543210',
            deliveryChannel: 'WHATSAPP',
            organizationName: 'Sri Sai Boys Hostel',
            expiresAt: '2027-01-03T00:00:00.000Z',
          },
        })
      )
    )
  );
  assert.match(acceptHtml, /Continue with Google/);
  assert.match(acceptHtml, /Email Address \(Optional/);

  const acceptQueryHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: [`/accept-invitation?token=${'b'.repeat(43)}`] },
      React.createElement(AcceptInvitationPage)
    )
  );
  assert.match(acceptQueryHtml, /Checking invitation link/);

  const receiptQueryHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/receipt-confirm?token=confirm-tok-123'] },
      React.createElement(PublicReceiptConfirmPage)
    )
  );
  assert.match(receiptQueryHtml, /Loading receipt details/);

  const receiptHashHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/receipt-confirm#token=confirm-tok-456'] },
      React.createElement(PublicReceiptConfirmPage)
    )
  );
  assert.match(receiptHashHtml, /Loading receipt details/);

  assert.equal(typeof TenantPaymentsTab, 'function');
});
