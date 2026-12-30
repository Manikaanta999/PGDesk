import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import type { AuthRequest } from '../middleware/auth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'audit_offline_test_unused';
process.env.SQL_USER = 'audit_offline_test_unused';
process.env.SQL_PASSWORD = 'audit_offline_test_unused';

const [
  { AUDIT_METADATA_ALLOWLIST, logAudit, recordAuditTx, redactAuditLogForRead, sanitizeAuditMetadata },
  { createGetSettingsHandler, createPatchSettingsHandler },
  { createPlatformAuditHandler },
  { createRecordPaymentHandler, createReviewPaymentHandler, createReversePaymentHandler },
] = await Promise.all([
  import('./audit.ts'),
  import('./routes/operations.ts'),
  import('./routes/platformBusiness.ts'),
  import('./routes/billing.ts'),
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

test('sanitizeAuditMetadata strips PII keys, scrubs embedded PII strings, and preserves boolean consent and financial amounts', () => {
  const sanitized = sanitizeAuditMetadata({
    email: 'leak@example.com',
    newEmail: 'new@example.com',
    targetEmail: 'target@example.com',
    replacementEmail: 'rep@example.com',
    ownerEmail: 'owner@example.com',
    phone: '9876543210',
    newPhone: '+91 98765 43210',
    mobile: '9988776655',
    address: '123 MG Road',
    upiId: 'owner@okicici',
    gstin: '29ABCDE1234F1Z5',
    pan: 'ABCDE1234F',
    aadhaar: '2345-6789-0123',
    bankDetails: 'HDFC 1234',
    accountNumber: '123456789012',
    ifsc: 'HDFC0000123',
    reference: 'UTR9876543210',
    storageKey: 'org/1/kyc/aadhaar.pdf',
    fileName: 'aadhaar.pdf',
    name: 'Resident Name',
    ownerName: 'Owner Name',
    amount: 12000,
    amountDelta: -500,
    targetAmount: 11500,
    amountPaise: 50000n,
    reason: 'Contact owner@okicici or alice@example.com at +91 98765 43210 PAN ABCDE1234F GSTIN 29ABCDE1234F1Z5 Aadhaar 2345 6789 0123',
  });

  for (const forbiddenKey of [
    'email',
    'newEmail',
    'targetEmail',
    'replacementEmail',
    'ownerEmail',
    'phone',
    'newPhone',
    'mobile',
    'address',
    'upiId',
    'gstin',
    'pan',
    'aadhaar',
    'bankDetails',
    'accountNumber',
    'ifsc',
    'reference',
    'storageKey',
    'fileName',
    'name',
    'ownerName',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(sanitized, forbiddenKey), false, `${forbiddenKey} must be omitted`);
  }

  assert.equal(sanitized.amount, 12000);
  assert.equal(sanitized.amountDelta, -500);
  assert.equal(sanitized.targetAmount, 11500);
  assert.equal(sanitized.amountPaise, '50000');

  const reason = String(sanitized.reason);
  assert.doesNotMatch(reason, /owner@okicici|alice@example\.com|98765|ABCDE1234F|29ABCDE1234F1Z5|2345 6789 0123/);
  assert.match(reason, /\[REDACTED_UPI\]/);
  assert.match(reason, /\[REDACTED_EMAIL\]/);
  assert.match(reason, /\[REDACTED_PHONE\]/);
  assert.match(reason, /\[REDACTED_PAN\]/);
  assert.match(reason, /\[REDACTED_GSTIN\]/);
  assert.match(reason, /\[REDACTED_AADHAAR\]/);

  const consent = sanitizeAuditMetadata(
    { email: true, whatsapp: false, extraSecret: 'drop-me' },
    { action: 'RENT_REMINDER_CONSENT_UPDATED' }
  );
  assert.deepEqual(consent, { email: true, whatsapp: false });
});

test('sanitizeAuditMetadata enforces AUDIT_METADATA_ALLOWLIST when action is provided and preserves TENANT_ONBOARDED idempotencyKey/invoiceId', () => {
  assert.ok(AUDIT_METADATA_ALLOWLIST.TENANT_ONBOARDED);

  const onboarded = sanitizeAuditMetadata(
    {
      name: 'Sensitive Name',
      bedId: 12,
      bedLabel: '101-A',
      invoiceId: 44,
      invoiceStatus: 'UNPAID',
      initialPaidAmount: 0,
      idempotencyKey: 'admit-key-001',
      unexpectedField: 'must-be-dropped',
    },
    { action: 'TENANT_ONBOARDED' }
  );
  assert.deepEqual(onboarded, {
    bedId: 12,
    bedLabel: '101-A',
    invoiceId: 44,
    invoiceStatus: 'UNPAID',
    initialPaidAmount: 0,
    idempotencyKey: 'admit-key-001',
  });

  const unknownAction = sanitizeAuditMetadata(
    { anyField: 'should-not-leak', amount: 100 },
    { action: 'UNLISTED_CUSTOM_ACTION' }
  );
  assert.deepEqual(unknownAction, {});
});

test('recordAuditTx enforces action allowlist and PII scrubbing before insert', async () => {
  const insertedRows: Array<Record<string, unknown>> = [];
  await recordAuditTx(
    {
      insert: () => ({
        values: async (row) => {
          insertedRows.push(row as Record<string, unknown>);
        },
      }),
    },
    {
      organizationId: 1,
      actorUserId: 2,
      actorName: 'Admin',
      actorRole: 'ADMIN',
      action: 'OWNER_ACCOUNT_DEACTIVATED',
      entityType: 'USER',
      entityId: 9,
      metadata: {
        ownerName: 'Leak Owner',
        reason: 'Requested by owner@example.com on 9876543210',
        revokedSessions: 2,
        extraKey: 'dropped',
      },
    }
  );

  assert.equal(insertedRows.length, 1);
  assert.deepEqual(insertedRows[0].metadata, {
    reason: 'Requested by [REDACTED_EMAIL] on [REDACTED_PHONE]',
    revokedSessions: 2,
  });
  assert.equal(typeof logAudit, 'function');
});

test('GET /api/settings and GET /api/platform/business/audit redact legacy metadata PII on read while preserving actorName and action fields', async () => {
  const createdAt = new Date('2026-12-01T10:00:00.000Z');
  const app = express();
  app.use(express.json());

  const injectUser =
    (role: 'OWNER' | 'ADMIN'): express.RequestHandler =>
    (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 1,
        organizationId: 10,
        name: 'Audit Viewer',
        email: 'viewer@example.com',
        phone: null,
        role,
        assignedPropertyIds: [],
      };
      next();
    };

  app.get(
    '/api/settings',
    injectUser('OWNER'),
    createGetSettingsHandler({
      loadOrganization: async () =>
        ({
          id: 10,
          name: 'Sunrise PG',
          planTier: 'STARTER',
          subscriptionStatus: 'TRIALING',
        }) as never,
      loadStaff: async () => [],
      loadProperties: async () => [],
      loadCounts: async () => ({ propertiesCount: 1, bedsCount: 10 }),
      loadAuditLogs: async () => [
        {
          id: 501,
          actorName: 'Rajesh Sharma',
          actorRole: 'OWNER',
          action: 'UPI_PAYMENT_APPROVED',
          entityType: 'PAYMENT',
          entityId: '99',
          metadata: {
            invoiceId: 88,
            amount: 12000,
            method: 'UPI',
            hasReference: true,
            reference: 'UTR1234567890',
            email: 'legacy@example.com',
          },
          createdAt,
        },
        {
          id: 502,
          actorName: 'System',
          actorRole: 'SYSTEM',
          action: 'TENANT_ONBOARDED',
          entityType: 'TENANT',
          entityId: '77',
          metadata: {
            name: 'Legacy Resident Name',
            bedId: 5,
            bedLabel: '101-A',
            invoiceId: 11,
            invoiceStatus: 'UNPAID',
            initialPaidAmount: 0,
            idempotencyKey: 'legacy-admit-key',
          },
          createdAt,
        },
      ],
    })
  );

  app.get(
    '/api/platform/business/audit',
    injectUser('ADMIN'),
    createPlatformAuditHandler({
      queryAudit: async () => ({
        total: 1,
        rows: [
          {
            id: 601,
            organizationId: 10,
            organizationName: 'Sunrise PG',
            actorUserId: 1,
            actorName: 'Platform Admin',
            actorRole: 'ADMIN',
            action: 'ORGANIZATION_DETAILS_UPDATED',
            entityType: 'ORGANIZATION',
            entityId: '10',
            metadata: {
              changedFields: ['phone'],
              before: { name: 'Sunrise PG', email: 'leak@example.com', phone: '9876543210' },
              after: { name: 'Sunrise PG', email: 'leak2@example.com', phone: '9876543211' },
            },
            createdAt,
          },
        ],
      }),
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const settingsRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(settingsRes.status, 200);
    const settingsBody = (await settingsRes.json()) as {
      auditLogs: Array<{ id: number; actorName: string; metadata: Record<string, unknown> }>;
    };
    assert.equal(settingsBody.auditLogs.length, 2);
    assert.equal(settingsBody.auditLogs[0].actorName, 'Rajesh Sharma');
    assert.deepEqual(settingsBody.auditLogs[0].metadata, {
      invoiceId: 88,
      amount: 12000,
      method: 'UPI',
      hasReference: true,
    });
    assert.deepEqual(settingsBody.auditLogs[1].metadata, {
      bedId: 5,
      bedLabel: '101-A',
      invoiceId: 11,
      invoiceStatus: 'UNPAID',
      initialPaidAmount: 0,
      idempotencyKey: 'legacy-admit-key',
    });

    const platformRes = await fetch(`${baseUrl}/api/platform/business/audit`);
    assert.equal(platformRes.status, 200);
    const platformBody = (await platformRes.json()) as {
      events: Array<{ actorName: string; metadata: Record<string, unknown> }>;
    };
    assert.equal(platformBody.events.length, 1);
    assert.equal(platformBody.events[0].actorName, 'Platform Admin');
    assert.deepEqual(platformBody.events[0].metadata, { changedFields: ['phone'] });

    const redacted = redactAuditLogForRead({
      id: 1,
      action: 'ORG_SETTINGS_UPDATED',
      metadata: {
        upiId: 'secret@okicici',
        gstin: '29ABCDE1234F1Z5',
        upiUpdated: true,
        gstinUpdated: false,
        lateFeePerDay: 50,
        gstRatePct: 12,
      },
    });
    assert.deepEqual(redacted.metadata, {
      upiUpdated: true,
      gstinUpdated: false,
      lateFeePerDay: 50,
      gstRatePct: 12,
    });
  } finally {
    await closeServer(server);
  }
});

test('PATCH /api/settings emits boolean upiUpdated/gstinUpdated without raw UPI ID or GSTIN', async () => {
  const auditCalls: Array<{ action: string; metadata?: Record<string, unknown> }> = [];
  const app = express();
  app.use(express.json());
  app.patch(
    '/api/settings',
    (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 1,
        organizationId: 10,
        name: 'Owner',
        email: 'owner@example.com',
        phone: '9876543210',
        role: 'OWNER',
        assignedPropertyIds: [],
      };
      next();
    },
    createPatchSettingsHandler({
      updateOrganization: async (_orgId, values) => ({ id: 10, ...values }) as never,
      recordAudit: async (params) => {
        auditCalls.push({ action: params.action, metadata: params.metadata });
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sunrise PG',
        brandColor: '#0F766E',
        upiId: 'sunrise@okicici',
        upiPayeeName: 'Sunrise PG',
        gstin: '29ABCDE1234F1Z5',
        gstRatePct: 12,
        billingDayDefault: 1,
        dueDaysAfterInvoice: 5,
        lateFeePerDay: 100,
        graceDays: 3,
        noticePeriodDays: 30,
        phone: '9876543210',
        email: 'owner@example.com',
        address: '123 Indiranagar, Bengaluru',
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(auditCalls.length, 1);
    assert.deepEqual(auditCalls[0], {
      action: 'ORG_SETTINGS_UPDATED',
      metadata: {
        upiUpdated: true,
        gstinUpdated: true,
        lateFeePerDay: 100,
        gstRatePct: 12,
      },
    });
  } finally {
    await closeServer(server);
  }
});

test('billing payment mutations write audits inside db.transaction, roll back on audit failure, and never leak UTR references', async () => {
  let committedState = {
    payments: [
      {
        id: 70,
        organizationId: 10,
        invoiceId: 100,
        tenantId: 50,
        amount: 5000,
        method: 'UPI',
        reference: 'UTR-SENSITIVE-998877',
        approvalStatus: 'PENDING_APPROVAL',
        source: 'TENANT',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
      },
      {
        id: 71,
        organizationId: 10,
        invoiceId: 100,
        tenantId: 50,
        amount: 3000,
        method: 'CASH',
        reference: 'CASH-1',
        approvalStatus: 'APPROVED',
        source: 'OWNER',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
      },
    ],
    invoicePaidAmount: 3000,
    invoiceAmount: 10000,
    reversals: [] as Array<Record<string, unknown>>,
    audits: [] as Array<Record<string, unknown>>,
  };
  let failAudit = false;

  const makeTxDb = () => ({
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      const staged = {
        payments: committedState.payments.map((p) => ({ ...p })),
        invoicePaidAmount: committedState.invoicePaidAmount,
        invoiceAmount: committedState.invoiceAmount,
        reversals: [...committedState.reversals],
        audits: [...committedState.audits],
      };

      const fakeTx = {
        _audits: staged.audits,
        select(cols?: Record<string, unknown>) {
          return {
            from(table: unknown) {
              let hasLimit = false;
              let hasForUpdate = false;
              const chain = {
                where() {
                  return chain;
                },
                for() {
                  hasForUpdate = true;
                  return chain;
                },
                limit() {
                  hasLimit = true;
                  return chain;
                },
                then(resolve: (rows: unknown[]) => void) {
                  const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
                  if (tableName === 'invoices') {
                    resolve([
                      {
                        id: 100,
                        organizationId: 10,
                        propertyId: 1,
                        tenantId: 50,
                        amount: staged.invoiceAmount,
                        paidAmount: staged.invoicePaidAmount,
                        dueDate: '2026-12-10',
                      },
                    ]);
                    return;
                  }
                  if (tableName === 'tenants') {
                    resolve([{ id: 50, organizationId: 10, propertyId: 1, deletedAt: null }]);
                    return;
                  }
                  if (tableName === 'payment_reversals') {
                    resolve(staged.reversals);
                    return;
                  }
                  if (tableName === 'payments') {
                    // dupByKey check uses limit(1) without for('update')
                    if ((cols && 'id' in cols) || (hasLimit && !hasForUpdate)) {
                      resolve([]);
                      return;
                    }
                    // review/reverse lock query uses for('update').limit(1)
                    if (hasLimit && hasForUpdate) {
                      resolve(staged.payments.slice(0, 1));
                      return;
                    }
                    // invoicePayments list query has no limit
                    resolve(staged.payments);
                    return;
                  }
                  resolve([]);
                },
              };
              return chain;
            },
          };
        },
        insert(table: unknown) {
          return {
            values(val: Record<string, unknown>) {
              const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
              if (tableName === 'payments') {
                const inserted = {
                  id: 90 + staged.payments.length,
                  createdAt: new Date(),
                  ...val,
                };
                staged.payments.push(inserted as never);
                return {
                  returning: async () => [inserted],
                };
              }
              if (tableName === 'payment_reversals') {
                staged.reversals.push(val);
                return Promise.resolve([val]);
              }
              return Promise.resolve([]);
            },
          };
        },
        update(table: unknown) {
          return {
            set(val: Record<string, unknown>) {
              return {
                where() {
                  const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
                  if (tableName === 'invoices') {
                    staged.invoicePaidAmount = Number(val.paidAmount ?? staged.invoicePaidAmount);
                    return {
                      returning: async () => [
                        {
                          id: 100,
                          organizationId: 10,
                          propertyId: 1,
                          tenantId: 50,
                          amount: staged.invoiceAmount,
                          paidAmount: staged.invoicePaidAmount,
                          dueDate: '2026-12-10',
                        },
                      ],
                    };
                  }
                  if (tableName === 'payments') {
                    const target = staged.payments[0];
                    if (target) Object.assign(target, val);
                    return {
                      returning: async () => (target ? [target] : []),
                    };
                  }
                  return {
                    returning: async () => [],
                  };
                },
              };
            },
          };
        },
      };

      const result = await fn(fakeTx as never);
      committedState = staged;
      return result;
    },
  });

  const auditWriter: typeof recordAuditTx = async (tx, params) => {
    if (failAudit) {
      throw new Error('simulated audit insert failure');
    }
    const sanitized = sanitizeAuditMetadata(params.metadata, { action: params.action });
    ((tx as unknown) as { _audits: Array<Record<string, unknown>> })._audits.push({
      action: params.action,
      metadata: sanitized,
    });
  };

  const app = express();
  app.use(express.json());
  const attachOwner: express.RequestHandler = (req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 10,
      name: 'Owner',
      email: 'owner@example.com',
      phone: '9876543210',
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: [1],
    };
    next();
  };

  const txDb = makeTxDb();
  app.post('/api/billing/payments', attachOwner, createRecordPaymentHandler({ database: txDb as never, auditWriter }));
  app.post('/api/billing/payments/:id/review', attachOwner, createReviewPaymentHandler({ database: txDb as never, auditWriter }));
  app.post('/api/billing/payments/:id/reverse', attachOwner, createReversePaymentHandler({ database: txDb as never, auditWriter }));

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Audit failure inside tx rolls back invoicePaidAmount & payment insert
    failAudit = true;
    const failedPay = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 2000,
        method: 'CASH',
        paidAt: '2026-12-01',
        idempotencyKey: 'pay-tx-rollback-1',
      }),
    });
    assert.equal(failedPay.status, 500);
    assert.equal(committedState.invoicePaidAmount, 3000);
    assert.equal(committedState.payments.length, 2);
    assert.equal(committedState.audits.length, 0);

    // 2. Successful review commits inside tx and omits raw UTR reference
    failAudit = false;
    const reviewOk = await fetch(`${baseUrl}/api/billing/payments/70/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    assert.equal(reviewOk.status, 200);
    assert.equal(committedState.audits.length, 1);
    assert.equal(committedState.audits[0].action, 'UPI_PAYMENT_APPROVED');
    assert.deepEqual(committedState.audits[0].metadata, {
      propertyId: 1,
      invoiceId: 100,
      amount: 5000,
      method: 'UPI',
      hasReference: true,
      isPartialPayment: true,
    });
    assert.doesNotMatch(JSON.stringify(committedState.audits[0]), /UTR-SENSITIVE-998877/);

    // 3. Reversal runs audit inside tx (replace first payment with approved payment for reverse mock)
    committedState.payments = [committedState.payments[1]];
    const reverseOk = await fetch(`${baseUrl}/api/billing/payments/71/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Entered twice by mistake', idempotencyKey: 'rev-tx-ok-1' }),
    });
    assert.equal(reverseOk.status, 201);
    assert.equal(committedState.audits.length, 2);
    assert.equal(committedState.audits[1].action, 'PAYMENT_REVERSED');
    assert.deepEqual(committedState.audits[1].metadata, {
      propertyId: 1,
      originalPaymentId: 71,
      invoiceId: 100,
      amount: 3000,
      reason: 'Entered twice by mistake',
    });
  } finally {
    await closeServer(server);
  }
});
