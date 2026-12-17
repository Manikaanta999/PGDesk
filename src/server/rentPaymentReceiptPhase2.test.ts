import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthRequest } from '../middleware/auth.ts';
import { recordPaymentSchema } from '../lib/validation.ts';
import { reconcileInvoiceWithPayments } from '../lib/billing.ts';
import type { recordAuditTx } from './audit.ts';
import {
  getRentReminderKind,
  isEmailChannelAllowedForCategory,
  isReminderConsentAllowed,
} from './notificationPolicy.ts';
import {
  decideNotificationDispatch,
  isChargeableHostelCategory,
  type NotificationPricingCandidate,
} from './notificationCommercePolicy.ts';
import { computePaymentModalPreview, RecordPaymentModal } from '../components/billing/RecordPaymentModal.tsx';
import { describeWhatsappReceiptStatus, WhatsappReceiptBadge } from '../components/billing/WhatsappReceiptBadge.tsx';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'rent_payment_phase2_test_unused';
process.env.SQL_USER = 'rent_payment_phase2_test_unused';
process.env.SQL_PASSWORD = 'rent_payment_phase2_test_unused';

const [
  { createRecordPaymentHandler, createRetryPaymentReceiptHandler },
  { buildWhatsAppTemplateRequest },
] = await Promise.all([import('./routes/billing.ts'), import('./whatsappCloudApi.ts')]);
type WhatsAppNotificationInput = import('./whatsappCloudApi.ts').WhatsAppNotificationInput;

function startServer(app: express.Express) {
  return new Promise<{ server: ReturnType<express.Express['listen']>; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: ReturnType<express.Express['listen']>) {
  return new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

interface SimPayment {
  id: number;
  organizationId: number;
  invoiceId: number;
  tenantId: number;
  amount: number;
  source: string;
  method: string;
  reference: string;
  approvalStatus: string;
  paidAt: string;
  recordedByUserId: number;
  idempotencyKey: string;
  notes: string | null;
  createdAt: Date;
}

interface SimOutboxRow {
  id: number;
  organizationId: number;
  propertyId: number | null;
  tenantId: number | null;
  userId: number | null;
  invoiceId: number | null;
  channel: string;
  notificationType: string;
  idempotencyKey: string;
  payloadJson: Record<string, unknown> | null;
  status: string;
  attemptCount: number;
  nextAttemptAt: Date;
  lastError: string | null;
  providerErrorCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function buildSimulatedStore() {
  let nextPaymentId = 501;
  let nextOutboxId = 901;

  const state = {
    organizationId: 10,
    property: { id: 1, organizationId: 10, name: 'Sunrise Boys PG' },
    tenant: {
      id: 50,
      organizationId: 10,
      propertyId: 1,
      name: 'Rohan Sharma',
      phone: '+919876543210',
      userId: 500,
      whatsappNotificationConsent: true,
      whatsappNotificationOptOutAt: null as Date | null,
    },
    invoice: {
      id: 100,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50,
      invoiceNumber: 'PGD/2026-27/0001',
      amount: 8000,
      paidAmount: 0,
      status: 'UNPAID',
      dueDate: '2026-12-10',
    },
    payments: [] as SimPayment[],
    reversals: [] as Array<{ organizationId: number; originalPaymentId: number }>,
    outbox: [] as SimOutboxRow[],
    audits: [] as Array<{ action: string; metadata: unknown }>,
    failNextEnqueue: false,
    failNextProcessOutbox: false,
    simulateProcessResult: 'SENT' as 'SENT' | 'FAILED',
  };

  function resolveConditionIds(whereNode: unknown): { numbers: number[]; strings: string[] } {
    const numbers: number[] = [];
    const strings: string[] = [];
    const stack: unknown[] = [whereNode];
    const seen = new Set<unknown>();
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if ('value' in node) {
        const val = (node as { value: unknown }).value;
        if (typeof val === 'number') numbers.push(val);
        else if (typeof val === 'string') strings.push(val);
      }
      if ('queryChunks' in node && Array.isArray((node as { queryChunks: unknown[] }).queryChunks)) {
        for (const chunk of (node as { queryChunks: unknown[] }).queryChunks) {
          stack.push(chunk);
        }
      }
    }
    return { numbers, strings };
  }

  const fakeTxDb = {
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const stagedPayments = state.payments.map((p) => ({ ...p }));
      const stagedOutbox = state.outbox.map((o) => ({ ...o }));
      let stagedPaidAmount = state.invoice.paidAmount;
      let stagedStatus = state.invoice.status;

      const fakeTx = {
        select() {
          return {
            from(table: unknown) {
              const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
              let whereNode: unknown = null;
              const chain = {
                where(expr: unknown) {
                  whereNode = expr;
                  return chain;
                },
                for() {
                  return chain;
                },
                limit() {
                  return chain;
                },
                then(resolve: (rows: unknown[]) => void) {
                  const { numbers, strings } = resolveConditionIds(whereNode);
                  if (tableName === 'payments') {
                    if (strings.length > 0) {
                      resolve(stagedPayments.filter((p) => strings.includes(p.idempotencyKey)));
                      return;
                    }
                    if (numbers.includes(state.invoice.id) && numbers.length === 2) {
                      resolve(stagedPayments.filter((p) => p.invoiceId === state.invoice.id && p.organizationId === state.organizationId));
                      return;
                    }
                    const byId = stagedPayments.filter((p) => numbers.includes(p.id) && p.organizationId === state.organizationId);
                    resolve(byId);
                    return;
                  }
                  if (tableName === 'invoices') {
                    const orgMatches = numbers.includes(state.invoice.organizationId);
                    const idMatches = numbers.includes(state.invoice.id);
                    resolve(
                      orgMatches && idMatches
                        ? [{ ...state.invoice, paidAmount: stagedPaidAmount, status: stagedStatus }]
                        : []
                    );
                    return;
                  }
                  if (tableName === 'payment_reversals') {
                    const orgMatch = numbers.includes(state.organizationId);
                    resolve(
                      orgMatch
                        ? state.reversals.filter((r) => numbers.includes(r.originalPaymentId))
                        : []
                    );
                    return;
                  }
                  if (tableName === 'tenants') {
                    resolve(
                      numbers.includes(state.tenant.id) && numbers.includes(state.tenant.organizationId)
                        ? [state.tenant]
                        : []
                    );
                    return;
                  }
                  if (tableName === 'properties') {
                    resolve(numbers.includes(state.property.id) ? [state.property] : []);
                    return;
                  }
                  if (tableName === 'notification_outbox') {
                    const matched = stagedOutbox.filter(
                      (row) => row.organizationId === state.organizationId && strings.includes(row.idempotencyKey)
                    );
                    resolve(matched);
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
                const inserted: SimPayment = {
                  id: nextPaymentId++,
                  organizationId: Number(val.organizationId),
                  invoiceId: Number(val.invoiceId),
                  tenantId: Number(val.tenantId),
                  amount: Number(val.amount),
                  source: String(val.source ?? 'NORMAL'),
                  method: String(val.method ?? 'UPI'),
                  reference: String(val.reference ?? ''),
                  approvalStatus: String(val.approvalStatus ?? 'APPROVED'),
                  paidAt: String(val.paidAt ?? '2026-12-10'),
                  recordedByUserId: Number(val.recordedByUserId ?? 1),
                  idempotencyKey: String(val.idempotencyKey ?? ''),
                  notes: (val.notes as string | null | undefined) ?? null,
                  createdAt: new Date(),
                };
                stagedPayments.push(inserted);
                return { returning: async () => [inserted] };
              }
              if (tableName === 'notification_outbox') {
                const inserted: SimOutboxRow = {
                  id: nextOutboxId++,
                  organizationId: Number(val.organizationId),
                  propertyId: (val.propertyId as number | null) ?? null,
                  tenantId: (val.tenantId as number | null) ?? null,
                  userId: (val.userId as number | null) ?? null,
                  invoiceId: (val.invoiceId as number | null) ?? null,
                  channel: String(val.channel),
                  notificationType: String(val.notificationType),
                  idempotencyKey: String(val.idempotencyKey),
                  payloadJson: (val.payloadJson as Record<string, unknown> | null) ?? null,
                  status: String(val.status ?? 'PENDING'),
                  attemptCount: Number(val.attemptCount ?? 0),
                  nextAttemptAt: new Date(),
                  lastError: null,
                  providerErrorCode: null,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                };
                const conflict = stagedOutbox.some(
                  (o) => o.organizationId === inserted.organizationId && o.idempotencyKey === inserted.idempotencyKey
                );
                if (!conflict) stagedOutbox.push(inserted);
                const retObj = {
                  onConflictDoNothing() {
                    return { returning: async () => (conflict ? [] : [inserted]) };
                  },
                  returning: async () => (conflict ? [] : [inserted]),
                };
                return retObj;
              }
              return Promise.resolve([]);
            },
          };
        },
        update(table: unknown) {
          return {
            set(val: Record<string, unknown>) {
              return {
                where(expr: unknown) {
                  const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
                  if (tableName === 'invoices') {
                    stagedPaidAmount = Number(val.paidAmount ?? stagedPaidAmount);
                    stagedStatus = String(val.status ?? stagedStatus);
                    const updated = { ...state.invoice, paidAmount: stagedPaidAmount, status: stagedStatus };
                    return { returning: async () => [updated] };
                  }
                  if (tableName === 'notification_outbox') {
                    const { numbers } = resolveConditionIds(expr);
                    const target = stagedOutbox.find((row) => numbers.includes(row.id));
                    if (target) {
                      Object.assign(target, val);
                    }
                    return { returning: async () => (target ? [target] : []) };
                  }
                  return { returning: async () => [] };
                },
              };
            },
          };
        },
      };

      const res = await fn(fakeTx);
      state.payments = stagedPayments;
      state.outbox = stagedOutbox;
      state.invoice.paidAmount = stagedPaidAmount;
      state.invoice.status = stagedStatus;
      return res;
    },
  };

  const enqueueOutbox = async (input: {
    organizationId: number;
    propertyId?: number | null;
    tenantId?: number | null;
    userId?: number | null;
    invoiceId?: number | null;
    channel: string;
    notificationType: string;
    idempotencyKey: string;
    payloadJson?: Record<string, unknown> | null;
  }) => {
    if (state.failNextEnqueue && input.channel === 'WHATSAPP') {
      state.failNextEnqueue = false;
      return null;
    }
    const exists = state.outbox.find(
      (row) => row.organizationId === input.organizationId && row.idempotencyKey === input.idempotencyKey
    );
    if (exists) return null;
    const row: SimOutboxRow = {
      id: nextOutboxId++,
      organizationId: input.organizationId,
      propertyId: input.propertyId ?? null,
      tenantId: input.tenantId ?? null,
      userId: input.userId ?? null,
      invoiceId: input.invoiceId ?? null,
      channel: input.channel,
      notificationType: input.notificationType,
      idempotencyKey: input.idempotencyKey,
      payloadJson: input.payloadJson ?? null,
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: new Date(),
      lastError: null,
      providerErrorCode: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    state.outbox.push(row);
    return row.id;
  };

  const processOutbox = async () => {
    if (state.failNextProcessOutbox) {
      state.failNextProcessOutbox = false;
      throw new Error('simulated worker crash');
    }
    let sent = 0;
    let failed = 0;
    for (const row of state.outbox) {
      if (row.channel === 'WHATSAPP' && row.status === 'PENDING') {
        if (state.simulateProcessResult === 'FAILED') {
          row.status = 'FAILED';
          row.lastError = 'Meta API temporary timeout';
          row.attemptCount += 1;
          failed += 1;
        } else {
          row.status = 'SENT';
          row.lastError = null;
          row.attemptCount += 1;
          sent += 1;
        }
      }
    }
    return { picked: sent + failed, sent, skipped: 0, retry: 0, failed };
  };

  const auditWriter: typeof recordAuditTx = async (_tx, params) => {
    state.audits.push({ action: params.action, metadata: params.metadata });
  };

  return { state, fakeTxDb, enqueueOutbox, processOutbox, auditWriter };
}

test('recordPaymentSchema defaults sendWhatsappReceipt=true and accepts false', () => {
  const defaultParsed = recordPaymentSchema.parse({
    invoiceId: 100,
    amount: 3000,
    method: 'UPI',
    paidAt: '2026-12-10',
    idempotencyKey: 'idem-default-1',
  });
  assert.equal(defaultParsed.sendWhatsappReceipt, true);

  const disabledParsed = recordPaymentSchema.parse({
    invoiceId: 100,
    amount: 3000,
    method: 'CASH',
    paidAt: '2026-12-10',
    idempotencyKey: 'idem-disabled-1',
    sendWhatsappReceipt: false,
  });
  assert.equal(disabledParsed.sendWhatsappReceipt, false);
});

test('full payment with WhatsApp receipt sends receipt and marks invoice PAID without affecting retries', async () => {
  const store = buildSimulatedStore();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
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
  });

  const sharedDeps = {
    database: store.fakeTxDb as never,
    auditWriter: store.auditWriter,
    enqueueOutbox: store.enqueueOutbox as never,
    processOutbox: store.processOutbox as never,
    receiptContextLoader: async () => ({
      tenant: store.state.tenant,
      propertyName: store.state.property.name,
    }),
    outboxRowLoader: async ({ organizationId, idempotencyKey }: { organizationId: number; idempotencyKey: string }) =>
      store.state.outbox.find((o) => o.organizationId === organizationId && o.idempotencyKey === idempotencyKey) ?? null,
  };

  app.post('/api/billing/payments', createRecordPaymentHandler(sharedDeps));
  app.post('/api/billing/payments/:id/receipt/retry', createRetryPaymentReceiptHandler(sharedDeps));

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 8000,
        method: 'UPI',
        reference: 'UTR-FULL-1',
        paidAt: '2026-12-10',
        idempotencyKey: 'pay-full-wa-1',
        sendWhatsappReceipt: true,
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.invoice.status, 'PAID');
    assert.equal(body.invoice.paidAmount, 8000);
    assert.deepEqual(body.summary, {
      receiptNumber: `RCPT-${body.payment.id}`,
      tenantName: 'Rohan Sharma',
      propertyName: 'Sunrise Boys PG',
      invoiceNumber: 'PGD/2026-27/0001',
      totalRent: 8000,
      previouslyPaid: 0,
      amountReceived: 8000,
      remainingBalance: 0,
      paidDate: '2026-12-10',
      paymentMethod: 'UPI',
    });
    assert.equal(body.whatsappReceipt.enabled, true);
    assert.equal(body.whatsappReceipt.status, 'SENT');

    // Retry on already SENT receipt must return 409 (prevent duplicate sends)
    const retryDup = await fetch(`${baseUrl}/api/billing/payments/${body.payment.id}/receipt/retry`, {
      method: 'POST',
    });
    assert.equal(retryDup.status, 409);

    // Duplicate payment with identical idempotencyKey is rejected cleanly
    const dupPay = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 8000,
        method: 'UPI',
        paidAt: '2026-12-10',
        idempotencyKey: 'pay-full-wa-1',
      }),
    });
    assert.equal(dupPay.status, 409);
  } finally {
    await closeServer(server);
  }
});

test('multiple partial payments record accurate received amount, remaining balance, and receipts', async () => {
  const store = buildSimulatedStore();
  store.state.invoice.dueDate = '2099-12-25';
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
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
  });

  app.post(
    '/api/billing/payments',
    createRecordPaymentHandler({
      database: store.fakeTxDb as never,
      auditWriter: store.auditWriter,
      enqueueOutbox: store.enqueueOutbox as never,
      processOutbox: store.processOutbox as never,
      receiptContextLoader: async () => ({
        tenant: store.state.tenant,
        propertyName: store.state.property.name,
      }),
      outboxRowLoader: async ({ organizationId, idempotencyKey }) =>
        store.state.outbox.find((o) => o.organizationId === organizationId && o.idempotencyKey === idempotencyKey) ?? null,
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Part 1: ₹3,000 of ₹8,000
    const r1 = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 3000,
        method: 'CASH',
        paidAt: '2026-12-08',
        idempotencyKey: 'partial-1',
      }),
    });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();
    assert.equal(b1.invoice.status, 'PARTIAL');
    assert.equal(b1.summary.amountReceived, 3000);
    assert.equal(b1.summary.previouslyPaid, 0);
    assert.equal(b1.summary.remainingBalance, 5000);

    const wa1 = store.state.outbox.find((o) => o.idempotencyKey === `payment-receipt:${b1.payment.id}:wa`);
    assert.equal(wa1?.payloadJson?.amountPaid, 3000);
    assert.equal(wa1?.payloadJson?.totalRent, 8000);
    assert.equal(wa1?.payloadJson?.previouslyPaid, 0);
    assert.equal(wa1?.payloadJson?.remainingBalance, 5000);

    // Part 2: ₹2,000 more
    const r2 = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 2000,
        method: 'UPI',
        reference: 'UTR-PART-2',
        paidAt: '2026-12-09',
        idempotencyKey: 'partial-2',
      }),
    });
    assert.equal(r2.status, 201);
    const b2 = await r2.json();
    assert.equal(b2.invoice.status, 'PARTIAL');
    assert.equal(b2.summary.amountReceived, 2000);
    assert.equal(b2.summary.previouslyPaid, 3000);
    assert.equal(b2.summary.remainingBalance, 3000);

    // Final Part 3: ₹3,000 settles invoice
    const r3 = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 3000,
        method: 'BANK',
        reference: 'IMPS-PART-3',
        paidAt: '2026-12-10',
        idempotencyKey: 'partial-3',
      }),
    });
    assert.equal(r3.status, 201);
    const b3 = await r3.json();
    assert.equal(b3.invoice.status, 'PAID');
    assert.equal(b3.invoice.paidAmount, 8000);
    assert.equal(b3.summary.previouslyPaid, 5000);
    assert.equal(b3.summary.amountReceived, 3000);
    assert.equal(b3.summary.remainingBalance, 0);
  } finally {
    await closeServer(server);
  }
});

test('unchecked receipt checkbox skips WhatsApp without altering payment amount/status and allows later send via retry', async () => {
  const store = buildSimulatedStore();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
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
  });

  const deps = {
    database: store.fakeTxDb as never,
    auditWriter: store.auditWriter,
    enqueueOutbox: store.enqueueOutbox as never,
    processOutbox: store.processOutbox as never,
    receiptContextLoader: async () => ({
      tenant: store.state.tenant,
      propertyName: store.state.property.name,
    }),
    outboxRowLoader: async ({ organizationId, idempotencyKey }: { organizationId: number; idempotencyKey: string }) =>
      store.state.outbox.find((o) => o.organizationId === organizationId && o.idempotencyKey === idempotencyKey) ?? null,
  };
  app.post('/api/billing/payments', createRecordPaymentHandler(deps));
  app.post('/api/billing/payments/:id/receipt/retry', createRetryPaymentReceiptHandler(deps));

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 4500,
        method: 'CASH',
        paidAt: '2026-12-10',
        idempotencyKey: 'pay-nocheck-1',
        sendWhatsappReceipt: false,
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.invoice.paidAmount, 4500);
    assert.equal(body.whatsappReceipt.enabled, false);
    assert.equal(body.whatsappReceipt.status, 'NOT_SENT');
    assert.equal(body.whatsappReceipt.canRetry, true);
    assert.equal(
      store.state.outbox.some((o) => o.channel === 'WHATSAPP'),
      false
    );

    // Owner later chooses to send receipt via retry endpoint
    const retryRes = await fetch(`${baseUrl}/api/billing/payments/${body.payment.id}/receipt/retry`, {
      method: 'POST',
    });
    assert.equal(retryRes.status, 200);
    const retryBody = await retryRes.json();
    assert.equal(retryBody.ok, true);
    assert.equal(retryBody.whatsappReceipt.status, 'SENT');
  } finally {
    await closeServer(server);
  }
});

test('WhatsApp outbox failure or provider error never rolls back payment, allows retry, and blocks reversed/cross-org retry', async () => {
  const store = buildSimulatedStore();
  let reqUserOrgId = 10;
  let reqAllowedPropIds: number[] = [1];

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: reqUserOrgId,
      name: 'Owner',
      email: 'owner@example.com',
      phone: '9876543210',
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: reqAllowedPropIds,
    };
    next();
  });

  const deps = {
    database: store.fakeTxDb as never,
    auditWriter: store.auditWriter,
    enqueueOutbox: store.enqueueOutbox as never,
    processOutbox: store.processOutbox as never,
    receiptContextLoader: async () => ({
      tenant: store.state.tenant,
      propertyName: store.state.property.name,
    }),
    outboxRowLoader: async ({ organizationId, idempotencyKey }: { organizationId: number; idempotencyKey: string }) =>
      store.state.outbox.find((o) => o.organizationId === organizationId && o.idempotencyKey === idempotencyKey) ?? null,
  };
  app.post('/api/billing/payments', createRecordPaymentHandler(deps));
  app.post('/api/billing/payments/:id/receipt/retry', createRetryPaymentReceiptHandler(deps));

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Outbox dispatch failure -> payment still commits (201) and receipt status reflects FAILED
    store.state.simulateProcessResult = 'FAILED';
    const r1 = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 4000,
        method: 'UPI',
        paidAt: '2026-12-10',
        idempotencyKey: 'pay-fail-wa-1',
      }),
    });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();
    assert.equal(b1.invoice.paidAmount, 4000);
    assert.equal(b1.whatsappReceipt.status, 'FAILED');
    assert.equal(b1.whatsappReceipt.canRetry, true);

    // 2. Cross-organization isolation -> returns 404
    reqUserOrgId = 999;
    const crossOrg = await fetch(`${baseUrl}/api/billing/payments/${b1.payment.id}/receipt/retry`, { method: 'POST' });
    assert.equal(crossOrg.status, 404);
    reqUserOrgId = 10;

    // 3. Reversed payment -> blocks retry with 409
    store.state.reversals.push({ organizationId: 10, originalPaymentId: b1.payment.id });
    const revBlocked = await fetch(`${baseUrl}/api/billing/payments/${b1.payment.id}/receipt/retry`, { method: 'POST' });
    assert.equal(revBlocked.status, 409);
    store.state.reversals = [];

    // 4. Retry succeeds when provider recovers
    store.state.simulateProcessResult = 'SENT';
    const retryOk = await fetch(`${baseUrl}/api/billing/payments/${b1.payment.id}/receipt/retry`, { method: 'POST' });
    assert.equal(retryOk.status, 200);
    const retryBody = await retryOk.json();
    assert.equal(retryBody.whatsappReceipt.status, 'SENT');

    // 5. Enqueue insertion failure -> still 201 with FAILED + canRetry=true
    store.state.failNextEnqueue = true;
    const r2 = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 100,
        amount: 2000,
        method: 'CASH',
        paidAt: '2026-12-10',
        idempotencyKey: 'pay-enqueue-fail-2',
      }),
    });
    assert.equal(r2.status, 201);
    const b2 = await r2.json();
    assert.equal(b2.invoice.paidAmount, 6000);
    assert.equal(b2.whatsappReceipt.status, 'FAILED');
    assert.equal(b2.whatsappReceipt.canRetry, true);
  } finally {
    await closeServer(server);
  }
});

test('WhatsApp template builder passes actual partial amountPaid and optional detailed breakdown params', () => {
  const input: WhatsAppNotificationInput = {
    type: 'PAYMENT_CONFIRMATION',
    recipient: '+919876543210',
    propertyName: 'Sunrise Boys PG',
    amountPaid: 3000,
    paidDate: '2026-12-10',
    receiptNumber: 'RCPT-501',
    tenantName: 'Rohan Sharma',
    invoiceNumber: 'PGD/2026-27/0001',
    totalRent: 8000,
    previouslyPaid: 0,
    remainingBalance: 5000,
  };

  const standard = buildWhatsAppTemplateRequest(input, 'pgmantra_payment_receipt', 'en', '91', false);
  assert.ok(standard?.template.components?.[0]);
  assert.deepEqual(
    standard.template.components[0].parameters.map((p) => p.text),
    ['Sunrise Boys PG', '3000', '2026-12-10', 'RCPT-501']
  );

  const detailed = buildWhatsAppTemplateRequest(input, 'pgmantra_payment_receipt_detailed', 'en', '91', true);
  assert.ok(detailed?.template.components?.[0]);
  assert.deepEqual(
    detailed.template.components[0].parameters.map((p) => p.text),
    ['Sunrise Boys PG', 'Rohan Sharma', 'PGD/2026-27/0001', '3000', '8000', '5000', 'RCPT-501 (2026-12-10)']
  );
});

test('rent reminders continue while partial balance remains, stop once paid in full, and receipts incur zero owner wallet charge', () => {
  const activatedAt = new Date('2026-11-01T00:00:00Z');
  const invoiceCreatedAt = new Date('2026-12-01T00:00:00Z');

  const partialReconciled = reconcileInvoiceWithPayments(
    { amount: 8000, dueDate: '2026-12-10' },
    [{ amount: 3000, approvalStatus: 'APPROVED' }],
    '2026-12-11'
  );
  assert.equal(partialReconciled.status, 'OVERDUE');
  assert.equal(partialReconciled.balanceDue, 5000);
  assert.equal(
    getRentReminderKind({
      dueDate: '2026-12-10',
      asOfDate: '2026-12-07',
      balanceDue: partialReconciled.balanceDue,
      invoiceCreatedAt,
      activatedAt,
      automationActive: true,
    }),
    'BEFORE_DUE'
  );
  assert.equal(
    getRentReminderKind({
      dueDate: '2026-12-10',
      asOfDate: '2026-12-11',
      balanceDue: partialReconciled.balanceDue,
      invoiceCreatedAt,
      activatedAt,
      automationActive: true,
    }),
    'OVERDUE'
  );
  assert.equal(
    getRentReminderKind({
      dueDate: '2026-12-10',
      asOfDate: '2026-12-12',
      balanceDue: partialReconciled.balanceDue,
      invoiceCreatedAt,
      activatedAt,
      automationActive: true,
    }),
    null
  );

  assert.equal(
    getRentReminderKind({
      dueDate: '2026-12-10',
      asOfDate: '2026-12-11',
      balanceDue: 0,
      invoiceCreatedAt,
      activatedAt,
      automationActive: true,
    }),
    null
  );

  assert.equal(isEmailChannelAllowedForCategory('EMAIL', 'RENT_REMINDER'), false);
  assert.equal(isEmailChannelAllowedForCategory('EMAIL', 'PAYMENT_RECEIPT'), false);
  assert.equal(
    isReminderConsentAllowed({
      channel: 'WHATSAPP',
      emailConsent: false,
      emailConsentAt: null,
      emailOptOutAt: null,
      whatsappConsent: true,
      whatsappConsentAt: new Date('2026-11-10T00:00:00Z'),
      whatsappOptOutAt: null,
      rentRemindersEnabled: true,
    }),
    true
  );

  assert.equal(isChargeableHostelCategory('WHATSAPP', 'SUBSCRIPTION_ALERT'), false);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'PAYMENT_RECEIPT'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'RENT_DUE_REMINDER'), true);

  const rule: NotificationPricingCandidate = {
    id: 1,
    organizationId: null,
    provider: 'META_CLOUD',
    channel: 'WHATSAPP',
    messageCategory: 'PAYMENT_RECEIPT',
    fundingSource: 'PLATFORM',
    unitCostPaise: 14n,
    customerChargePaise: 0n,
    includedAllowancePerMonth: 0,
    freeQuotaPerBedPerMonth: 0,
    overagePricingConfirmed: false,
    effectiveFrom: new Date('2026-01-01T00:00:00Z'),
    isActive: true,
  };
  const decision = decideNotificationDispatch({
    resolution: { kind: 'RULE', rule },
    channel: 'WHATSAPP',
    messageCategory: 'PAYMENT_RECEIPT',
    usedThisMonth: 0,
    bedCount: 10,
    availablePaise: 500n,
    whatsappRoute: 'PLATFORM_FALLBACK',
  });
  assert.equal(decision.allowed, true);
  if (decision.allowed) {
    assert.equal(decision.customerChargePaise, 0n);
  }
});

test('RecordPaymentModal preview calculations and static render show payment summary and checked WhatsApp checkbox', () => {
  const target = {
    invoiceId: 100,
    invoiceNumber: 'PGD/2026-27/0001',
    tenantName: 'Rohan Sharma',
    roomNumber: '101',
    bedLabel: 'Bed A',
    periodLabel: 'Dec 2026',
    totalAmount: 8000,
    paidAmount: 3000,
    balanceDue: 5000,
    tenantPhone: '+919876543210',
    whatsappNotificationConsent: true,
    whatsappOptedOut: false,
  };

  const partial = computePaymentModalPreview(target, 2000);
  assert.equal(partial.totalRentDue, 8000);
  assert.equal(partial.previouslyPaid, 3000);
  assert.equal(partial.currentBalance, 5000);
  assert.equal(partial.newPaymentAmount, 2000);
  assert.equal(partial.remainingAfterPayment, 3000);
  assert.equal(partial.isPartialPayment, true);
  assert.equal(partial.isFullSettlement, false);

  const html = renderToStaticMarkup(
    React.createElement(RecordPaymentModal, {
      target,
      onClose: () => {},
      onConfirm: async () => {},
    })
  );
  assert.match(html, /Total Rent Due/);
  assert.match(html, /Previously Paid/);
  assert.match(html, /Current Balance/);
  assert.match(html, /Remaining balance after payment/);
  assert.match(html, /Send payment receipt through WhatsApp/);
  assert.match(html, /Review Payment/);

  const badgeDesc = describeWhatsappReceiptStatus({
    enabled: true,
    status: 'FAILED',
    receiptNumber: 'RCPT-1',
    outboxId: 10,
    reason: 'Timeout',
    canRetry: true,
  });
  assert.equal(badgeDesc.label, 'WhatsApp Failed');
  const badgeHtml = renderToStaticMarkup(
    React.createElement(WhatsappReceiptBadge, {
      receipt: {
        enabled: true,
        status: 'FAILED',
        receiptNumber: 'RCPT-1',
        outboxId: 10,
        reason: 'Timeout',
        canRetry: true,
      },
      onRetry: () => {},
    })
  );
  assert.match(badgeHtml, /WhatsApp Failed/);
  assert.match(badgeHtml, /Retry Receipt/);
});
