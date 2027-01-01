import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import express from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  normalizePaymentReference,
  normalizePaymentScreenshotRef,
} from '../lib/billing.ts';

const pgDialect = new PgDialect();

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'payment_dedup_test_unused';
process.env.SQL_USER = 'payment_dedup_test_unused';
process.env.SQL_PASSWORD = 'payment_dedup_test_unused';

const [{ createRecordPaymentHandler, createReviewPaymentHandler }, { createTenantPortalRouter }] = await Promise.all([
  import('./routes/billing.ts'),
  import('./routes/tenantPortal.ts'),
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

test('normalizePaymentReference and normalizePaymentScreenshotRef canonicalize references and file URLs', () => {
  assert.equal(normalizePaymentReference(' utr 4123-8899 01 '), 'UTR4123-889901');
  assert.equal(normalizePaymentReference(null), '');
  assert.equal(normalizePaymentReference('   '), '');

  assert.equal(normalizePaymentScreenshotRef('/api/files/42?download=1'), '/api/files/42');
  assert.equal(normalizePaymentScreenshotRef(' /api/files/42 '), '/api/files/42');
  assert.equal(normalizePaymentScreenshotRef('https://cdn.example/proof.png'), 'https://cdn.example/proof.png');
  assert.equal(normalizePaymentScreenshotRef('   '), null);
  assert.equal(normalizePaymentScreenshotRef(null), null);
});

interface PaymentRow {
  id: number;
  organizationId: number;
  invoiceId: number;
  tenantId: number;
  amount: number;
  source: string;
  method: string;
  reference: string;
  screenshotUrl: string | null;
  approvalStatus: string;
  paidAt: string;
  idempotencyKey: string | null;
  createdAt: Date;
}

function createFakeBillingDb(seed: {
  invoices: Array<Record<string, unknown>>;
  tenants: Array<Record<string, unknown>>;
  payments: PaymentRow[];
  reversals?: Array<{ organizationId: number; originalPaymentId: number }>;
  uploadedFiles?: Array<Record<string, unknown>>;
}) {
  let nextPaymentId = 500;
  const state = {
    invoices: seed.invoices.map((i) => ({ ...i })),
    tenants: seed.tenants.map((t) => ({ ...t })),
    payments: seed.payments.map((p) => ({ ...p })),
    reversals: (seed.reversals ?? []).map((r) => ({ ...r })),
    uploadedFiles: (seed.uploadedFiles ?? []).map((f) => ({ ...f })),
  };

  const makeExecutor = (targetState: typeof state) => ({
    select(cols?: Record<string, unknown>) {
      return {
        from(table: unknown) {
          let hasLimit = false;
          let hasForUpdate = false;
          let compiledWhere: { sql: string; params: unknown[] } | null = null;
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            where(cond?: unknown) {
              if (cond) {
                compiledWhere = pgDialect.sqlToQuery(cond as never);
              }
              return chain;
            },
            orderBy() {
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
              if (tableName === 'tenants') return resolve(targetState.tenants);
              if (tableName === 'invoices') return resolve(targetState.invoices);
              if (tableName === 'uploaded_files') {
                if (compiledWhere && compiledWhere.sql.includes('"uploaded_files"."id" =')) {
                  const fileId = Number(compiledWhere.params[0]);
                  return resolve(targetState.uploadedFiles.filter((f) => f.id === fileId));
                }
                return resolve(targetState.uploadedFiles);
              }
              if (tableName === 'payment_reversals') return resolve(targetState.reversals);
              if (tableName === 'payments') {
                // idempotencyKey lookup uses select({ id }) or limit(1) without for('update')
                if ((cols && 'id' in cols) || (hasLimit && !hasForUpdate)) {
                  return resolve([]);
                }
                if (hasLimit && hasForUpdate) {
                  return resolve(targetState.payments.slice(0, 1));
                }
                if (compiledWhere && compiledWhere.sql.includes('"payments"."invoice_id" =')) {
                  const invId = Number(compiledWhere.params[0]);
                  return resolve(targetState.payments.filter((p) => p.invoiceId === invId));
                }
                return resolve(targetState.payments);
              }
              return resolve([]);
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
            const created = {
              id: ++nextPaymentId,
              createdAt: new Date(),
              source: 'NORMAL',
              screenshotUrl: null,
              ...val,
            } as PaymentRow;
            targetState.payments.push(created);
            return { returning: async () => [created] };
          }
          return { returning: async () => [] };
        },
      };
    },
    update(table: unknown) {
      return {
        set(val: Record<string, unknown>) {
          return {
            where(cond?: unknown) {
              const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
              if (tableName === 'invoices') {
                const inv = targetState.invoices[0];
                if (inv) Object.assign(inv, val);
                return { returning: async () => (inv ? [inv] : []) };
              }
              if (tableName === 'payments') {
                const p = targetState.payments[0];
                if (p) Object.assign(p, val);
                return { returning: async () => (p ? [p] : []) };
              }
              if (tableName === 'uploaded_files') {
                const compiled = cond ? pgDialect.sqlToQuery(cond as never) : null;
                const fileId = compiled?.params?.[0] !== undefined ? Number(compiled.params[0]) : null;
                const f =
                  fileId !== null
                    ? targetState.uploadedFiles.find((row) => row.id === fileId)
                    : targetState.uploadedFiles[0];
                if (f) Object.assign(f, val);
                return { returning: async () => (f ? [f] : []) };
              }
              return { returning: async () => [] };
            },
          };
        },
      };
    },
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const staged = {
        invoices: targetState.invoices.map((i) => ({ ...i })),
        tenants: targetState.tenants.map((t) => ({ ...t })),
        payments: targetState.payments.map((p) => ({ ...p })),
        reversals: targetState.reversals.map((r) => ({ ...r })),
        uploadedFiles: targetState.uploadedFiles.map((f) => ({ ...f })),
      };
      const result = await fn(makeExecutor(staged));
      state.invoices = staged.invoices;
      state.tenants = staged.tenants;
      state.payments = staged.payments;
      state.reversals = staged.reversals;
      state.uploadedFiles = staged.uploadedFiles;
      return result;
    },
  });

  return { db: makeExecutor(state), state };
}

test('tenantPortal POST /payments rejects cross-invoice UTR and screenshot reuse across the organization', async () => {
  const { db } = createFakeBillingDb({
    tenants: [{ id: 10, organizationId: 1, propertyId: 1, userId: 100, status: 'ACTIVE', deletedAt: null }],
    invoices: [{ id: 202, organizationId: 1, propertyId: 1, tenantId: 10, amount: 8000, paidAmount: 0, dueDate: '2026-12-10' }],
    uploadedFiles: [
      { id: 77, organizationId: 1, ownerUserId: 100, isPrivate: true, status: 'READY', tenantId: null },
      { id: 88, organizationId: 1, ownerUserId: 100, isPrivate: true, status: 'READY', tenantId: null },
    ],
    payments: [
      {
        id: 1,
        organizationId: 1,
        invoiceId: 101, // DIFFERENT invoice & DIFFERENT tenant
        tenantId: 99,
        amount: 5000,
        source: 'NORMAL',
        method: 'UPI',
        reference: 'UTR-998877',
        screenshotUrl: '/api/files/77?download=1',
        approvalStatus: 'APPROVED',
        paidAt: '2026-12-01',
        idempotencyKey: 'existing-1',
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
      {
        id: 2,
        organizationId: 1,
        invoiceId: 102,
        tenantId: 99,
        amount: 5000,
        source: 'NORMAL',
        method: 'UPI',
        reference: 'UTR-REVERSED-1',
        screenshotUrl: '/api/files/88',
        approvalStatus: 'APPROVED',
        paidAt: '2026-12-01',
        idempotencyKey: 'existing-2',
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
      {
        id: 3,
        organizationId: 1,
        invoiceId: 103,
        tenantId: 99,
        amount: 5000,
        source: 'NORMAL',
        method: 'UPI',
        reference: 'UTR-REJECTED-1',
        screenshotUrl: null,
        approvalStatus: 'REJECTED',
        paidAt: '2026-12-01',
        idempotencyKey: 'existing-3',
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ],
    reversals: [{ organizationId: 1, originalPaymentId: 2 }],
  });

  const router = createTenantPortalRouter({
    db: db as never,
    authenticate: (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 100,
        organizationId: 1,
        name: 'Resident',
        email: 'resident@example.com',
        phone: '9876543210',
        role: 'TENANT',
        assignedPropertyIds: [1],
      };
      next();
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/tenant-portal', router);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Cross-invoice normalized UTR collision -> 409
    const dupUtrRes = await fetch(`${baseUrl}/api/tenant-portal/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 202,
        amount: 4000,
        reference: ' utr-998877 ',
        idempotencyKey: 'idem-utr-dup-1',
      }),
    });
    assert.equal(dupUtrRes.status, 409);

    // 2. Cross-invoice normalized screenshotUrl collision -> 409
    const dupShotRes = await fetch(`${baseUrl}/api/tenant-portal/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 202,
        amount: 4000,
        reference: 'UTR-FRESH-001',
        screenshotUrl: '/api/files/77',
        idempotencyKey: 'idem-shot-dup-1',
      }),
    });
    assert.equal(dupShotRes.status, 409);

    // 3. Reversed payment's UTR and screenshot ARE reusable -> 201
    const okAfterReversal = await fetch(`${baseUrl}/api/tenant-portal/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 202,
        amount: 4000,
        reference: 'UTR-REVERSED-1',
        screenshotUrl: '/api/files/88',
        idempotencyKey: 'idem-rev-reuse-1',
      }),
    });
    assert.equal(okAfterReversal.status, 201);

    // 4. Rejected payment's UTR IS reusable -> 201
    const okAfterReject = await fetch(`${baseUrl}/api/tenant-portal/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 202,
        amount: 2000,
        reference: 'UTR-REJECTED-1',
        idempotencyKey: 'idem-rej-reuse-1',
      }),
    });
    assert.equal(okAfterReject.status, 201);
  } finally {
    await closeServer(server);
  }
});

test('billing recordPayment and reviewPayment enforce org-wide UTR/screenshot deduplication while allowing CASH', async () => {
  const noopAudit = async () => {};
  const { db, state } = createFakeBillingDb({
    tenants: [{ id: 10, organizationId: 1, propertyId: 1, status: 'ACTIVE', deletedAt: null }],
    invoices: [{ id: 200, organizationId: 1, propertyId: 1, tenantId: 10, amount: 15000, paidAmount: 0, dueDate: '2026-12-10' }],
    payments: [
      {
        id: 70, // first element returned by FOR UPDATE slice(0, 1)
        organizationId: 1,
        invoiceId: 200,
        tenantId: 10,
        amount: 3000,
        source: 'NORMAL',
        method: 'UPI',
        reference: 'UTR-CONFLICT-777',
        screenshotUrl: '/api/files/90',
        approvalStatus: 'PENDING_APPROVAL',
        paidAt: '2026-12-01',
        idempotencyKey: 'pending-70',
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
      {
        id: 71,
        organizationId: 1,
        invoiceId: 150, // different invoice in same org
        tenantId: 11,
        amount: 3000,
        source: 'NORMAL',
        method: 'UPI',
        reference: 'utr-conflict-777',
        screenshotUrl: '/api/files/90',
        approvalStatus: 'APPROVED',
        paidAt: '2026-12-01',
        idempotencyKey: 'approved-71',
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ],
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 1,
      name: 'Owner',
      email: 'owner@example.com',
      phone: '9876543210',
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: [1],
    };
    next();
  });
  app.post('/api/billing/payments', createRecordPaymentHandler({ database: db as never, auditWriter: noopAudit }));
  app.post('/api/billing/payments/:id/review', createReviewPaymentHandler({ database: db as never, auditWriter: noopAudit }));

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Record manual BANK payment with duplicate UTR across org -> 409
    const dupManual = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 200,
        amount: 2000,
        method: 'BANK',
        reference: ' UTR-CONFLICT-777 ',
        paidAt: '2026-12-02',
        idempotencyKey: 'manual-dup-1',
      }),
    });
    assert.equal(dupManual.status, 409);

    // 2. CASH payment with empty or repeated reference succeeds -> 201
    const cashOk = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 200,
        amount: 2000,
        method: 'CASH',
        reference: '',
        paidAt: '2026-12-02',
        idempotencyKey: 'cash-ok-1',
      }),
    });
    assert.equal(cashOk.status, 201);

    // 3. Approving pending payment 70 whose UTR matches already-approved 71 -> 409
    const reviewDupUtr = await fetch(`${baseUrl}/api/billing/payments/70/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    assert.equal(reviewDupUtr.status, 409);

    // 4. If payment 70 has fresh UTR but duplicate screenshotUrl -> 409
    state.payments[0].reference = 'UTR-UNIQUE-999';
    const reviewDupShot = await fetch(`${baseUrl}/api/billing/payments/70/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    assert.equal(reviewDupShot.status, 409);

    // 5. If conflicting payment 71 is reversed, approval succeeds -> 200
    state.reversals.push({ organizationId: 1, originalPaymentId: 71 });
    const reviewOkAfterReversal = await fetch(`${baseUrl}/api/billing/payments/70/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    assert.equal(reviewOkAfterReversal.status, 200);
  } finally {
    await closeServer(server);
  }
});

test('tenantPortal POST /payments rejects re-uploaded duplicate screenshot bytes (SHA-256) and formatted duplicate UTRs across students', async () => {
  const sharedSha256 = 'a'.repeat(64);
  const { db } = createFakeBillingDb({
    tenants: [{ id: 12, organizationId: 1, propertyId: 1, userId: 102, status: 'ACTIVE', deletedAt: null }],
    invoices: [{ id: 205, organizationId: 1, propertyId: 1, tenantId: 12, amount: 8000, paidAmount: 0, dueDate: '2026-12-10' }],
    uploadedFiles: [
      { id: 701, organizationId: 1, ownerUserId: 102, isPrivate: true, status: 'READY', tenantId: null, contentSha256: sharedSha256 },
      { id: 702, organizationId: 1, ownerUserId: 102, isPrivate: true, status: 'READY', tenantId: null, contentSha256: 'b'.repeat(64) },
    ],
    payments: [
      {
        id: 88,
        organizationId: 1,
        invoiceId: 199,
        tenantId: 99,
        amount: 6000,
        source: 'NORMAL',
        method: 'UPI',
        reference: '412388990112',
        screenshotUrl: '/api/files/501',
        approvalStatus: 'PENDING_APPROVAL',
        paidAt: '2026-12-01',
        idempotencyKey: 'student-a-1',
        createdAt: new Date(),
        // @ts-expect-error extra column populated on real DB rows
        screenshotSha256: sharedSha256,
      },
    ],
  });

  const app = express();
  app.use(express.json());
  app.use(
    '/api/tenant',
    createTenantPortalRouter({
      db: db as never,
      authenticate: (req, _res, next) => {
        (req as AuthRequest).user = {
          id: 102,
          organizationId: 1,
          role: 'TENANT',
          assignedPropertyIds: [1],
          name: 'Student Two',
          email: 'student2@example.com',
          phone: null,
          tokenVersion: 1,
        };
        next();
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Different fileId (/api/files/701) with same underlying image SHA-256 -> rejected 409!
    const dupBytesRes = await fetch(`${baseUrl}/api/tenant/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 205,
        amount: 5000,
        reference: '998877665544',
        screenshotUrl: '/api/files/701',
        idempotencyKey: 'dup-sha-1',
      }),
    });
    assert.equal(dupBytesRes.status, 409);
    const dupBytesBody = (await dupBytesRes.json()) as { error?: string; code?: string };
    assert.equal(dupBytesBody.code, 'DUPLICATE_PAYMENT_SCREENSHOT');
    assert.match(dupBytesBody.error ?? '', /screenshot/i);

    // 2. Hyphen/space formatted UTR matching existing 412388990112 -> rejected 409!
    const formattedUtrDupRes = await fetch(`${baseUrl}/api/tenant/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 205,
        amount: 5000,
        reference: '4123-8899-0112',
        screenshotUrl: '/api/files/702',
        idempotencyKey: 'dup-formatted-utr',
      }),
    });
    assert.equal(formattedUtrDupRes.status, 409);
    const formattedUtrBody = (await formattedUtrDupRes.json()) as { code?: string };
    assert.equal(formattedUtrBody.code, 'DUPLICATE_PAYMENT_REFERENCE');

    // 3. Bogus dummy UTR patterns -> rejected 400!
    for (const fakeUtr of ['000000000000', '111111111111', 'AAAAAA', 'DUMMYUTR']) {
      const fakeRes = await fetch(`${baseUrl}/api/tenant/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceId: 205,
          amount: 5000,
          reference: fakeUtr,
          screenshotUrl: '/api/files/702',
          idempotencyKey: `fake-${fakeUtr}`,
        }),
      });
      assert.equal(fakeRes.status, 400, `Dummy UTR ${fakeUtr} should be rejected`);
    }

    // 4. Unique valid UTR + unique screenshot hash -> accepted 201!
    const validRes = await fetch(`${baseUrl}/api/tenant/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 205,
        amount: 5000,
        reference: '631198442019',
        screenshotUrl: '/api/files/702',
        idempotencyKey: 'valid-unique-1',
      }),
    });
    assert.equal(validRes.status, 201);
  } finally {
    await closeServer(server);
  }
});
